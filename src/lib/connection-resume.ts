// M5a slice A3: the reconnect gives paused posts back (design 5c, row "Reconnect succeeds"; design 4d step 10).
//
//   resumePaused : after a reconnect, each `paused` post of that login, judged by ITS OWN due time (never by when it was paused):
//                    due in the future, or late by no more than the grace  -> `scheduled` again, same text and time, a fresh queue job
//                    later than the grace                                   -> `missed` + the usual `missed` alert. NEVER sent late.
//
// It runs INSIDE the callback's transaction (the one that saves the new login), so the login and its posts move together or not at all.
// Lock order: the login's row was just updated by the save, then the post rows (the same order as expireConnection).
import type { PgBoss } from "pg-boss";
import { enqueueAlerts } from "@/lib/alerts";
import { PUBLISH_QUEUE, sendInTransaction, type PublishJobData } from "@/lib/queue";
import { missedGraceSeconds, missedSql } from "@/lib/schedule-policy";
import type { Tx } from "@/worker/jobs/settle";

export type ResumeResult = { resumed: number; missed: number };

/**
 * Reconnect succeeded (callback step 10, inside the save transaction). Safe to run twice: the second run finds nothing `paused`.
 * `getBoss` is only called when something is to be scheduled; if the queue cannot be reached the posts are still `scheduled` and the
 * sweeper (every 15 s) picks them up, so a reconnect never fails because of the queue.
 */
export async function resumePaused(
  client: Tx,
  input: { workspaceId: string; connectionId: string; getBoss?: () => Promise<PgBoss> },
): Promise<ResumeResult> {
  // 1. Too late: the SAME rule the sweeper uses for "missed" (schedule-policy.ts), so the two can never disagree.
  const late = await client.query(
    `update post_variants set status = 'missed', retry_at = null, updated_at = now()
      where workspace_id = $1 and connection_id = $2 and status = 'paused' and ${missedSql("$3")}
      returning id, scheduled_at`,
    [input.workspaceId, input.connectionId, missedGraceSeconds()],
  );
  for (const row of late.rows as Array<{ id: string; scheduled_at: Date }>) {
    await enqueueAlerts(client, { workspaceId: input.workspaceId, variantId: row.id, kind: "missed", discriminator: Math.floor(new Date(row.scheduled_at).getTime() / 1000) });
  }
  // 2. Everything else that is still paused is in the future or inside the grace: it goes back to `scheduled`, text and time unchanged.
  // The retry budget starts again (attempts_at_schedule = attempts so far), like any deliberate re-schedule.
  const back = await client.query(
    `update post_variants v set status = 'scheduled', retry_at = null, updated_at = now(),
            attempts_at_schedule = coalesce((select max(attempt_number) from publish_attempts a where a.post_variant_id = v.id), 0)
      where v.workspace_id = $1 and v.connection_id = $2 and v.status = 'paused'
      returning v.id, (v.scheduled_at > now()) as in_future, v.scheduled_at`,
    [input.workspaceId, input.connectionId],
  );
  const rows = back.rows as Array<{ id: string; in_future: boolean; scheduled_at: Date }>;
  if (rows.length > 0 && input.getBoss) {
    let boss: PgBoss | null = null;
    try {
      boss = await input.getBoss();
    } catch {
      boss = null; // the sweeper will find them
    }
    if (boss) {
      for (const row of rows) {
        const data: PublishJobData = { variantId: row.id };
        await sendInTransaction(boss, client, PUBLISH_QUEUE, data, row.in_future ? { startAfter: new Date(row.scheduled_at) } : {});
      }
    }
  }
  return { resumed: rows.length, missed: late.rows.length };
}
