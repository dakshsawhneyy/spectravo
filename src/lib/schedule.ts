// Scheduling: put a post on the calendar, cancel it, move it. (work/builder/m3-design.md, sections 1, 2, 7)
//
// The same shape as "Post now" (src/lib/post-now.ts), with one more thing decided: WHEN.
//   * The user's wall-clock time + IANA zone are converted ON THE SERVER (schedule-time.ts) to a UTC
//     instant; the DST rules live there.
//   * The post, its variant (status 'scheduled', scheduled_at = that instant) and a pg-boss job
//     with startAfter = that instant are written in ONE transaction. The job is the wake-up call;
//     the database row is the truth (the sweeper finds due rows even if the job is lost).
//   * Every change of a scheduled variant is ONE compare-and-set UPDATE on `status`, so cancel,
//     reschedule and the worker's claim can never both win. The loser matches 0 rows and is told why.
//   * Double click / two tabs: the same client_request_id -> the unique index lets one post exist.
import { getPool } from "@/lib/db";
import { PUBLISH_QUEUE, getQueueSender, sendInTransaction, type PublishJobData } from "@/lib/queue";
import { DRAFT_REFUSAL, checkText } from "@/lib/post-now";
import { checkScheduleWindow, resolveLocalTime } from "@/lib/schedule-time";

export type ScheduledWhen = {
  utc: Date;
  timeZone: string;
  kind: "normal" | "gap" | "overlap";
  /** A plain sentence when the wall time was moved/ambiguous (DST), else null. */
  note: string | null;
};

type Failure = { ok: false; code: string; message: string };

/** Local wall time + zone -> checked UTC instant. Shared by schedule and reschedule. */
export function resolveWhen(localDateTime: string, timeZone: string, now: Date = new Date()): { ok: true; when: ScheduledWhen } | Failure {
  const r = resolveLocalTime(localDateTime, timeZone);
  if (!r.ok) return r;
  const window = checkScheduleWindow(r.utc, now);
  if (!window.ok) return window;
  return { ok: true, when: { utc: r.utc, timeZone: r.timeZone, kind: r.kind, note: r.note } };
}

export type ScheduleResult =
  | { ok: true; postId: string; variantId: string; duplicate: boolean; when: ScheduledWhen | null }
  | Failure;

