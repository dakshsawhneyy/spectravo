// The sweeper: the safety net under the pg-boss delayed jobs (work/builder/m3-design.md, section 2).
//
// The database row is the source of truth for "what is due"; a pg-boss job is only a wake-up call
// that makes the normal case punctual. Every SWEEP_EVERY_MS (and once at worker start-up) this asks
// the database directly:
//   1. MISSED  - scheduled, but due longer ago than the grace window -> status 'missed' + alert.
//                We do NOT post it late: a 22:00 post that appears at 06:00 is a surprise.
//   2. DUE     - scheduled, due now (or a retry whose wait is over), within the grace window
//                -> publishVariant() - the very same claim/attempt/record path as the job.
// So a lost job (Postgres restarted, queue wiped, worker down for an hour) costs at most one
// sweep after the worker is back; and a job racing the sweeper is safe because the compare-and-set
// claim lets exactly one of them win.
import { enqueueAlerts } from "@/lib/alerts";
import { getPool } from "@/lib/db";
import { dueAtSql, dueWithinGraceSql, missedGraceSeconds, missedSql } from "@/lib/schedule-policy";
import { publishVariant } from "@/worker/jobs/publish";

export const SWEEP_EVERY_MS = 15_000;
const MAX_PER_SWEEP = 20;

export type SweepSummary = { missed: number; due: number; published: number; skipped: number; errors: number };

/** Mark variants that are too late as 'missed' and queue the alert, in one transaction. */
export async function markMissed(): Promise<number> {
  const client = await getPool().connect();
  try {
    await client.query("begin");
    const r = await client.query(
      `update post_variants set status = 'missed', retry_at = null, updated_at = now()
        where status = 'scheduled' and ${missedSql("$1")}
        returning id, workspace_id, scheduled_at`,
      [missedGraceSeconds()],
    );
    for (const row of r.rows as Array<{ id: string; workspace_id: string; scheduled_at: Date }>) {
      await enqueueAlerts(client, {
        workspaceId: row.workspace_id,
        variantId: row.id,
        kind: "missed",
        // Same variant missed twice (after a reschedule) has a different scheduled time, so a different key.
        discriminator: Math.floor(new Date(row.scheduled_at).getTime() / 1000),
      });
      console.warn(`sweeper: variant ${row.id} was due at ${new Date(row.scheduled_at).toISOString()} and is past the grace window: marked missed, NOT posted`);
    }
    await client.query("commit");
    return r.rows.length;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function sweepDue(publish: (variantId: string) => Promise<string> = publishVariant): Promise<SweepSummary> {
  const summary: SweepSummary = { missed: 0, due: 0, published: 0, skipped: 0, errors: 0 };
  summary.missed = await markMissed();

  const due = await getPool().query(
    `select id from post_variants
      where status = 'scheduled' and ${dueWithinGraceSql("$1")}
      order by ${dueAtSql()}
      limit $2`,
    [missedGraceSeconds(), MAX_PER_SWEEP],
  );
  summary.due = due.rows.length;
  for (const row of due.rows as Array<{ id: string }>) {
    try {
      const result = await publish(row.id);
      if (result === "skipped") summary.skipped += 1;
      else summary.published += 1;
    } catch (err) {
      // One broken variant must not stop the others. (message only: never the error object)
      summary.errors += 1;
      console.error(`sweeper: publishing ${row.id} failed: ${(err as Error).message}`);
    }
  }
  if (summary.missed + summary.due > 0) console.log(`sweeper: ${JSON.stringify(summary)}`);
  return summary;
}
