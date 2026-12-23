// The calendar grid of /week (S-188): the pure part. No database, no clock of its own, no React.
//
// What it does: it takes the rows that the week list already reads (src/lib/week-load.ts, the SAME query) and puts each one on a
// DAY (and an hour) of the person's own calendar: a week of seven days with an hour axis, or a month of five or six weeks.
// Every state word on a chip comes from toWeekRow -> describeVariant (src/lib/status.ts), the one place that names a state; nothing
// here names, decides or invents a state. A post is never moved to another day to make the grid tidier: a row whose moment is
// outside the days on screen (an old failure, a post that is long overdue, a paused post due much later) goes into `outside`,
// and the screen lists it above the grid with its own date.
import { addDays, mondayOf, weekRange, toWeekRow, FIRST_STEPS, type WeekOptions, type WeekRange, type WeekRow, type WeekRowInput, type WeekSection } from "@/lib/week-view";
import { isValidTimeZone, resolveLocalTime, wallInZone } from "@/lib/schedule-time";
import { PLATFORM_IDS } from "@/platforms/rules";

// ---- which view ---------------------------------------------------------------------------------------------------------

export type CalView = "week" | "month" | "list";
export const CAL_VIEWS: readonly CalView[] = ["week", "month", "list"];
export const VIEW_WORDS: Record<CalView, string> = { week: "Week", month: "Month", list: "List" };

/** `?view=`: anything else (missing, misspelt, repeated) is the Week grid. The old /week (no parameter) used to be the list; the list is `?view=list`. */
export function parseView(v: unknown): CalView {
  return v === "month" || v === "list" || v === "week" ? v : "week";
}

// ---- days ---------------------------------------------------------------------------------------------------------------

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;
const YM = /^(\d{4})-(\d{2})$/;

/** A real calendar date "YYYY-MM-DD" (2000-2100), or null. */
export function validYmd(s: unknown): string | null {
  if (typeof s !== "string") return null;
  const m = YMD.exec(s.trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 2000 || y > 2100) return null;
  const back = new Date(Date.UTC(y, mo - 1, d));
  return back.getUTCFullYear() === y && back.getUTCMonth() === mo - 1 && back.getUTCDate() === d ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/** The calendar date, and the clock time, of an instant in a zone. "2026-12-18", "09:00". */
export function dayAndTime(instant: Date, timeZone: string): { ymd: string; time: string; minute: number; hour: number } {
  const zone = isValidTimeZone(timeZone) ? timeZone : "UTC";
  const w = wallInZone(instant, zone); // "YYYY-MM-DDTHH:mm"
  const hour = Number(w.slice(11, 13));
  return { ymd: w.slice(0, 10), time: w.slice(11, 16), hour, minute: hour * 60 + Number(w.slice(14, 16)) };
}

/** The first instant of a calendar day in a zone (a midnight that does not exist moves forward, as everywhere else). */
export function startOfDay(ymd: string, timeZone: string): Date {
  const r = resolveLocalTime(`${ymd}T00:00`, timeZone);
  if (!r.ok) throw new Error(r.message);
  return r.utc;
}

// One formatter per set of options, made once: `new Intl.DateTimeFormat` costs about 60 microseconds, and a chip asked for two or three of them (S-197 L5, measured).
const dayFmtCache = new Map<string, Intl.DateTimeFormat>();
const dayFmt = (opts: Intl.DateTimeFormatOptions) => {
  const key = JSON.stringify(opts);
  let f = dayFmtCache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...opts });
    dayFmtCache.set(key, f);
  }
  return f;
};
const atNoon = (ymd: string) => new Date(`${ymd}T12:00:00Z`);

/** "Mon", "Fri" */
export const weekdayShort = (ymd: string) => dayFmt({ weekday: "short" }).format(atNoon(ymd));
/** "Friday 18 December" */
export const dayLong = (ymd: string) => {
  const d = atNoon(ymd);
  return `${dayFmt({ weekday: "long" }).format(d)} ${dayFmt({ day: "numeric", month: "long" }).format(d)}`;
};
export const dayNumber = (ymd: string) => Number(ymd.slice(8, 10));
/** "Dec" */
export const monthShort = (ymd: string) => dayFmt({ month: "short" }).format(atNoon(ymd));

