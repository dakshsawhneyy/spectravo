// ALL the words of the Analytics page (S-299 R6, design 6): one pure file, pinned by tests (lines.test.ts). No platform text ever reaches it (R11): only our own
// sentences, the platform's NAME, numbers and times. Times are written in the person's own zone (R12); a sentence that names a UTC limit gives the local time.
import type { CardState, StateWord } from "./card-state";
import type { AsOf, Coverage, FollowersTile, FollowerGain, InteractionsTile, PostsTile, RangeDays, ViewsTile } from "./totals";

export const PLATFORM_NAME: Record<string, string> = { bluesky: "Bluesky", x: "X", linkedin: "LinkedIn" };
export const nameOf = (platform: string) => PLATFORM_NAME[platform] ?? platform;

// ---- times (R12) --------------------------------------------------------------------------------------------------------------------

/** "25 Dec, 05:30" in `timeZone`. */
export function whenText(d: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("day")} ${get("month")}, ${get("hour")}:${get("minute")}`;
}

/** "6 Dec" from a `YYYY-MM-DD` day (a snapshot day is a UTC date; it is named as the date it is). */
export function dayText(ymd: string): string {
  const [, m, d] = ymd.split("-").map(Number);
  return `${d} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1]}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "24 Dec": the DAY of a moment in the person's zone (never a time, never "Sept"), for the dates under a post number [S-305 M1]. */
export function dayInZone(d: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "numeric" }).formatToParts(d);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? "0");
  return `${get("day")} ${MONTHS[get("month") - 1]}`;
}