export async function schedulePost(input: {
  workspaceId: string;
  userId: string;
  connectionId: string;
  clientRequestId: string;
  text: string;
  /** "2026-12-04T22:00" as typed, in `timeZone` */
  localDateTime: string;
  timeZone: string;
  now?: Date;
}): Promise<ScheduleResult> {
  const checked = checkText(input.text);
  if (!checked.ok) return checked;
  const resolved = resolveWhen(input.localDateTime, input.timeZone, input.now);
  if (!resolved.ok) return resolved;
  const { when } = resolved;

  const boss = await getQueueSender();
  const client = await getPool().connect();
  try {
    await client.query("begin");
    const conn = await client.query("select status from connections where id = $1 and workspace_id = $2", [
      input.connectionId,
      input.workspaceId,
    ]);
    if (conn.rowCount === 0) {
      await client.query("rollback");
      return { ok: false, code: "no_connection", message: "Connect Bluesky first." };
    }
    if (conn.rows[0].status !== "active") {
      await client.query("rollback");
      return { ok: false, code: "connection_inactive", message: "The Bluesky connection needs to be reconnected before scheduling." };
    }

    // Double click / two tabs / retried request: only the first insert gets through.
    const post = await client.query(
      `insert into posts (workspace_id, user_id, client_request_id, body)
       values ($1, $2, $3, $4)
       on conflict (workspace_id, client_request_id) do nothing
       returning id`,
      [input.workspaceId, input.userId, input.clientRequestId, checked.text],
    );
    if (post.rowCount === 0) {
      await client.query("rollback");
      // Use the SAME connection (already out of the transaction): asking the pool for a second
      // one while holding this one starves the pool when many requests collide at once.
      const existing = await client.query(
        `select p.id as post_id, v.id as variant_id, v.status as variant_status
           from posts p join post_variants v on v.workspace_id = p.workspace_id and v.post_id = p.id
          where p.workspace_id = $1 and p.client_request_id = $2
          order by (v.status = 'draft') desc limit 1`,
        [input.workspaceId, input.clientRequestId],
      );
      const row = existing.rows[0] as { post_id: string; variant_id: string; variant_status: string };
      // M4 (design 1b, F3): a post autosave created is a draft. "ok, duplicate" would enqueue nothing
      // and look like success: a silent no-post. Refuse until the one scheduling function (S3a) replaces this.
      if (row.variant_status === "draft") return { ok: false, code: "is_draft", message: DRAFT_REFUSAL };
      return { ok: true, postId: row.post_id, variantId: row.variant_id, duplicate: true, when: null };
    }
    const postId = post.rows[0].id as string;

    const variant = await client.query(
      `insert into post_variants
         (workspace_id, post_id, connection_id, body, status, scheduled_at, scheduled_timezone)
       values ($1, $2, $3, $4, 'scheduled', $5, $6)
       returning id`,
      [input.workspaceId, postId, input.connectionId, checked.text, when.utc, when.timeZone],
    );
    const variantId = variant.rows[0].id as string;

    const data: PublishJobData = { variantId };
    const jobId = await sendInTransaction(boss, client, PUBLISH_QUEUE, data, { startAfter: when.utc });
    if (!jobId) throw new Error("the queue did not accept the publish job");

    await client.query("commit");
    return { ok: true, postId, variantId, duplicate: false, when };
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// ---- cancel / reschedule ------------------------------------------------------------------------

export type ChangeResult = { ok: true; when: ScheduledWhen | null; alreadyDone?: boolean } | Failure;

/** Why a compare-and-set matched nothing, in words. `status` is what the variant is NOW. */
function explainRefusal(status: string | undefined, wanted: "cancel" | "reschedule"): Failure {
  switch (status) {
    case undefined:
      return { ok: false, code: "not_found", message: "That post does not exist." };
    case "publishing":
      return { ok: false, code: "already_sending", message: "It is being sent to Bluesky right now, so it can no longer be changed. This page will show whether it went out." };
    case "published":
      return { ok: false, code: "already_live", message: "It already went out, so it can no longer be changed." };
    case "cancelled":
      return { ok: false, code: "already_cancelled", message: "It is already cancelled." };
    default:
      return {
        ok: false,
        code: "not_changeable",
        message: wanted === "cancel" ? `It cannot be cancelled while it is "${status}".` : `It cannot be rescheduled while it is "${status}".`,
      };
  }
}

async function currentStatus(variantId: string, workspaceId: string): Promise<string | undefined> {
  const r = await getPool().query("select status from post_variants where id = $1 and workspace_id = $2", [variantId, workspaceId]);
  return r.rows[0]?.status as string | undefined;
}

/** scheduled -> cancelled. Cancelling twice is fine (the second click is told it is already done). */
export async function cancelVariant(input: { workspaceId: string; variantId: string }): Promise<ChangeResult> {
  const r = await getPool().query(
    `update post_variants set status = 'cancelled', retry_at = null, updated_at = now()
      where id = $1 and workspace_id = $2 and status = 'scheduled'
      returning id`,
    [input.variantId, input.workspaceId],
  );
  if (r.rowCount === 1) return { ok: true, when: null };
  const status = await currentStatus(input.variantId, input.workspaceId);
  if (status === "cancelled") return { ok: true, when: null, alreadyDone: true };
  return explainRefusal(status, "cancel");
}

/**
 * Put a variant back on the calendar: from scheduled / cancelled / missed / failed (all PROVEN not
 * posted; the one-live-attempt index still blocks anything with a started/unknown/succeeded attempt)
 * to 'scheduled' at a new time ("now" = due immediately, e.g. "Post it now" on a missed post).
 * A new pg-boss job is queued for the new time; the old job (if any) becomes harmless: when it fires,
 * the claim finds the variant not due / not scheduled and does nothing.
 */
export async function rescheduleVariant(input: {
  workspaceId: string;
  variantId: string;
  at: { kind: "now" } | { kind: "local"; localDateTime: string; timeZone: string };
  now?: Date;
}): Promise<ChangeResult> {
  let when: ScheduledWhen | null = null;
  if (input.at.kind === "local") {
    const resolved = resolveWhen(input.at.localDateTime, input.at.timeZone, input.now);
    if (!resolved.ok) return resolved;
    when = resolved.when;
  }

  const boss = await getQueueSender();
  const client = await getPool().connect();
  try {
    await client.query("begin");
    // Do not put a post on the calendar for an account that cannot send it.
    const conn = await client.query(
      `select c.status from post_variants v join connections c on c.workspace_id = v.workspace_id and c.id = v.connection_id
        where v.id = $1 and v.workspace_id = $2`,
      [input.variantId, input.workspaceId],
    );
    if (conn.rowCount === 1 && conn.rows[0].status !== "active") {
      await client.query("rollback");
      return { ok: false, code: "connection_inactive", message: "The Bluesky connection needs to be reconnected first." };
    }
    const r = await client.query(
      `update post_variants
          set status = 'scheduled',
              scheduled_at = coalesce($3::timestamptz, now()),
              scheduled_timezone = coalesce($4, scheduled_timezone),
              retry_at = null,
              attempts_at_schedule = coalesce((select max(attempt_number) from publish_attempts where post_variant_id = post_variants.id), 0),
              updated_at = now()
        where id = $1 and workspace_id = $2 and status in ('scheduled', 'cancelled', 'missed', 'failed')
        returning id`,
      [input.variantId, input.workspaceId, when?.utc ?? null, when?.timeZone ?? null],
    );
    if (r.rowCount !== 1) {
      await client.query("rollback");
      return explainRefusal(await currentStatus(input.variantId, input.workspaceId), "reschedule");
    }
    const data: PublishJobData = { variantId: input.variantId };
    const jobId = await sendInTransaction(boss, client, PUBLISH_QUEUE, data, when ? { startAfter: when.utc } : {});
    if (!jobId) throw new Error("the queue did not accept the publish job");
    await client.query("commit");
    return { ok: true, when };
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