/**
 * What a day link says in the month, as the SIGHTED person reads it: the number, and the month word on the first of a month ("5", "1 Jan"). A link's accessible
 * name must start with its visible words (WCAG 2.5.3 Label in Name, S-197 L3: voice-control users say what they see), so the label begins with this.
 */
export const dayVisible = (num: number, monthWord: string | null) => (monthWord ? `${num} ${monthWord}` : String(num));

// ---- the month ----------------------------------------------------------------------------------------------------------

export type MonthRange = {
  /** "2026-12" */
  month: string;
  /** "December 2026" */
  label: string;
  /** The calendar days on screen, Monday first: whole weeks, five or six of them (35 or 42 days). Days of the neighbouring months are in it. */
  days: string[];
  /** The same days, a week per entry. */
  weeks: string[][];
  /** First instant of the first day on screen, and of the day after the last one. DST-correct (a 23-hour or 25-hour day is still one day). */
  start: Date;
  end: Date;
  /** Is today inside the days on screen? (Then rows from before the screen that still wait are carried, as on the current week.) */
  isCurrent: boolean;
  /** Is this the month that contains today? */
  isThisMonth: boolean;
  tense: "past" | "current" | "future";
  prev: string;
  next: string;
  timeZone: string;
  today: string;
};

function monthKey(ymd: string): string {
  return ymd.slice(0, 7);
}

function shiftMonth(month: string, delta: number): string {
  const m = YM.exec(month)!;
  const idx = Number(m[1]) * 12 + (Number(m[2]) - 1) + delta;
  const y = Math.floor(idx / 12);
  return `${y}-${String((idx % 12) + 1).padStart(2, "0")}`;
}

/** "2026-12" or any date in the month ("2026-12-18"); nothing valid means the month that contains `now` in the person's zone. */
export function monthRange(input: { now: Date; timeZone: string; param?: string | null }): MonthRange {
  const timeZone = isValidTimeZone(input.timeZone) ? input.timeZone : "UTC";
  const today = dayAndTime(input.now, timeZone).ymd;
  const raw = (input.param ?? "").trim();
  const asked = validYmd(raw) ?? (YM.test(raw) ? validYmd(`${raw}-01`) : null);
  const month = asked ? monthKey(asked) : monthKey(today);
  const first = `${month}-01`;
  const lastDayNum = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  const last = `${month}-${String(lastDayNum).padStart(2, "0")}`;
  const gridStart = mondayOf(first)!;
  const gridEndExclusive = addDays(mondayOf(last)!, 7);
  const days: string[] = [];
  for (let d = gridStart; d < gridEndExclusive; d = addDays(d, 1)) days.push(d);
  const weeks: string[][] = [];
  for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7));
  const thisMonth = monthKey(today);
  const tense = month === thisMonth ? "current" : month < thisMonth ? "past" : "future";
  return {
    month,
    label: `${dayFmt({ month: "long" }).format(atNoon(first))} ${month.slice(0, 4)}`,
    days,
    weeks,
    start: startOfDay(gridStart, timeZone),
    end: startOfDay(gridEndExclusive, timeZone),
    isCurrent: today >= gridStart && today < gridEndExclusive,
    isThisMonth: tense === "current",
    tense,
    prev: shiftMonth(month, -1),
    next: shiftMonth(month, 1),
    timeZone,
    today,
  };
}

export { weekRange };

// ---- addresses ----------------------------------------------------------------------------------------------------------

export type CalLocation = { view: CalView; /** a Monday, for week and list */ week?: string | null; /** "YYYY-MM", for month */ month?: string | null; /** the day opened in the month view */ day?: string | null };

/**
 * The address of a screen. The current week / month is the plain address (no date in it), so a bookmark of /week always means "now".
 * Parameter order is fixed (view, week or month, day) so one screen has one address.
 */