/** "just now", "12 minutes ago", "2 h ago", "3 days ago". */
export function agoText(d: Date, now: Date): string {
  const min = Math.floor((now.getTime() - d.getTime()) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} minute${min === 1 ? "" : "s"} ago`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.floor(h / 24)} days ago`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
const num = (n: number) => n.toLocaleString("en-GB");
export const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "\u2212" : ""}${num(Math.abs(n))}`;

// ---- the state line of a card (6.2) -----------------------------------------------------------------------------------------------------

export type StateCtx = {
  name: string;
  timeZone: string;
  now: Date;
  /** 00:00 UTC on the 1st of next month: when a reached monthly cap lets reading start again */
  monthResetAt: Date;
  /** [S-309 L1] what the worker will really do next for each kind's stop, read from the state row (unreadableNextOf); the `unreadable` line says the same as the note under it */
  unreadable?: { posts: UnreadableNext; followers: UnreadableNext };
};

const tryAt = (cs: CardState, c: StateCtx) => (cs.nextTry ? `Spectravo will try again at ${whenText(cs.nextTry, c.timeZone)}.` : "Spectravo looks again at its next round (every 15 minutes).");

/**
 * [S-309 L1] What the `unreadable` STATE line may promise for each kind's stop. Same facts as the note under an unreadable post (UNREADABLE_NEXT), never a `tomorrow`
 * the worker does not keep: the posts kind's one retry waits for a post to be due, and after it the worker looks at one new post a day; the follower kind's retry
 * is the next round after its time, and after it nothing is asked until Spectravo is updated (read-plan.ts gateFollowers). No row to read: no day is named at all.
 */
const POSTS_DUE = "when one of these posts is next due to be read (1, 7 and 28 days after it went out)";
const POSTS_AFTER = "then looks at one new post a day until it can read one, or until Spectravo is updated";
const POSTS_RULE = "it reads each post 1, 7 and 28 days after it went out, and asks once more a day after a read it could not understand";
function postsClause(next: UnreadableNext | undefined, tz: string): string {
  switch (next?.kind) {
    case "retry":
      return `it will try once more ${POSTS_DUE}, not before ${dayInZone(next.at, tz)}, ${POSTS_AFTER}`;
    case "retry_due":
      return `it will try once more ${POSTS_DUE}, ${POSTS_AFTER}`;
    case "probe":
      return "it has used its one more try, and now looks at one new post a day until it can read one, or until Spectravo is updated";
    default:
      return POSTS_RULE;
  }
}
function followersClause(next: UnreadableNext | undefined, tz: string): string {
  switch (next?.kind) {
    case "retry":
      return `it will try once more on ${dayInZone(next.at, tz)}, then waits until Spectravo is updated`;
    case "retry_due":
      return "it will try once more at its next round, then waits until Spectravo is updated";
    case "probe":
      return "it has used its one more try, and waits until Spectravo is updated";
    default:
      return "it waits until Spectravo is updated";
  }
}

/** the kinds the `unreadable` line is about, in words */
function unreadableLine(cs: CardState, c: StateCtx): string {
  const name = c.name;
  const both = cs.kinds.length > 1;
  const followersOnly = cs.kinds[0] === "followers" && !both;
  const what = both ? "your post numbers and your follower count" : followersOnly ? "your follower count" : "your post numbers";
  const other = both ? "" : followersOnly ? " Your post numbers are still read." : " Your follower count is still read every day.";
  const tail = both
    ? `${postsClause(c.unreadable?.posts, c.timeZone)}; for your follower count, ${followersClause(c.unreadable?.followers, c.timeZone)}`
    : followersOnly
      ? followersClause(c.unreadable?.followers, c.timeZone)
      : postsClause(c.unreadable?.posts, c.timeZone);
  return `${name} answered with something Spectravo did not understand when it read ${what}, so it kept the old numbers and guessed nothing. It does not keep asking: ${tail}.${other} If this lasts more than a day, please report it.`;
}

/** What is said for each state. The pill is the small amber label; the line is the sentence. `ok` has no line. */
export function stateLine(cs: CardState, c: StateCtx): { pill: string | null; line: string | null } {
  const n = c.name;
  switch (cs.word) {
    case "ok":
      return { pill: null, line: null };
    case "not_read":
      return { pill: null, line: `${n} numbers are not read in this version of Spectravo yet. Your ${n} posts still go out as scheduled, and nothing is made up here.` };
    case "no_first_read":
      return { pill: null, line: `No numbers yet. Spectravo reads your ${n} numbers in the background; the first read usually happens within 15 minutes of connecting.` };
    case "late":
      return { pill: "Older than usual", line: `The numbers below are from ${whenText(cs.lastOkAt!, c.timeZone)}. ${tryAt(cs, c)}` };
    case "unreachable":
      return { pill: "Trying again", line: `${n} did not answer. ${tryAt(cs, c)}` };
    case "server_error":
      return { pill: "Trying again", line: `${n} had a problem on its side. ${tryAt(cs, c)}` };
    case "rate_limited":
      return { pill: "Trying again", line: `${n} asked Spectravo to slow down. ${cs.nextTry ? `Next try at ${whenText(cs.nextTry, c.timeZone)}.` : "It will try again at its next round (every 15 minutes)."}` };
    case "no_token":
      return { pill: "Trying again", line: `Spectravo could not get a fresh ${n} login just now and will try again at ${cs.nextTry ? whenText(cs.nextTry, c.timeZone) : "its next round"}.` };
    case "unreadable":
      return { pill: "Needs a look", line: unreadableLine(cs, c) };
    case "rejected": {
      const code = cs.httpStatus === null ? "" : ` (code ${cs.httpStatus})`;
      if (n === "X" && cs.httpStatus === 403) return { pill: "Needs a look", line: `X refused the request${code}. Spectravo kept the old numbers. Check the app's permissions in the X developer console.` };
      return { pill: "Needs a look", line: `${n} refused the request${code}. Spectravo kept the old numbers. This looks like a problem on Spectravo's side. If it lasts more than a day, please report it.` };
    }
    case "login_ended":
      return { pill: "Login ended", line: `Your ${n} login ended${cs.endedAt ? ` on ${whenText(cs.endedAt, c.timeZone).split(",")[0]}` : ""}. Spectravo cannot read your numbers until you reconnect ${n} (Settings). Your old numbers stay here.` };
    case "login_rejected":
      return { pill: "Login not accepted", line: `${n} did not accept the saved ${n} login for reading your numbers, even after Spectravo asked for a fresh one. It has stopped asking. Reconnect ${n} in Settings. Your old numbers stay here.` };
    case "credits_empty":
      return { pill: "Credits used up", line: `${n} says your API credits are used up, so it will not show Spectravo your numbers. Add credits in the ${n} developer console. Posting is blocked until you do.` };
    case "account_not_found":
      return { pill: "Needs a look", line: `${n} could not find this account. Spectravo kept the old numbers and will look again on ${cs.nextTry ? whenText(cs.nextTry, c.timeZone) : "the next UTC day"} your time.` };
    case "account_deactivated":
      return { pill: "Needs a look", line: `${n} says this account is deactivated. Spectravo kept the old numbers and will look again on ${cs.nextTry ? whenText(cs.nextTry, c.timeZone) : "the next UTC day"} your time.` };
    case "account_suspended":
      return { pill: "Needs a look", line: `${n} has suspended this account. Spectravo kept the old numbers and will look again on ${cs.nextTry ? whenText(cs.nextTry, c.timeZone) : "the next UTC day"} your time.` };
    case "cap_month":
      return { pill: "Limit reached", line: `Spectravo has used its own limit for reading ${n} numbers this month (Spectravo's own estimate, not what ${n} charged). Reading starts again on ${whenText(c.monthResetAt, c.timeZone)} your time.` };
  }
}

