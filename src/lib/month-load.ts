// What the MONTH screen reads (S-197, Skeptic S-192 F1). The month does not use the week's list loader any more: a month of 35-42 days can hold far more
// lines than one week's cap, and cutting the oldest ones made the month say false things ("Nothing on this day" for a day that has posts, no "needs you"
// line while a failure sat in the cut part).
//
// What it reads instead (the SAME rows as the week and the list: the SQL pieces are shared, see week-load.ts):
//   1. COUNTS, from the database, over the whole window: lines per day, and lines that belong to no day on screen. No cap.
//   2. CHIPS: only the first few per day (MONTH_CHIPS_PER_DAY, enough for three chips and four phone dots) and the newest few of "other days" (the lane).
//   3. ATTENTION rows: every failed / missed / paused / being-sent row and every scheduled row already due in the window, up to MONTH_ATTENTION_LIMIT.
//      The top lines ("2 posts failed ...") are counted from these by the list's own code; the number of such rows is counted in SQL too, so the screen can
//      say so when even these do not all fit.
//   4. When a day is opened (?day=), loadDay reads that whole day (up to DAY_ROW_LIMIT) and its true number of lines.
// A day's bucket is decided by the database from the SAME day boundaries (DST-correct instants) that the page computed, so "which day" is the same
// answer in the counts, the chips and the opened day.
import { getPool } from "@/lib/db";
import { attentionSql, IN_WINDOW_SQL, loadLaterAndAny, toRowInput, VARIANT_ROWS_SQL, windowParams, type WeekRange } from "@/lib/week-load";
import { PLATFORM_IDS } from "@/platforms/rules";
import type { WeekRowInput } from "@/lib/week-view";

/** Lines read per day for the grid: three chips plus one more, so a phone can draw four dots and know there are more. */
export const MONTH_CHIPS_PER_DAY = 4;
/** Lines read for "From other days" (carried from earlier, or paused until later): the newest ones; the rest are counted. */
export const MONTH_LANE_LIMIT = 10;
/** The most "needs you" rows read for the lines at the top. */
export const MONTH_ATTENTION_LIMIT = 1000;
/** The most lines read for ONE opened day. */
export const DAY_ROW_LIMIT = 300;

export type MonthWindow = WeekRange & {
  /** The calendar days on screen, "YYYY-MM-DD", Monday first. */
  days: readonly string[];
  /** The first instant of each day in `days`, then the end of the last one (days.length + 1 instants, strictly rising). */
  bounds: readonly Date[];
};

export type MonthData = {
  /** Lines per day on screen, from the database. A day without lines is 0. A line is one platform of a post. */
  counts: Record<string, number>;
  /** The same days counted as distinct posts (a post on two platforms is two lines). */
  postCounts: Record<string, number>;
  /** Lines that belong to no day on screen, from the database. */
  outsideCount: number;
  /** The first MONTH_CHIPS_PER_DAY lines of each day and the newest MONTH_LANE_LIMIT of the lane. Not everything. */
  rows: WeekRowInput[];
  /** Every row that can need the person (up to MONTH_ATTENTION_LIMIT). */
  attention: WeekRowInput[];
  /** How many such rows there are in the database. More than `attention.length` = the top lines count only the rows that were read. */
  attentionMatched: number;
  later: number;
  hasAnyPost: boolean;
};

const platformRankSql = `case platform ${PLATFORM_IDS.map((p, i) => `when '${p}' then ${i}`).join(" ")} else 99 end`;

/** `v` of the shared SQL, narrowed to the window, with the day each row is on (1..N; 0 before the first day, N+1 after the last). `$6` = the day boundaries. */
const monthBase = `${VARIANT_ROWS_SQL},
     m as (select v.*, width_bucket(v.at, $6::timestamptz[]) as bk from v where ${IN_WINDOW_SQL}),
     d as (select m.*, case when bk between 1 and $7::int then bk else 0 end as dk from m)`;

const baseParams = (workspaceId: string, w: MonthWindow) => [...windowParams(workspaceId, w), w.bounds.map((b) => b.toISOString()), w.days.length] as const;

export async function loadMonth(workspaceId: string, w: MonthWindow, now: Date = new Date()): Promise<MonthData> {
  const pool = getPool();
  const base = baseParams(workspaceId, w);
  const [counted, chipped, needing, tail] = await Promise.all([
    pool.query(`${monthBase} select dk, count(*)::int as n, count(distinct post_id)::int as posts from d group by dk`, [...base]),
    pool.query(
      `${monthBase},
       r as (select d.*,
                    row_number() over (partition by dk order by at, ${platformRankSql}, variant_id) as rn_day,
                    row_number() over (partition by dk order by at desc, variant_id) as rn_lane
               from d)
       select * from r where (dk > 0 and rn_day <= $8::int) or (dk = 0 and rn_lane <= $9::int)`,
      [...base, MONTH_CHIPS_PER_DAY, MONTH_LANE_LIMIT],
    ),
    pool.query(
      `${monthBase} select d.*, count(*) over ()::int as matched from d where ${attentionSql("$8")} order by at desc, variant_id limit $9`,
      [...base, now, MONTH_ATTENTION_LIMIT],
    ),
    loadLaterAndAny(workspaceId, w.end, w.isCurrent),
  ]);
  const counts: Record<string, number> = Object.fromEntries(w.days.map((day) => [day, 0]));
  const postCounts: Record<string, number> = Object.fromEntries(w.days.map((day) => [day, 0]));
  let outsideCount = 0;
  for (const x of counted.rows) {
    if ((x.dk as number) === 0) outsideCount += x.n as number;
    else {
      counts[w.days[(x.dk as number) - 1]] = x.n as number;
      postCounts[w.days[(x.dk as number) - 1]] = x.posts as number;
    }
  }
  return {
    counts,
    postCounts,
    outsideCount,
    rows: chipped.rows.map(toRowInput),
    attention: needing.rows.map(toRowInput),
    attentionMatched: (needing.rows[0]?.matched as number | undefined) ?? 0,
    later: tail.later,
    hasAnyPost: tail.hasAnyPost,
  };
}

export type DayData = { rows: WeekRowInput[]; /** The true number of lines on that day. */ matched: number; /** How many distinct posts those lines are. */ postsMatched: number };

/** One whole day of the month window (up to DAY_ROW_LIMIT lines, in time order), and how many lines (and posts) the day really has. */
export async function loadDay(workspaceId: string, w: MonthWindow, ymd: string): Promise<DayData> {
  const idx = w.days.indexOf(ymd);
  if (idx < 0) return { rows: [], matched: 0, postsMatched: 0 };
  const r = await getPool().query(
    `${monthBase} select d.*, count(*) over ()::int as matched, (select count(distinct x.post_id)::int from d x where x.dk = $8::int) as posts_matched
       from d where dk = $8::int order by at, ${platformRankSql}, variant_id limit $9::int`,
    [...baseParams(workspaceId, w), idx + 1, DAY_ROW_LIMIT],
  );
  return { rows: r.rows.map(toRowInput), matched: (r.rows[0]?.matched as number | undefined) ?? 0, postsMatched: (r.rows[0]?.posts_matched as number | undefined) ?? 0 };
}

/** The window of a month screen: its days, and the instant each day starts (the page computes them with startOfDay, DST-correct). */
export function monthWindow(range: { start: Date; end: Date; isCurrent: boolean; days: string[] }, startOf: (ymd: string) => Date): MonthWindow {
  return { start: range.start, end: range.end, isCurrent: range.isCurrent, days: range.days, bounds: [...range.days.map(startOf), range.end] };
}