export function calHref(loc: CalLocation, now: { monday: string; month: string }): string {
  const q: string[] = [];
  if (loc.view !== "week") q.push(`view=${loc.view}`);
  if (loc.view === "month") {
    if (loc.month && loc.month !== now.month) q.push(`month=${loc.month}`);
    if (loc.day) q.push(`day=${loc.day}`);
  } else if (loc.week && loc.week !== now.monday) {
    q.push(`week=${loc.week}`);
  }
  return q.length ? `/week?${q.join("&")}` : "/week";
}

/** Where each switch tab goes from here, so changing the view keeps the person on the same stretch of time. */
export function switchTargets(ctx: { view: CalView; monday: string; month: string; today: string; selectedDay?: string | null }): Record<CalView, CalLocation> {
  // A week that straddles two months belongs to the month of its Thursday (the ISO rule), unless it is today's week.
  const monthOfWeek = (monday: string) => (monday <= ctx.today && ctx.today < addDays(monday, 7) ? monthKey(ctx.today) : monthKey(addDays(monday, 3)));
  const weekOfMonth = (month: string) => {
    if (ctx.selectedDay && monthKey(ctx.selectedDay) === month) return mondayOf(ctx.selectedDay)!;
    if (monthKey(ctx.today) === month) return mondayOf(ctx.today)!;
    return mondayOf(`${month}-01`)!;
  };
  const week = ctx.view === "month" ? weekOfMonth(ctx.month) : ctx.monday;
  const month = ctx.view === "month" ? ctx.month : monthOfWeek(ctx.monday);
  return { week: { view: "week", week }, month: { view: "month", month }, list: { view: "list", week } };
}

// ---- chips --------------------------------------------------------------------------------------------------------------

/** One chip: one platform of one post, on the day and at the time it belongs to. */
export type CalChip = {
  /** The variant id (one chip per post variant). */
  key: string;
  postId: string;
  platform: WeekRow["platform"];
  platformName: string;
  /** From describeVariant, never from here. */
  state: WeekRow["state"];
  label: string;
  late: boolean;
  needsCheck: boolean;
  notSeen: boolean;
  /** The first line of the post. */
  text: string;
  /** "09:00", in the person's zone. */
  time: string;
  /** Minutes since midnight on the wall clock (0-1439). */
  minute: number;
  hour: number;
  /** "2026-12-18": the calendar day in the person's zone. */
  day: string;
  at: Date;
  openHref: string;
  /** For a screen reader and the tooltip: everything the chip says, in one sentence. It BEGINS with the words a sighted person reads on the chip (see chipName). */
  sentence: string;
};

/**
 * The accessible name of a chip (S-197 L3, WCAG 2.5.3 Label in Name): first the words that are visible on it, in the order they are drawn (the time, the state
 * word, the first line), then what only a screen reader needs (the platform and the day). `when` is the time as drawn ("14:30", or "Mon 21 Dec, 14:30" in a lane).
 */
export function chipName(c: { when: string; label: string; text: string; platformName: string; day: string }): string {
  // the first line may already end its own sentence ("... its time."): then no second full stop (S-214 N4)
  const stop = /[.!?\u2026]$/.test(c.text) ? "" : ".";
  return `${c.when} ${c.label} ${c.text}${stop} ${c.platformName}, ${dayLong(c.day)}`;
}

/** The first line of a post (first non-empty line, one space between words), cut at `max`. */
export function firstLine(body: string, max = 90): string {
  const line = body.split(/\r?\n/).map((l) => l.replace(/\s+/g, " ").trim()).find((l) => l.length > 0) ?? "";
  if (!line) return "No text";
  return line.length > max ? `${line.slice(0, max - 1).trim()}\u2026` : line;
}

export function toChip(input: WeekRowInput, opts: WeekOptions): CalChip {
  const row = toWeekRow(input, opts);
  const w = dayAndTime(row.at, opts.timeZone);
  const text = firstLine(input.body);
  return {
    key: row.key,
    postId: row.postId,
    platform: row.platform,
    platformName: row.platformName,
    state: row.state,
    label: row.label,
    late: row.late,
    needsCheck: row.needsCheck,
    notSeen: row.notSeen,
    text,
    time: w.time,
    minute: w.minute,
    hour: w.hour,
    day: w.ymd,
    at: row.at,
    openHref: row.openHref,
    sentence: chipName({ when: w.time, label: row.label, text, platformName: row.platformName, day: w.ymd }),
  };
}