/**
 * [S-305 L1, S-309 L1] What happens next to posts that could not be read, in words that are TRUE of the worker now. A pure function of the posts kind's state row
 * and `now` (card-state.ts unreadableNextOf):
 * - `retry`: the stop's one retry is still to come and its time (`at`) has not come: the day is named, in the person's zone;
 * - `retry_due`: its time has passed, but the retry only runs when a post is due (read-plan.ts gatePosts: `nothing_due` comes before the retry), 1, 7 and 28 days after a post went out;
 * - `probe`: the retry is spent: the worker looks at one new post a day;
 * - `rule`: no stop armed: the per-post rule (design 4.2: a slot is asked again a day later, and is read again at the post's next slot).
 */
export type UnreadableNext = { kind: "retry"; at: Date } | { kind: "retry_due" } | { kind: "probe" } | { kind: "rule" };
export function unreadableNextText(next: UnreadableNext, timeZone: string): string {
  switch (next.kind) {
    case "retry":
      return `It will try once more when one of these posts is next due to be read (1, 7 and 28 days after it went out), not before ${dayInZone(next.at, timeZone)}.`;
    case "retry_due":
      return "It will try once more when one of these posts is next due to be read (1, 7 and 28 days after it went out).";
    case "probe":
      return "It has used its one more try, and now looks at one new post a day until it can read one.";
    case "rule":
      return "It reads each post 1, 7 and 28 days after it went out, and asks once more a day after a read it could not understand.";
  }
}

/** Notes under the state line, each only when true, in this order, at most three (6.3): the rest are under \"details\". */
export function notesFor(platform: string, cov: Coverage, unreadableNext: UnreadableNext = { kind: "rule" }, timeZone = "UTC"): string[] {
  const n = nameOf(platform);
  const out: string[] = [];
  if (cov.unreadable > 0) out.push(`Spectravo could not read the numbers of ${num(cov.unreadable)} of your ${plural(cov.total, "post")}, so it left ${cov.unreadable === 1 ? "that post" : "them"} out and did not guess. ${unreadableNextText(unreadableNext, timeZone)}`);
  if (cov.notReturned > 0) {
    out.push(
      `${n} did not show ${num(cov.notReturned)} of your ${plural(cov.total, "post")}. They were deleted, or ${n} has not shown them yet. They are left out, not counted as 0.`,
    );
  }
  if (cov.noLink > 0) out.push(`Spectravo has no link to read ${num(cov.noLink)} of your ${plural(cov.total, "post")}, so ${cov.noLink === 1 ? "it is" : "they are"} left out.`);
  return out;
}

// ---- tiles --------------------------------------------------------------------------------------------------------------------------

export const TILE = { posts: "Posts published", views: "Views", interactions: "Interactions", followers: "Followers gained" } as const;

export const RANGE_LABEL = (d: RangeDays) => `${d} days`;
export const NETWORK_LABEL = { all: "All", bluesky: "Bluesky", x: "X" } as const;

