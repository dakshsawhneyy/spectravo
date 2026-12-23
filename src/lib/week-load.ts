// What the week screen reads (M6, S-146). One query for the rows, two tiny ones for the counts. Every query is limited to the signed-in workspace.
//
// Which variants belong to a week, by the moment each is "about":
//   * live      -> when it was published, inside the week
//   * coming up -> when it is due (the retry time if it is retrying), before the week ends; on the CURRENT week also anything that is
//                  still waiting from earlier (a post that is overdue must not vanish from the screen just because the week turned)
//   * failed / missed -> when it was due, inside the week; on the CURRENT week also the 60 days before it, so a failure from last
//                  week does not disappear when the calendar turns
//   * paused    -> when it was due, inside the week; on the CURRENT week every paused post, whatever its time (it is waiting for the
//                  person to reconnect a login, so it must not vanish because its time is long past or still far away)
// Drafts and cancelled posts are not on this screen (the Posts page has them).
//
// S-197: the SQL below is shared with the month (src/lib/month-load.ts), so a week and a month use ONE definition of "which rows belong". The week is cut at
// WEEK_ROW_LIMIT lines, and the cut keeps the rows that need the person first (failed, missed, paused, being sent, already due), then the newest: what is
// left out is never the thing the top lines count. `matched` is the true number of lines, so the screen can say "showing the first 300 of 412".
// After the rows that need you, the current week keeps the lines nearest to now, a future week the earliest, a past week the newest (CUT_ORDER_SQL, S-214 N3).
import { ABSENT_BY_USER_CODE } from "@/lib/absent-by-user";
import { getPool } from "@/lib/db";
import { LOGIN_ENDED_MISSED_SQL } from "@/lib/missed-cause";
import { isPlatformId } from "@/platforms/rules";
import type { WeekRowInput } from "@/lib/week-view";

export const WEEK_ROW_LIMIT = 300;
export const CARRY_OVER_DAYS = 60;

/** The rows, one per variant, with everything describeVariant needs ($1 = workspace). Ends the first CTE; the caller adds its own select (or more CTEs after a comma). */
export const VARIANT_ROWS_SQL = `with v as (
       select v.id as variant_id, v.post_id, v.status, v.body, v.external_url, v.external_post_id, v.scheduled_at, v.scheduled_timezone, v.retry_at,
              case when v.status = 'published' then coalesce(v.published_at, v.updated_at)
                   when v.status = 'scheduled' then coalesce(v.retry_at, v.scheduled_at)
                   else coalesce(v.scheduled_at, v.updated_at) end as at,
              coalesce(c.platform, v.pending_platform) as platform,
              a.status as attempt_status, a.error_message, a.error_code as attempt_code, a.n as attempt_count, v.attempts_at_schedule,
              -- S-178 N2: has a person EVER settled an attempt of this tab with "It is not there" (not only the newest one)?
              exists (select 1 from publish_attempts z where z.post_variant_id = v.id and z.error_code = '${ABSENT_BY_USER_CODE}') as any_look,
              ${LOGIN_ENDED_MISSED_SQL} as missed_login_ended
         from post_variants v
         left join connections c on c.workspace_id = v.workspace_id and c.id = v.connection_id
         left join lateral (
           select status, error_message, error_code, attempt_number as n from publish_attempts
            where post_variant_id = v.id order by attempt_number desc limit 1
         ) a on true
        where v.workspace_id = $1 and v.status in ('scheduled', 'publishing', 'published', 'failed', 'missed', 'paused'))`;

/** Which rows of `v` belong to the days on screen ($2 first instant, $3 end, $4 is the current stretch, $5 carry-over start). */
export const IN_WINDOW_SQL = `((status = 'published' and at >= $2::timestamptz and at < $3::timestamptz)
         or (status in ('scheduled', 'publishing') and at < $3::timestamptz and ($4::boolean or at >= $2::timestamptz))
         or (status = 'paused' and ($4::boolean or (at >= $2::timestamptz and at < $3::timestamptz)))
         or (status in ('failed', 'missed') and at < $3::timestamptz and at >= (case when $4::boolean then $5::timestamptz else $2::timestamptz end)))`;

/**
 * Rows that can need the person: failed, missed, paused, being sent (it may be "not sure"), scheduled with a retry time (it is retrying), or scheduled with its
 * time already past (it may be late).
 * The lines at the top ("2 posts failed ...") are worked out from exactly these rows, by the same code the list uses (describeVariant decides which of
 * them is late, not sure, or looked-for), so no state word is written twice. `nowParam` is the placeholder that holds the clock, e.g. "$7".
 */
export const attentionSql = (nowParam: string) =>
  `(status in ('failed', 'missed', 'paused', 'publishing') or (status = 'scheduled' and (at < ${nowParam}::timestamptz or retry_at is not null)))`;

export type WeekRange = { start: Date; end: Date; isCurrent: boolean };

/**
 * Which lines are kept when a week has more than WEEK_ROW_LIMIT (S-214 N3, Skeptic S-200). The lines that need the person always come first, the newest of
 * them first. After those:
 *   * the CURRENT week keeps the lines nearest to now (today's), on either side of now;
 *   * a FUTURE week keeps the earliest;
 *   * a PAST week keeps the newest.
 * $2 = first instant of the week, $4 = the current week, $7 = now. (`cutOrderWords` in week-view-calendar.ts says this in plain words; keep them together.)
 */
