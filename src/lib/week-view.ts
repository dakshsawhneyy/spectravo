// What the week screen (/week) says, in plain words (M6, S-146; work/builder/m6-design.md). Pure: no database, no clock of its own.
//
// One ROW = one platform of one post (not one post): the question this screen answers is "where did it go?".
// Four sections, always the same four, in the order a person asks the questions:
//   Coming up (waiting for its time) · Live (went out) · Failed (we tried, it did not work) · Missed (its time came and Spectravo was not running).
// A fifth, Paused (a platform login stopped working, so the post is on hold), appears only when something is in it.
// The state words (Scheduled, Live, Failed, Missed ...) come from describeVariant (src/lib/status.ts), the one place that names a state, so a
// state is called the same on this screen, on the Posts list and on the post page.
import { isHumanOnly } from "@/lib/human-only";
import { openToCheckLine, platformName } from "@/lib/platform-name";
import { formatInZone, resolveLocalTime } from "@/lib/schedule-time";
import { describeVariant, type ShownState } from "@/lib/status";
import { earlierLookWords } from "@/lib/check-by-hand-words";
import { PLATFORM_IDS, isPlatformId, type PlatformId } from "@/platforms/rules";

const DAY_MS = 24 * 60 * 60_000;

// ---- which week -------------------------------------------------------------------------------------------------------

export type WeekRange = {
  /** The Monday this week starts on, "YYYY-MM-DD" (a calendar date in the user's time zone). */
  monday: string;
  prev: string;
  next: string;
  /** The first instant of Monday and the first instant of the next Monday, in the user's time zone. */
  start: Date;
  end: Date;
  isCurrent: boolean;
  tense: "past" | "current" | "future";
  /** "14 - 20 Dec 2026" */
  label: string;
  timeZone: string;
};

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

function ymdToUtcMs(ymd: string): number | null {
  const m = YMD.exec(ymd);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 2000 || y > 2100) return null;
  const ms = Date.UTC(y, mo - 1, d);
  const back = new Date(ms);
  return back.getUTCFullYear() === y && back.getUTCMonth() === mo - 1 && back.getUTCDate() === d ? ms : null;
}

const utcMsToYmd = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The Monday on or before a calendar date. Calendar arithmetic only (no time zone is involved, so no DST surprise). */
export function mondayOf(ymd: string): string | null {
  const ms = ymdToUtcMs(ymd);
  if (ms === null) return null;
  const dow = new Date(ms).getUTCDay(); // 0 = Sunday
  return utcMsToYmd(ms - ((dow + 6) % 7) * DAY_MS);
}

export function addDays(ymd: string, days: number): string {
  const ms = ymdToUtcMs(ymd);
  if (ms === null) throw new Error("addDays: not a date");
  return utcMsToYmd(ms + days * DAY_MS);
}

const dayFmt = (opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...opts });

function weekLabel(monday: string): string {
  const a = new Date(ymdToUtcMs(monday)!);
  const b = new Date(ymdToUtcMs(addDays(monday, 6))!);
  const sameMonth = a.getUTCMonth() === b.getUTCMonth() && a.getUTCFullYear() === b.getUTCFullYear();
  if (sameMonth) return `${a.getUTCDate()} - ${dayFmt({ day: "numeric", month: "short", year: "numeric" }).format(b)}`;
  const left = dayFmt(a.getUTCFullYear() === b.getUTCFullYear() ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" }).format(a);
  return `${left} - ${dayFmt({ day: "numeric", month: "short", year: "numeric" }).format(b)}`;
}

/** The first instant of a calendar day in a zone. A midnight that does not exist (a clock change at 00:00) moves forward, like every other time here. */
function startOfDay(ymd: string, timeZone: string): Date {
  const r = resolveLocalTime(`${ymd}T00:00`, timeZone);
  if (!r.ok) throw new Error(r.message);
  return r.utc;
}

/**
 * The week to show: `param` is any date inside it ("2026-12-14"); a missing or wrong one means the week that contains `now`.
 * Weeks start on Monday, in the user's own time zone.
 */
export function weekRange(input: { now: Date; timeZone: string; param?: string | null }): WeekRange {
  const { now, timeZone } = input;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now); // "2026-12-17"
  const currentMonday = mondayOf(today) ?? mondayOf(now.toISOString().slice(0, 10))!;
  const asked = input.param ? mondayOf(input.param.trim()) : null;
  const monday = asked ?? currentMonday;
  const start = startOfDay(monday, timeZone);
  const end = startOfDay(addDays(monday, 7), timeZone);
  const tense = monday === currentMonday ? "current" : monday < currentMonday ? "past" : "future";
  return {
    monday,
    prev: addDays(monday, -7),
    next: addDays(monday, 7),
    start,
    end,
    isCurrent: tense === "current",
    tense,
    label: weekLabel(monday),
    timeZone,
  };
}