export const NO_COMPARE = "Nothing earlier to compare yet.";
export const NO_FAIR_COMPARE = "Nothing to compare fairly yet.";

export function postsTileLines(t: PostsTile, days: RangeDays): { delta: string; note: string; tone: "up" | "down" | "flat" | "na" } {
  const note = "Sent from Spectravo, counted once per network.";
  if (t.delta === null) return { delta: NO_COMPARE, note, tone: "na" };
  if (t.delta === 0) return { delta: `Same as the previous ${days} days`, note, tone: "flat" };
  return { delta: `${signed(t.delta)} vs previous ${days} days`, note, tone: t.delta > 0 ? "up" : "down" };
}

/** "from 20 of 23 posts" plus every reason a post is not in (R2): none is hidden. */
export function coverageText(c: Coverage): { from: string; reasons: string[] } {
  const reasons: string[] = [];
  if (c.tooNew > 0) reasons.push(`${plural(c.tooNew, "post")} younger than 24 hours (still settling)`);
  if (c.notReadYet > 0) reasons.push(`${plural(c.notReadYet, "post")} not read yet`);
  if (c.notReturned > 0) reasons.push(`${plural(c.notReturned, "post")} the network did not return`);
  if (c.unreadable > 0) reasons.push(`${plural(c.unreadable, "post")} Spectravo could not read`);
  if (c.noLink > 0) reasons.push(`${plural(c.noLink, "post")} with no link to read`);
  if (c.notReadPlatform > 0) reasons.push(`${plural(c.notReadPlatform, "post")} on a network Spectravo does not read yet`);
  return { from: `from ${num(c.counted)} of ${plural(c.total, "post")}`, reasons };
}