export const CUT_ORDER_SQL = `(case when needs_person then -extract(epoch from at)
                                   when $4::boolean then abs(extract(epoch from at - $7::timestamptz))
                                   when $2::timestamptz > $7::timestamptz then extract(epoch from at)
                                   else -extract(epoch from at) end)`;

/** The query parameters $1-$5 of the two SQL pieces above. */
export const windowParams = (workspaceId: string, range: WeekRange): [string, Date, Date, boolean, Date] => [
  workspaceId,
  range.start,
  range.end,
  range.isCurrent,
  new Date(range.start.getTime() - CARRY_OVER_DAYS * 24 * 3600_000),
];

export type WeekData = {
  rows: WeekRowInput[];
  /** More lines matched than WEEK_ROW_LIMIT: some were left out (the ones that need you are kept first). */
  truncated: boolean;
  /** How many lines belong to the screen, left out or not. */
  matched: number;
  /** More lines need the person than WEEK_ROW_LIMIT: even the lines at the top count only the ones that were read. */
  attentionCut: boolean;
  /** How many lines belong to no day of this week (the lane "From other days"), read or not. All of them need the person, so they are read before every other line. */
  laneMatched: number;
  /** Posts still waiting for a time after this week (only asked for on the current week). */
  later: number;
  /** Has this person ever written a post? (An empty week for someone with no posts says how to start.) */
  hasAnyPost: boolean;
};

/** One database row as the pure model wants it. */
export function toRowInput(x: Record<string, unknown>): WeekRowInput {
  return {
    variantId: x.variant_id as string,
    postId: x.post_id as string,
    platform: isPlatformId(x.platform) ? x.platform : null,
    status: x.status as string,
    body: x.body as string,
    at: new Date(x.at as string),
    externalUrl: (x.external_url as string | null) ?? null,
    scheduledAt: x.scheduled_at ? new Date(x.scheduled_at as string) : null,
    scheduledTimezone: (x.scheduled_timezone as string | null) ?? null,
    retryAt: x.retry_at ? new Date(x.retry_at as string) : null,
    attemptStatus: (x.attempt_status as string | null) ?? null,
    attemptError: (x.error_message as string | null) ?? null,
    attemptCode: (x.attempt_code as string | null) ?? null,
    attemptCount: Number(x.attempt_count ?? 0),
    attemptsAtSchedule: Number(x.attempts_at_schedule ?? 0),
    anyLookNotSeen: x.any_look === true,
    missedLoginEnded: x.status === "missed" && x.missed_login_ended === true,
    confirmedByYou: x.status === "published" && typeof x.external_post_id === "string" && x.external_post_id.startsWith("manual:"),
  };
}

/** The two small reads every calendar view ends with: posts waiting after the stretch (current stretch only) and "has this person ever written a post". */
export async function loadLaterAndAny(workspaceId: string, end: Date, isCurrent: boolean): Promise<{ later: number; hasAnyPost: boolean }> {
  const pool = getPool();
  let later = 0;
  if (isCurrent) {
    const l = await pool.query(
      `select count(distinct post_id)::int as n from post_variants
        where workspace_id = $1 and status = 'scheduled' and coalesce(retry_at, scheduled_at) >= $2::timestamptz`,
      [workspaceId, end],
    );
    later = (l.rows[0]?.n as number) ?? 0;
  }
  const any = await pool.query("select exists(select 1 from posts where workspace_id = $1) as any", [workspaceId]);
  return { later, hasAnyPost: Boolean(any.rows[0]?.any) };
}

export async function loadWeek(workspaceId: string, range: WeekRange, now: Date = new Date()): Promise<WeekData> {
  const pool = getPool();
  const r = await pool.query(
    `${VARIANT_ROWS_SQL}, w as (select v.*, ${attentionSql("$7")} as needs_person from v where ${IN_WINDOW_SQL})
     select w.*, count(*) over ()::int as matched, (count(*) filter (where needs_person) over ())::int as attention_matched,
            -- S-219 N5: the lines that belong to no day of this week (carried from before, or paused for later): the lane "From other days" and its own true count
            (count(*) filter (where at < $2::timestamptz or at >= $3::timestamptz) over ())::int as lane_matched
       from w
      order by needs_person desc, ${CUT_ORDER_SQL}, variant_id
      limit $6`,
    [...windowParams(workspaceId, range), WEEK_ROW_LIMIT, now],
  );
  const matched = (r.rows[0]?.matched as number | undefined) ?? 0;
  const rows = r.rows.map(toRowInput);
  const attentionShown = r.rows.filter((x) => x.needs_person === true).length;
  const { later, hasAnyPost } = await loadLaterAndAny(workspaceId, range.end, range.isCurrent);
  return { rows, truncated: matched > rows.length, matched, attentionCut: ((r.rows[0]?.attention_matched as number | undefined) ?? 0) > attentionShown, laneMatched: (r.rows[0]?.lane_matched as number | undefined) ?? 0, later, hasAnyPost };
}