/** The address of a week: the current one is plain /week, any other carries its Monday. */
export function weekHref(monday: string, currentMonday: string): string {
  return monday === currentMonday ? "/week" : `/week?week=${monday}`;
}

// ---- the rows ---------------------------------------------------------------------------------------------------------

export type WeekSection = "coming" | "live" | "failed" | "missed" | "paused" | "late";
export const WEEK_SECTIONS: readonly WeekSection[] = ["coming", "live", "failed", "missed", "paused", "late"];

/** The first four are always on the screen (each teaches something when empty). "Paused" and "Late" are rare, so they only appear when a post is in them. */
export function visibleSections(sections: Record<WeekSection, unknown[]>): WeekSection[] {
  return WEEK_SECTIONS.filter((s) => (s !== "paused" && s !== "late") || sections[s].length > 0);
}

/** What the database gives for one variant. `at` is the moment this row belongs to (see week-load.ts). */
export type WeekRowInput = {
  variantId: string;
  postId: string;
  platform: PlatformId | null;
  status: string;
  body: string;
  at: Date;
  externalUrl: string | null;
  scheduledAt: Date | null;
  scheduledTimezone: string | null;
  retryAt: Date | null;
  attemptStatus: string | null;
  attemptError: string | null;
  /** S-174 F1: the error code of the newest attempt. `confirmed_absent_by_user` = a person looked and did not see the post (it can still show up later). Missing = not known. */
  attemptCode?: string | null;
  attemptCount: number;
  /** S-174 L1: `post_variants.attempts_at_schedule` (attempts that do not count against the retry budget of the current schedule). Missing = 0. */
  attemptsAtSchedule?: number;
  /** S-165 F1: this Missed post was paused for its login first (see missed-cause.ts). Absent/false = the old cause (the worker). */
  missedLoginEnded?: boolean;
  /** M5a A5: the post was marked live by the person ("It is live"): its saved id starts with `manual:`. The row says "confirmed by you". */
  confirmedByYou?: boolean;
  /** S-178 N2: ANY attempt of this tab was settled by a person with "It is not there" (not only the newest). Missing = no. */
  anyLookNotSeen?: boolean;
};

export type WeekRow = {
  key: string;
  postId: string;
  platform: PlatformId | null;
  platformName: string;
  state: ShownState;
  /** The chip: "Scheduled", "Live", "Failed" ... */
  label: string;
  /** "Goes out Mon, 14 Dec 2026, 09:00" */
  when: string;
  /** The time zone `when` (and every time in `detail`) is written in, shown next to it so a time is never read in the wrong clock. null when `when` has no clock time ("Sending now"). */
  zone: string | null;
  /** The first words of the post. */
  text: string;
  /** A second line for the states that need one (why it failed, what "missed" means). */
  detail: string | null;
  /** Our own page for this post (where the actions are). */
  openHref: string;
  /** The platform's own page for a live post. https only; null when unknown. */
  platformLink: { href: string; text: string } | null;
  /** Only for a paused row (its login stopped): where to reconnect, the same address Settings uses. Null for every other state. */
  reconnectLink: { href: string; text: string } | null;
  /** A scheduled post past the grace window: it will not be posted, so it is listed under "Late", not "Coming up" (S-156 finding 1). */
  late: boolean;
  /** M5a A5: only a person can settle this post (its platform did not confirm it and nobody can look it up): the top of the page asks for it, and the post page has the screen. */
  needsCheck: boolean;
  /** S-174 F1: a Failed row that a person settled with "It is not there": they looked and did not see the post, which can still show up later. It is NOT proven that nothing was posted. */
  notSeen: boolean;
  at: Date;
};

export function excerpt(body: string, max = 140): string {
  const flat = body.replace(/\s+/g, " ").trim();
  if (!flat) return "Untitled draft";
  return flat.length > max ? `${flat.slice(0, max - 1).trim()}\u2026` : flat;
}