export function notGivenText(networks: string[]): string {
  const names = networks.map(nameOf);
  return `Not given by ${names.length <= 1 ? (names[0] ?? "the network") : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`}`;
}

/**
 * [S-305 M1] The dates under a total of post numbers (design R5 "the screen says as of", 4.2 "kept ... labelled as of", K7): the day of the oldest and the newest
 * read among the counted posts, and a sentence for the counted posts whose last good numbers are kept because the newest answer was bad (gone, or unreadable).
 * `from` is who no longer shows them: a network's name, or "the network" when the total mixes networks. Days are in the person's zone.
 */
export function asOfLines(a: AsOf | null, from: string, timeZone: string): { asOf: string | null; kept: string[] } {
  if (a === null) return { asOf: null, kept: [] };
  const first = dayInZone(a.oldest, timeZone);
  const last = dayInZone(a.newest, timeZone);
  const asOf = first === last ? `Post numbers as of ${first}.` : `Post numbers as of ${first} to ${last}: each post as of its own last read.`;
  const kept: string[] = [];
  const g = a.keptNotReturned;
  if (g) {
    kept.push(
      `${num(g.posts)} of these ${g.posts === 1 ? "posts is" : "posts are"} no longer shown by ${from} (deleted, or not shown yet). ${g.posts === 1 ? `Its numbers are kept from its last read, on ${dayInZone(g.oldestRead, timeZone)}.` : `Their numbers are kept from their last reads, the oldest on ${dayInZone(g.oldestRead, timeZone)}.`}`,
    );
  }
  const u = a.keptUnreadable;
  if (u) {
    kept.push(
      `${num(u.posts)} of these posts could not be read the last time Spectravo looked. ${u.posts === 1 ? `Its numbers are kept from an earlier read, on ${dayInZone(u.oldestRead, timeZone)}.` : `Their numbers are kept from earlier reads, the oldest on ${dayInZone(u.oldestRead, timeZone)}.`}`,
    );
  }
  return { asOf, kept };
}

/** The dates of the Views tile: only when it holds a number (X, once its reader exists). */
export function viewsAsOfLines(t: ViewsTile, from: string, timeZone: string): { asOf: string | null; kept: string[] } {
  return t.kind === "number" ? asOfLines(t.asOf, from, timeZone) : { asOf: null, kept: [] };
}

export function viewsTileLines(t: ViewsTile): { big: string | null; ng: string | null; note: string } {
  if (t.kind === "not_given") return { big: null, ng: notGivenText(t.networks), note: "Views are given by X only, and Bluesky gives none, so there is nothing to add up here." };
  if (t.kind === "not_read_yet") return { big: null, ng: "Not read yet", note: `Spectravo does not read ${t.networks.map(nameOf).join(" or ")} numbers in this version, so there is no view number to show.` };
  const miss = t.viewsMissing > 0 ? ` ${plural(t.viewsMissing, "post")} had no view number and ${t.viewsMissing === 1 ? "is" : "are"} left out.` : "";
  return { big: num(t.value), ng: null, note: `${coverageText(t.coverage).from}. The number of times X says a post appeared on a screen; the same person can count twice.${miss}` };
}

export function interactionsTileLines(t: InteractionsTile): { big: string | null; ng: string | null; note: string; reasons: string[] } {
  const cov = coverageText(t.coverage);
  if (t.kind === "none") {
    return { big: null, ng: t.coverage.total === 0 ? "No posts yet" : "No numbers yet", note: t.coverage.total === 0 ? "No posts sent from Spectravo in this range." : "Posts are read about a day after they go out, once the numbers have settled.", reasons: cov.reasons };
  }
  return { big: num(t.value), ng: null, note: `${cov.from}. Likes, replies, reposts and quotes.`, reasons: cov.reasons };
}

const gainText = (g: FollowerGain) => `${g.label} ${signed(g.gain)} since ${dayText(g.since)}`;

export function followersTileLines(t: FollowersTile): { big: string | null; ng: string | null; delta: string; note: string; tone: "up" | "down" | "flat" | "na"; detail: string[] } {
  const waiting = (w: Array<{ label: string; snapshots: number }>) => w.map((x) => `${x.label}: ${x.snapshots === 0 ? "no follower number yet" : "counting starts tomorrow"}`);
  if (t.kind === "counting_starts") return { big: null, ng: "Counting starts tomorrow", delta: NO_COMPARE, note: "Spectravo counts followers once a day from the day it starts. Nothing before that is drawn, filled in or guessed.", tone: "na", detail: waiting(t.waiting) };
  if (t.kind === "different_periods") {
    return { big: null, ng: "Counted over different periods", delta: NO_COMPARE, note: t.accounts.map(gainText).join("; "), tone: "na", detail: waiting(t.waiting) };
  }
  const detail = [...t.included.map(gainText), ...t.leftOut.map((l) => `${l.label}: left out (no follower number on ${dayText(t.since)})`), ...waiting(t.waiting)];
  const note = `Since ${dayText(t.since)}. ${t.included.length > 1 ? `Across ${plural(t.included.length, "account")}.` : "One account."}`;
  if (t.delta === null) return { big: signed(t.value), ng: null, delta: NO_COMPARE, note, tone: "na", detail };
  if (t.delta === 0) return { big: signed(t.value), ng: null, delta: "Same as the previous period", note, tone: "flat", detail };
  return { big: signed(t.value), ng: null, delta: `${signed(t.delta)} vs previous period`, note, tone: t.delta > 0 ? "up" : "down", detail };
}

// ---- the cards ----------------------------------------------------------------------------------------------------------------------

export function followersLine(card: { now: { value: number; day: string } | null; gain: { value: number; since: string; fromWindowStart: boolean } | null; countingSince: string | null; snapshotsInRange: number }, days: RangeDays): { big: string | null; gain: string | null; ng: string | null } {
  if (!card.now) return { big: null, gain: null, ng: "Counting starts at the first read" };
  if (!card.gain) return { big: num(card.now.value), gain: null, ng: "Counting starts tomorrow" };
  return { big: num(card.now.value), gain: card.gain.fromWindowStart ? `${signed(card.gain.value)} in the last ${days} days` : `${signed(card.gain.value)} since ${dayText(card.gain.since)}`, ng: null };
}

/** The text alternative of the follower line (the line itself is a picture): what was counted, in words. */
export function followerSeriesText(card: { series: Array<{ day: string; followers: number }>; countingSince: string | null }, days: RangeDays): string {
  const s = card.series;
  if (s.length === 0) return "No follower numbers counted in this range yet.";
  const first = s[0];
  const last = s[s.length - 1];
  // [S-305 L2] a range holds days + 1 dates (the start day and today), so "N of 30 days" could read "31 of 30": say what was counted, not a fraction
  const head = `${s.length} daily ${s.length === 1 ? "count" : "counts"} in the last ${days} days`;
  const since = card.countingSince ? `, counting since ${dayText(card.countingSince)} (nothing before that is drawn)` : "";
  if (s.length === 1) return `${head}${since}: ${num(first.followers)} followers on ${dayText(first.day)}.`;
  return `${head}${since}: ${num(first.followers)} followers on ${dayText(first.day)}, ${num(last.followers)} on ${dayText(last.day)}.`;
}

// ---- the LinkedIn card: the exact text of 6.4, pinned by a test -----------------------------------------------------------------------------

export const LINKEDIN_CARD = {
  lead: "LinkedIn does not share this.",
  body: "LinkedIn would not let Spectravo read a post back when we tried (it answered 'access denied'). It only gives post and follower numbers to apps from registered companies that it has approved, and your Spectravo app is your own. So there are no LinkedIn numbers on this page, and none are made up. You can see them on LinkedIn itself. Your LinkedIn posts still go out as scheduled.",
} as const;

// ---- the page ------------------------------------------------------------------------------------------------------------------------

export const PAGE = {
  title: "See what worked.",
  lede: "Your numbers, one card per network. When a network does not give us a number, we say so instead of showing a zero.",
  empty: {
    title: "Nothing to count yet.",
    body: "Spectravo counts from the day you connect a network. Post once from the composer and your first numbers show up about a day later, once the likes have settled.",
    rows: [
      { id: "bluesky", name: "Bluesky", status: "Not connected. Spectravo reads Bluesky numbers for free." },
      { id: "x", name: "X", status: "Not connected." },
    ],
  },
  how: [
    ["Posts published", "posts Spectravo sent in the range. Posts you made outside Spectravo are not counted. A post sent to two networks counts twice."],
    ["Views", "how many times a network says a post was shown. Some networks give no view numbers; those are named, never counted as 0. Views are not unique people."],
    ["Interactions", "likes + replies + reposts + quotes. Bookmarks and link clicks are left out because not every network gives them. The networks word these a little differently, so this is a sum of each network's own numbers, not one shared definition, and it is never turned into a rate."],
    ["Followers gained", "followers now minus followers at the start of the range, from a daily count Spectravo takes itself. No count, no number."],
    ["Previous period", "the same number of days right before the range. Shown only if we were counting for all of it."],
  ] as const,
} as const;

/** The cost line (design 3.3): reads spent this month against the cap, in Spectravo's own estimate. */
export function costLine(c: { reads: number; bluesky: number; other: number; estMicroUsd: number; capMicroUsd: number; resetAt: Date; timeZone: string }): { headline: string; detail: string } {
  const usd = (m: number) => `$${(m / 1_000_000).toFixed(2)}`;
  const parts = [`${plural(c.bluesky, "Bluesky read")} (free)`];
  if (c.other > 0) parts.push(plural(c.other, "paid read"));
  return {
    headline: `${plural(c.reads, "read")} this month, about ${usd(c.estMicroUsd)} of ${usd(c.capMicroUsd)}`,
    detail: `${parts.join(", ")}. The ${usd(c.capMicroUsd)} is the limit Spectravo keeps for itself on paid reads, and the amount is its own estimate, not what a network charged. The month is the UTC month; it starts again on ${whenText(c.resetAt, c.timeZone)} your time.`,
  };
}

export const STATE_WORDS_COVERED: readonly (StateWord | "not_read")[] = [
  "login_ended", "login_rejected", "credits_empty", "unreadable", "rejected", "account_suspended", "account_deactivated", "account_not_found", "cap_month", "rate_limited", "server_error", "unreachable", "no_token", "late", "no_first_read", "ok", "not_read",
];