const platformRank = (c: CalChip) => (c.platform ? PLATFORM_IDS.indexOf(c.platform) : 99);
/** Time first, then platform in the product's order, then id: the same order every time. */
export const byMoment = (a: CalChip, b: CalChip) => a.at.getTime() - b.at.getTime() || platformRank(a) - platformRank(b) || a.key.localeCompare(b.key);

/** Every chip on its day. Chips whose day is not one of `days` are returned in `outside` (never dropped, never moved). */
export function groupByDay(chips: readonly CalChip[], days: readonly string[]): { byDay: Map<string, CalChip[]>; outside: CalChip[] } {
  const byDay = new Map<string, CalChip[]>(days.map((d) => [d, []]));
  const outside: CalChip[] = [];
  for (const c of chips) {
    const list = byDay.get(c.day);
    if (list) list.push(c);
    else outside.push(c);
  }
  for (const list of byDay.values()) list.sort(byMoment);
  outside.sort(byMoment);
  return { byDay, outside };
}

// ---- where a login ends -------------------------------------------------------------------------------------------------

export type LoginEnd = { platform: string; status: string; hardExpiresAt: Date | null };
export type LoginMarker = { platform: "linkedin"; day: string; time: string; hour: number; ended: boolean; text: string };

/**
 * The marker for the day a LinkedIn login ends. DISPLAY ONLY: it reads the date that is stored (connections.hard_expires_at) and says nothing else.
 * No date stored = no marker (never invent one). A login that is no longer active and whose stored date is still ahead (the person disconnected it) has no
 * marker either: it did not end on that date, so the date would be false.
 */
export function loginMarker(conn: LoginEnd | null, now: Date, timeZone: string): LoginMarker | null {
  if (!conn || conn.platform !== "linkedin" || !conn.hardExpiresAt || Number.isNaN(conn.hardExpiresAt.getTime())) return null;
  const ended = conn.hardExpiresAt.getTime() <= now.getTime();
  if (!ended && conn.status !== "active") return null;
  const w = dayAndTime(conn.hardExpiresAt, timeZone);
  return { platform: "linkedin", day: w.ymd, time: w.time, hour: w.hour, ended, text: ended ? "LinkedIn login ended" : "LinkedIn login ends" };
}

// ---- the week grid ------------------------------------------------------------------------------------------------------

/** The hours always on screen (08:00 to 18:59); the grid grows to hold an earlier or later post, or the present moment. */
export const DEFAULT_FIRST_HOUR = 8;
export const DEFAULT_LAST_HOUR = 18;

export function hourSpan(chips: readonly { hour: number }[], extra: readonly number[] = []): { first: number; last: number } {
  let first = DEFAULT_FIRST_HOUR;
  let last = DEFAULT_LAST_HOUR;
  for (const h of [...chips.map((c) => c.hour), ...extra]) {
    if (h < first) first = h;
    if (h > last) last = h;
  }
  return { first, last };
}

export type WeekColumn = {
  ymd: string;
  weekday: string;
  num: number;
  /** "Dec", shown on the first day of a month and on the first column. */
  monthWord: string | null;
  isToday: boolean;
  chips: CalChip[];
  byHour: Map<number, CalChip[]>;
  marker: LoginMarker | null;
};

export type WeekGrid = {
  columns: WeekColumn[];
  /** The hour rows, e.g. 7..21. */
  hours: number[];
  /** Posts that belong to no day on screen (carried from earlier, or a paused post due later). */
  outside: CalChip[];
  total: number;
  /** Where "now" is: its day, hour and how far into the hour (0-1); null when today is not in this week. */
  now: { day: string; hour: number; fraction: number; time: string } | null;
  /** Some lines of this week were not read (more than the cap): a day with no chip may still have posts, so it must not say "nothing". */
  cut: boolean;
};