/** Only a real https address is ever turned into a link (the platform's reply is data, not markup). */
export function safeHttpsLink(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

export function sectionOf(status: string): WeekSection | null {
  if (status === "published") return "live";
  if (status === "failed") return "failed";
  if (status === "missed") return "missed";
  if (status === "paused") return "paused";
  if (status === "scheduled" || status === "publishing") return "coming";
  return null; // drafts, cancelled: not on this screen
}

export type WeekOptions = { timeZone: string; now: Date; graceMinutes: number; maxAttempts: number };

export function toWeekRow(input: WeekRowInput, opts: WeekOptions): WeekRow {
  const name = input.platform ? platformName(input.platform) : "A platform";
  const shownPlatform = input.platform ?? "bluesky"; // the same default describeVariant uses
  const shown = describeVariant({
    status: input.status,
    externalUrl: input.externalUrl,
    attempt: input.attemptStatus ? { status: input.attemptStatus, errorMessage: input.attemptError, errorCode: input.attemptCode } : null,
    scheduledAt: input.scheduledAt,
    // Every time on this screen is written in the zone named at the top (and beside each time), not in the zone the post was
    // scheduled in: otherwise one retry showed two different clock times for the same instant (S-150 W1).
    scheduledTimezone: opts.timeZone,
    retryAt: input.retryAt,
    attemptCount: input.attemptCount,
    attemptsAtSchedule: input.attemptsAtSchedule,
    maxAttempts: opts.maxAttempts,
    graceMinutes: opts.graceMinutes,
    now: opts.now,
    platform: input.platform ?? undefined,
    missedLoginEnded: input.missedLoginEnded === true,
    confirmedByUser: input.confirmedByYou === true,
    anyLookNotSeen: input.anyLookNotSeen === true,
  });
  const at = formatInZone(input.at, opts.timeZone);
  let when: string;
  let detail: string | null = null;
  switch (shown.state) {
    case "scheduled":
      when = `Goes out ${at}`;
      break;
    case "queued":
      // Past its time the future tense is wrong: it will go out only inside the grace window, otherwise it becomes Missed (S-150 W4).
      when = `${input.at.getTime() <= opts.now.getTime() ? "Was due" : "Goes out"} ${at}`;
      detail = shown.detail;
      break;
    case "retrying":
      when = `Next try ${at}`;
      detail = shown.detail;
      break;
    case "publishing":
      when = "Sending now";
      detail = shown.detail;
      break;
    case "unknown":
      if (isHumanOnly(shownPlatform)) {
        // S-159 F1: a platform nobody can look up. Nothing is "sending now" and nobody is "checking": show the stored sentence (open the platform, look at Posts).
        when = `Not confirmed by ${name}`;
        detail = `${shown.detail} ${openToCheckLine}`; // M5a A5: the post page has the screen where a person tells Spectravo what they found
        break;
      }
      // The shared sentence says "This page updates by itself", which is true on the post page but NOT here: /week has no refresh.
      // Someone waiting on this line would wait forever and might post it again (S-150 W2).
      when = "Sending now";
      detail =
        `We're not sure yet whether this went out. ${name} didn't give us a clear answer, so Spectravo is checking. ` +
        "This screen does not refresh by itself: reload it or open the post to see the answer. Please don't post it again until it says Live or Failed.";
      break;
    case "live":
      when = `Went out ${at}`;
      break;
    case "failed":
      when = `Was due ${at}`;
      detail = shown.detail;
      break;
    case "missed":
      when = `Was due ${at}`;
      {
        // S-178 N1: "Nothing was posted." only when it is proven. After a person's look (and nothing newer tried) the row says what is known instead.
        const sure = shown.lookedNotSeen ? earlierLookWords(name) : "Nothing was posted.";
        detail = input.missedLoginEnded
          ? `Your ${name} login had ended and was not reconnected within ${opts.graceMinutes} minutes of that time, so it was not posted late. ${sure}`
          : `Spectravo could not send it within ${opts.graceMinutes} minutes of that time (it was probably not running), so it was not posted late. ${sure}`;
      }
      break;
    case "paused":
      when = `${input.at.getTime() <= opts.now.getTime() ? "Was due" : "Due"} ${at}`;
      detail = shown.detail;
      break;
    default:
      when = at;
  }
  const href = safeHttpsLink(shown.state === "live" ? input.externalUrl : null);
  return {
    key: input.variantId,
    postId: input.postId,
    platform: input.platform && isPlatformId(input.platform) ? input.platform : null,
    platformName: name,
    state: shown.state,
    label: shown.label,
    when,
    zone: shown.state === "publishing" || shown.state === "unknown" ? null : opts.timeZone,
    text: excerpt(input.body),
    detail,
    openHref: `/posts/${input.postId}`,
    platformLink: href ? { href, text: `See it on ${name}` } : null,
    late: shown.late === true,
    needsCheck: shown.humanCheck === true,
    notSeen: shown.lookedNotSeen === true,
    reconnectLink: shown.state === "paused" && input.platform && isPlatformId(input.platform) ? reconnectLinkFor(input.platform, name) : null,
    at: input.at,
  };
}

/** Same addresses as the Settings account rows (src/lib/settings-view.ts): Bluesky is connected on the Posts page, the others on /connect/<platform>. */
export function reconnectLinkFor(platform: PlatformId, name: string): { href: string; text: string } {
  return platform === "bluesky" ? { href: "/#connect", text: "Reconnect on the Posts page" } : { href: `/connect/${platform}`, text: `Reconnect ${name}` };
}

/** Sort and group. Coming up: soonest first. The other three: newest first. */
export function buildWeek(rows: WeekRowInput[], opts: WeekOptions): Record<WeekSection, WeekRow[]> {
  const out: Record<WeekSection, WeekRow[]> = { coming: [], live: [], failed: [], missed: [], paused: [], late: [] };
  for (const r of rows) {
    const section = sectionOf(r.status);
    if (!section) continue;
    const row = toWeekRow(r, opts);
    // A scheduled post past the grace window will never go out: it needs the person, so it is not "coming up".
    out[section === "coming" && row.late ? "late" : section].push(row);
  }
  const byPlatform = (r: WeekRow) => (r.platform ? PLATFORM_IDS.indexOf(r.platform) : 99);
  const tie = (a: WeekRow, b: WeekRow) => byPlatform(a) - byPlatform(b) || a.key.localeCompare(b.key);
  out.coming.sort((a, b) => a.at.getTime() - b.at.getTime() || tie(a, b));
  for (const s of ["live", "failed", "missed", "paused", "late"] as const) out[s].sort((a, b) => b.at.getTime() - a.at.getTime() || tie(a, b));
  return out;
}

// ---- the words --------------------------------------------------------------------------------------------------------

export type SectionWords = { title: string; what: string; empty: string };

/** Each section says what it is, and (when empty) what would put something in it. Plain words, no jargon. */
export function sectionWords(section: WeekSection, tense: WeekRange["tense"], graceMinutes: number, opts: { notSeen?: boolean } = {}): SectionWords {
  switch (section) {
    case "coming":
      return {
        title: "Coming up",
        what: "Posts waiting for their time. Spectravo sends each one when its time comes.",
        empty:
          tense === "past"
            ? "Nothing was waiting to go out in this week."
            : "Nothing is scheduled for this week. Write a post and press Schedule: it waits here until its time, then moves to Live.",
      };
    case "live":
      return {
        title: "Live",
        what: "Posts that went out. Each one links to the real post on the platform when the platform gave us its address; if there is no link, open the post.",
        empty:
          tense === "future"
            ? "This week has not happened yet."
            : tense === "past"
              ? "Nothing went out in this week."
              : "Nothing has gone out yet this week. When a scheduled post goes out, it moves here with a link to it.",
      };
    case "failed":
      return {
        title: "Failed",
        what: opts.notSeen
          ? // S-174 F1: at least one row here is a post that a person looked for and did not see. For that row "Nothing was posted" is not proven.
            "Spectravo tried and it did not work, or you looked for the post and did not see it. A post you looked for can still show up later. Open the post to see what is known and to try again."
          : "Spectravo tried and it did not work. Nothing was posted. Open the post to see why and to try again.",
        empty: "Nothing failed. If a post cannot be sent, it shows up here with the reason.",
      };
    case "missed":
      return {
        title: "Missed",
        what: opts.notSeen
          ? // S-178 N1: at least one row here is a post that a person looked for earlier and did not see. For that row "Nothing went out" is not proven.
            "The time of the post came while Spectravo was not running, so it was NOT posted late. A post you looked for earlier can still show up on its platform."
          : `The time of the post came while Spectravo was not running, so it was NOT posted late. Nothing went out.`,
        empty: `Nothing was missed. Spectravo has to be running when a post is due; if it is not running for more than ${graceMinutes} minutes, the post is marked missed instead of being sent late.`,
      };
    case "late":
      return {
        title: "Late",
        what: `More than ${graceMinutes} minutes past their time. Spectravo will not post these: each will show as Missed. Is Spectravo running?`,
        empty: "Nothing is late. A post that is well past its time would be listed here.",
      };
    case "paused":
      return {
        title: "Paused",
        what: opts.notSeen
          ? // S-178 N1: same, for a paused post that a person looked for earlier.
            "Posts on hold because the login for a platform stopped working. Nothing was lost. Reconnect the platform to resume them. A post you looked for earlier can still show up on its platform."
          : "Posts on hold because the login for a platform stopped working. Nothing was posted and nothing was lost. Reconnect the platform to resume them.",
        empty: "Nothing is paused. If a login stops working, the posts waiting for it are held here instead of being lost.",
      };
  }
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** How many POSTS (not platform lines) are in some rows: one post that failed on two platforms is one post (S-150 W3). */
export function countPosts(rows: readonly { postId: string }[]): number {
  return new Set(rows.map((r) => r.postId)).size;
}

/** The line at the top when something needs the person: "1 post failed and 2 posts were missed". null when nothing does. */
export function needsYouLine(failed: number, missed: number, paused = 0, late = 0): string | null {
  const total = failed + missed + paused + late;
  if (total === 0) return null;
  const parts: string[] = [];
  if (failed > 0) parts.push(`${plural(failed, "post", "posts")} failed`);
  if (missed > 0) parts.push(`${plural(missed, "post", "posts")} ${missed === 1 ? "was" : "were"} missed`);
  if (paused > 0) parts.push(`${plural(paused, "post", "posts")} ${paused === 1 ? "is" : "are"} paused`);
  if (late > 0) parts.push(`${plural(late, "post", "posts")} ${late === 1 ? "is" : "are"} late and will not be posted`);
  const said = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0];
  return `${said}. Nothing was posted for ${total === 1 ? "it" : "them"}.`;
}

/**
 * S-174 F1: the line at the top for Failed rows that a PERSON settled with "It is not there". They looked once and did not see the post; it can still
 * show up later and Spectravo cannot check, so these are NOT counted in needsYouLine (that one ends "Nothing was posted for it", which is not proven here).
 * null for 0.
 */
export function lookedLine(n: number): string | null {
  if (n <= 0) return null;
  return n === 1
    ? "1 post: you looked and did not see it. It can still show up later, and Spectravo cannot check for you. Wait 10 minutes and look again before you send it again."
    : `${n} posts: you looked and did not see them. They can still show up later, and Spectravo cannot check for you. Wait 10 minutes and look again before you send them again.`;
}

/** The lines at the top of /week, from the grouped rows (pure, so a test reads exactly what the page prints). */
export function weekTopLines(sections: Record<WeekSection, WeekRow[]>): { needs: string | null; unsure: string | null; looked: string | null } {
  // S-178 N1: a row that a person looked for (and nothing newer was tried) is not "proven not posted" in ANY of these sections, only in the Failed one it was counted before.
  const proven = (rows: WeekRow[]) => rows.filter((r) => !r.notSeen);
  const looked = [...sections.failed, ...sections.missed, ...sections.paused, ...sections.late].filter((r) => r.notSeen);
  return {
    needs: needsYouLine(countPosts(proven(sections.failed)), countPosts(proven(sections.missed)), countPosts(proven(sections.paused)), countPosts(proven(sections.late))),
    unsure: unsureLine(countPosts(sections.coming.filter((r) => r.needsCheck))),
    looked: lookedLine(countPosts(looked)),
  };
}

/**
 * M5a A5: the line at the top for posts that nobody could confirm. Not part of needsYouLine on purpose: that one ends "Nothing was posted for it", which is NOT
 * true here (the post may be live). null for 0.
 */
export function unsureLine(n: number): string | null {
  if (n <= 0) return null;
  return n === 1
    ? "1 post was not confirmed by its platform. It may or may not be live. Open it and tell Spectravo what you found."
    : `${n} posts were not confirmed by their platform. They may or may not be live. Open each one and tell Spectravo what you found.`;
}

/** "3 more posts are scheduled after this week." null for 0. */
export function laterLine(n: number): string | null {
  if (n <= 0) return null;
  return `${n === 1 ? "1 more post is" : `${n} more posts are`} scheduled after this week.`;
}

/** The three steps shown when the person has never written a post. */
export const FIRST_STEPS: readonly string[] = [
  "Write a post once. Spectravo shows how it looks on each platform.",
  "Connect Bluesky (X and LinkedIn are coming) so Spectravo can send it.",
  "Pick a time and press Schedule. It waits here under Coming up, then moves to Live with a link to the real post.",
];
