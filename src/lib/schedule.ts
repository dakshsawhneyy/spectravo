// Scheduling helpers: resolve a wall-clock time, cancel a scheduled variant, explain a refusal.
// (work/builder/m3-design.md sections 1, 2, 7; work/builder/m4-design.md section 1b)
//
// M4 / S3a: everything that PUTS a variant on the calendar (schedule, Post now, Schedule again, Post it now,
// change the time) is now ONE function, `moveToScheduled` in src/lib/move-to-scheduled.ts. The three older
// paths (schedulePost, postNow, rescheduleVariant) were deleted and their tests ported to it.
//
// What stays here:
//   * The user's wall-clock time + IANA zone are converted ON THE SERVER (schedule-time.ts) to a UTC
//     instant; the DST rules live there.
//   * Every change of a scheduled variant is ONE compare-and-set UPDATE on `status`, so cancel,
//     reschedule and the worker's claim can never both win. The loser matches 0 rows and is told why.
import { getPool } from "@/lib/db";
import { isStuckUnknown } from "@/lib/human-only";
import { alreadySendingMessage } from "@/lib/platform-name";
import { checkScheduleWindow, resolveLocalTime } from "@/lib/schedule-time";
import { isPlatformId, type PlatformId } from "@/platforms/rules";

export type ScheduledWhen = {
  utc: Date;
  timeZone: string;
  kind: "normal" | "gap" | "overlap";
  /** A plain sentence when the wall time was moved/ambiguous (DST), else null. */
  note: string | null;
};

type Failure = { ok: false; code: string; message: string; /** S-168: the platform a refusal is about, only set for a stuck tab (see explainRefusal), so the post page can name the RIGHT tab. */ platforms?: PlatformId[] };

/** Local wall time + zone -> checked UTC instant. Used by moveToScheduled. */
export function resolveWhen(localDateTime: string, timeZone: string, now: Date = new Date()): { ok: true; when: ScheduledWhen } | Failure {
  const r = resolveLocalTime(localDateTime, timeZone);
  if (!r.ok) return r;
  const window = checkScheduleWindow(r.utc, now);
  if (!window.ok) return window;
  return { ok: true, when: { utc: r.utc, timeZone: r.timeZone, kind: r.kind, note: r.note } };
}

// ---- cancel -----------------------------------------------------------------------------------

export type ChangeResult = { ok: true; when: ScheduledWhen | null; alreadyDone?: boolean } | Failure;

/** Why a compare-and-set matched nothing, in words. `status` is what the variant is NOW. */
export function explainRefusal(status: string | undefined, wanted: "cancel" | "reschedule", platform: string = "bluesky", stuckUnknown = false): Failure {
  switch (status) {
    case undefined:
      return { ok: false, code: "not_found", message: "That post does not exist." };
    case "publishing":
      // S-168 (the A2 follow-up "the banner names the wrong tab"): the ?m= code carries no tab, so a STUCK tab names its platform in the redirect (?pl=). A tab
      // really in flight stays exactly as before (no platforms key: the Bluesky refusals are unchanged byte for byte).
      return { ok: false, code: "already_sending", message: alreadySendingMessage(platform, stuckUnknown), ...(stuckUnknown && isPlatformId(platform) ? { platforms: [platform] } : {}) };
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

async function currentStatus(variantId: string, workspaceId: string): Promise<{ status: string; platform: string; stuckUnknown: boolean } | undefined> {
  const r = await getPool().query(
    `select v.status, coalesce(c.platform, v.pending_platform, 'bluesky') as platform,
            (select a.status from publish_attempts a where a.post_variant_id = v.id order by a.attempt_number desc limit 1) as attempt_status
       from post_variants v
       left join connections c on c.workspace_id = v.workspace_id and c.id = v.connection_id
      where v.id = $1 and v.workspace_id = $2`,
    [variantId, workspaceId],
  );
  const row = r.rows[0];
  if (!row) return undefined;
  const platform = row.platform as string;
  return { status: row.status as string, platform, stuckUnknown: isStuckUnknown(platform, row.attempt_status as string | null) };
}

/** scheduled -> cancelled, and (M5a A3) paused -> cancelled: a post held because its login ended can be given up on. Cancelling twice is fine (the second click is told it is already done). */
export async function cancelVariant(input: { workspaceId: string; variantId: string }): Promise<ChangeResult> {
  const r = await getPool().query(
    `update post_variants set status = 'cancelled', retry_at = null, updated_at = now()
      where id = $1 and workspace_id = $2 and status in ('scheduled', 'paused')
      returning id`,
    [input.variantId, input.workspaceId],
  );
  if (r.rowCount === 1) return { ok: true, when: null };
  const now = await currentStatus(input.variantId, input.workspaceId);
  if (now?.status === "cancelled") return { ok: true, when: null, alreadyDone: true };
  return explainRefusal(now?.status, "cancel", now?.platform, now?.stuckUnknown);
}