export function buildWeekGrid(input: { rows: readonly WeekRowInput[]; range: WeekRange; now: Date; opts: WeekOptions; marker?: LoginMarker | null; cut?: boolean }): WeekGrid {
  const { range, now, opts } = input;
  const days = Array.from({ length: 7 }, (_, i) => addDays(range.monday, i));
  const chips = input.rows.map((r) => toChip(r, opts));
  const { byDay, outside } = groupByDay(chips, days);
  const nowAt = dayAndTime(now, range.timeZone);
  const nowOnScreen = days.includes(nowAt.ymd);
  const onScreen = days.flatMap((d) => byDay.get(d) ?? []);
  const marker = input.marker && days.includes(input.marker.day) ? input.marker : null;
  const span = hourSpan(onScreen, [...(nowOnScreen ? [nowAt.hour] : []), ...(marker ? [marker.hour] : [])]);
  const hours = Array.from({ length: span.last - span.first + 1 }, (_, i) => span.first + i);
  const columns: WeekColumn[] = days.map((ymd, i) => {
    const list = byDay.get(ymd) ?? [];
    const byHour = new Map<number, CalChip[]>();
    for (const c of list) byHour.set(c.hour, [...(byHour.get(c.hour) ?? []), c]);
    return {
      ymd,
      weekday: weekdayShort(ymd),
      num: dayNumber(ymd),
      monthWord: i === 0 || dayNumber(ymd) === 1 ? monthShort(ymd) : null,
      isToday: ymd === nowAt.ymd,
      chips: list,
      byHour,
      marker: marker && marker.day === ymd ? marker : null,
    };
  });
  return { columns, hours, outside, total: chips.length, now: nowOnScreen ? { day: nowAt.ymd, hour: nowAt.hour, fraction: (nowAt.minute % 60) / 60, time: nowAt.time } : null, cut: input.cut === true };
}

// ---- where each counted post can be found in the list ---------------------------------------------------------------------

/** A week of the list (by its Monday) that holds some of the posts a line at the top counted, and how many posts. */
export type WeekLink = { monday: string; posts: number };
export type TopLineWeeks = { needs: WeekLink[]; looked: WeekLink[]; unsure: WeekLink[] };

/** "16 Nov": the Monday of a week, for a link that says which week it opens. */
export const weekStartWords = (monday: string) => `${dayNumber(monday)} ${monthShort(monday)}`;

/**
 * S-197 L1: the month counts posts of many weeks (and of earlier ones, carried over), but the list shows ONE week. So each line at the top says which weeks hold
 * what it counted: the week of each counted row's own moment (`row.at`, in the person's zone). That is the week whose list shows the row (week-load.ts puts a
 * row in the week of its moment), so the link never lands on "Nothing failed". The rows are the same ones weekTopLines counts, split the same way.
 */
export function attentionWeeks(sections: Record<WeekSection, WeekRow[]>, timeZone: string): TopLineWeeks {
  const group = (rows: readonly WeekRow[]): WeekLink[] => {
    const byWeek = new Map<string, Set<string>>();
    for (const r of rows) {
      const monday = mondayOf(dayAndTime(r.at, timeZone).ymd);
      if (!monday) continue;
      byWeek.set(monday, (byWeek.get(monday) ?? new Set<string>()).add(r.postId));
    }
    return [...byWeek].map(([monday, posts]) => ({ monday, posts: posts.size })).sort((a, b) => (a.monday < b.monday ? -1 : a.monday > b.monday ? 1 : 0));
  };
  const needing = [...sections.failed, ...sections.missed, ...sections.paused, ...sections.late];
  return {
    needs: group(needing.filter((r) => !r.notSeen)),
    looked: group(needing.filter((r) => r.notSeen)),
    unsure: group(sections.coming.filter((r) => r.needsCheck)),
  };
}

// ---- the month grid -----------------------------------------------------------------------------------------------------

/** Chips shown in a day cell; more than this become "+N more". */
export const MONTH_CHIP_LIMIT = 3;
/** Dots shown in a day cell on a phone (one per post, in time order); more than this end in "+". */
export const MONTH_DOT_LIMIT = 4;

