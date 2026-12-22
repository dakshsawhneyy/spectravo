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
import { LOGIN_ENDED_MISSED_CODE } from "@/lib/missed-cause";
import { loginEndedMissedMessage } from "@/lib/platform-name";
import { PUBLISH_QUEUE, sendInTransaction, type PublishJobData } from "@/lib/queue";
import { missedGraceSeconds, missedSql } from "@/lib/schedule-policy";
import type { Tx } from "@/worker/jobs/settle";

export type ResumeResult = { resumed: number; missed: number };

/**
 * A PAUSED post becomes Missed (the reconnect came after its time + the grace, or it waited more than 7 days). Call it in the SAME transaction
 * as the move to `missed`. It does the two things that must travel with it:
 *   1. records the TRUE cause: one `failed` attempt row (code login_ended_missed, nothing was sent), which the post page, /week and the alert
 *      read, so none of them says "the worker was probably not running" (S-165 F1). `on conflict do nothing`: this can never fail a reconnect.
 *   2. the usual `missed` alert (same key as the sweeper's, so one missed post never gets two).
 */
export async function markPausedMissed(
  client: Tx,
  input: { workspaceId: string; variantId: string; platform: string; scheduledAt: Date },
): Promise<void> {
  await client.query(
    `insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, error_code, error_message, finished_at)
     select $1, $2, n.n, $2::text || ':' || n.n::text, 'failed', $3, $4, now()
       from (select coalesce(max(attempt_number), 0) + 1 as n from publish_attempts where post_variant_id = $2) n
     on conflict do nothing`,
    [input.workspaceId, input.variantId, LOGIN_ENDED_MISSED_CODE, loginEndedMissedMessage(input.platform, Math.round(missedGraceSeconds() / 60))],
  );
  await enqueueAlerts(client, { workspaceId: input.workspaceId, variantId: input.variantId, kind: "missed", discriminator: Math.floor(new Date(input.scheduledAt).getTime() / 1000) });
}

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
  if (late.rows.length > 0) {
    const conn = await client.query("select platform from connections where id = $1 and workspace_id = $2", [input.connectionId, input.workspaceId]);
    const platform = String((conn.rows[0] as { platform?: string } | undefined)?.platform ?? "");
    for (const row of late.rows as Array<{ id: string; scheduled_at: Date }>) {
      await markPausedMissed(client, { workspaceId: input.workspaceId, variantId: row.id, platform, scheduledAt: row.scheduled_at });
    }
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