export type MonthCell = {
  ymd: string;
  num: number;
  monthWord: string | null;
  inMonth: boolean;
  isToday: boolean;
  /** The lines that were READ for this day (the first few). Not the number of lines the day has: that is `count`. */
  chips: CalChip[];
  shown: CalChip[];
  /** How many lines the day has (from the database when the page gives the counts; else the lines that were read). A line is one platform of a post. */
  count: number;
  /** How many posts those lines are (a post on two platforms is two lines). null = not known (counts were given without a post count): the screen then says only "lines". */
  posts: number | null;
  /** How many lines are not drawn in the cell: the "+N more". True above any cap, because it is `count` minus what is drawn. */
  more: number;
  marker: LoginMarker | null;
};

export type MonthGrid = {
  weeks: MonthCell[][];
  /** The "From other days" lane: the lines that were read (the newest few). */
  outside: CalChip[];
  /** How many lines belong to no day on screen. More than `outside.length` = the lane shows only the newest ones. */
  outsideCount: number;
  /** Every line of the month window, drawn or not. */
  total: number;
};

export function buildMonthGrid(input: {
  rows: readonly WeekRowInput[];
  range: MonthRange;
  opts: WeekOptions;
  marker?: LoginMarker | null;
  /** Lines per day and lines outside the days, from the database (src/lib/month-load.ts). Without them the rows given are taken to be all there is. */
  counts?: Readonly<Record<string, number>>;
  /** The same days, counted as POSTS (distinct posts; a post on two platforms is two lines). Optional: without it a day's post count is unknown unless every line was read. */
  postCounts?: Readonly<Record<string, number>>;
  outsideCount?: number;
}): MonthGrid {
  const { range, opts } = input;
  const chips = input.rows.map((r) => toChip(r, opts));
  const { byDay, outside } = groupByDay(chips, range.days);
  const cell = (ymd: string): MonthCell => {
    const list = byDay.get(ymd) ?? [];
    const count = input.counts ? Math.max(input.counts[ymd] ?? 0, list.length) : list.length;
    const read = new Set(list.map((c) => c.postId)).size;
    // exact when every line of the day was read; else the database's number; else unknown (never guessed)
    const posts = count === list.length ? read : input.postCounts ? Math.max(input.postCounts[ymd] ?? 0, read) : null;
    const shown = list.slice(0, MONTH_CHIP_LIMIT);
    return {
      ymd,
      num: dayNumber(ymd),
      monthWord: dayNumber(ymd) === 1 || ymd === range.days[0] ? monthShort(ymd) : null,
      inMonth: monthKey(ymd) === range.month,
      isToday: ymd === range.today,
      chips: list,
      shown,
      count,
      posts,
      more: Math.max(0, count - shown.length),
      marker: input.marker && input.marker.day === ymd ? input.marker : null,
    };
  };
  const weeks = range.weeks.map((w) => w.map(cell));
  const outsideCount = Math.max(input.outsideCount ?? 0, outside.length);
  return { weeks, outside, outsideCount, total: weeks.flat().reduce((n, c) => n + c.count, 0) + outsideCount };
}


/** `?day=` for the month view: a real date that is on screen, else null. */
export function selectedDayOf(param: unknown, range: MonthRange): string | null {
  const d = validYmd(Array.isArray(param) ? undefined : param);
  return d && range.days.includes(d) ? d : null;
}

// ---- the words ----------------------------------------------------------------------------------------------------------

export function emptyWords(view: "week" | "month", tense: "past" | "current" | "future"): string {
  if (tense === "past") return `Nothing was scheduled or sent in that ${view}.`;
  if (tense === "future") return `Nothing is scheduled for that ${view} yet.`;
  return `Nothing is planned this ${view}. Write a post and press Schedule: it shows up here at its time.`;
}

export const DAY_EMPTY_WORDS = "Nothing on this day.";
/**
 * S-197 L2: the three first steps for a person with no posts, as the GRIDS say them. The list's third step ("It waits here under Coming up") points at a section
 * only the list has; on the week and the month a post shows on its day with the state word of its chip.
 */
export const GRID_FIRST_STEPS: readonly string[] = [
  FIRST_STEPS[0],
  FIRST_STEPS[1],
  "Pick a time and press Schedule. It shows here on its day as Scheduled, then Live with a link to the real post.",
];
/** A day with no chip in a week that was cut (see cutLine): nothing is claimed about what was not read. */
export const DAY_CUT_WORDS = "No posts shown here. This week has more lines than fit.";
/** The same for a section of the list that came up empty because of the cut. */
export const SECTION_CUT_WORDS = "None shown here. This week has more lines than fit, so some are left out (see the note above).";

const grouped = (n: number) => n.toLocaleString("en-GB");

/** What the week's cut says, in words: which lines are kept after the ones that need you (see CUT_ORDER_SQL in week-load.ts). */
export function cutOrderWords(tense: "past" | "current" | "future"): string {
  return tense === "current" ? "the ones nearest to now" : tense === "future" ? "the earliest" : "the newest";
}

/** "Showing the first 300 of 412 lines." for a week that holds more than the screen reads. The ones that need you are read first (src/lib/week-load.ts). */
export function cutLine(shown: number, matched: number, tense: "past" | "current" | "future" = "past"): string {
  return `Showing the first ${grouped(shown)} of ${grouped(matched)} lines. The ones that need you come first, then ${cutOrderWords(tense)}; the rest are left out here.`;
}

/** The month's top lines are counted from at most this many rows that can need the person; when there are more, this says so. */
export function attentionCutLine(shown: number, matched: number): string {
  return `Showing the first ${grouped(shown)} of ${grouped(matched)} lines that need you. The lines above count only those.`;
}

/**
 * What a day holds, in words: "5 posts" when every post has one line, "4 posts, 7 lines" when some posts are on several platforms (a line is one platform of
 * a post), "7 lines" when the number of posts is not known. S-200 N2: the number of lines is never called posts.
 */
export function countWords(lines: number, posts: number | null): string {
  const n = (k: number, one: string, many: string) => `${grouped(k)} ${k === 1 ? one : many}`;
  if (lines <= 0) return "No posts";
  if (posts === null) return n(lines, "line", "lines");
  return posts === lines ? n(posts, "post", "posts") : `${n(posts, "post", "posts")}, ${n(lines, "line", "lines")}`;
}

/** The count in the opened day's header: "5 posts", "4 posts, 7 lines", or "155 posts, 310 lines. Showing the first 300." when the day has more lines than were read. */
export function dayCountWords(matched: number, shown: number, posts: number | null): string {
  const base = countWords(matched, posts);
  return shown < matched ? `${base}. Showing the first ${grouped(shown)}.` : base;
}

/**
 * The title of the lane when it holds only the newest few of its lines (`matched` is the lane's own true count, from the database). When not one line
 * of it was read, the title says how many are not shown (S-219 N5, R1-H5e).
 */
export function laneCountWords(shown: number, matched: number): string {
  if (shown === 0 && matched > 0) return `${grouped(matched)} not shown`;
  if (shown < matched) return `showing the newest ${grouped(shown)} of ${grouped(matched)}`;
  return String(matched);
}

/** The sentence of a lane in which no line was read (the week left them all out because more than 300 lines need you). */
export function laneNoneShownWords(matched: number): string {
  return matched === 1 ? "1 line from another day is not shown." : `${grouped(matched)} lines from other days are not shown.`;
}

/** "3 more posts are scheduled after this month." null for 0. (For the week the list's own sentence, laterLine, is used.) */
export function laterAfterMonth(n: number): string | null {
  if (n <= 0) return null;
  return `${n === 1 ? "1 more post is" : `${n} more posts are`} scheduled after this month.`;
}

/** Does a chip need the "this screen does not refresh" line? (a post that is being sent or that nobody is sure of) */
export function hasMovingChip(chips: readonly Pick<CalChip, "state">[]): boolean {
  return chips.some((c) => c.state === "publishing" || c.state === "unknown" || c.state === "retrying");
}
