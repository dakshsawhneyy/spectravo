// The numbers of the Analytics page (S-299 R5, design 1.1 to 1.4): pure functions, no database, no clock (every function takes `now`), no provider.
// The loader (load.ts) fetches rows; this file turns rows into the four tiles and the per-account figures. Every number follows the honesty rules R1 to R8:
// a number a platform does not give is NULL here and the screen says so (never a 0); a total says how many posts it is made from; counts are live totals
// "as of" their read; the follower history is only what Spectravo counted itself; no total mixes definitions.
import { FOLLOWER_SPREAD_DAYS, MIN_POST_AGE_MS } from "./config";
import { startOfUtcDay, utcDay } from "./utc";

export const RANGE_DAYS = [7, 30, 90] as const;
export type RangeDays = (typeof RANGE_DAYS)[number];
export const NETWORKS = ["all", "bluesky", "x"] as const;
export type Network = (typeof NETWORKS)[number];

const DAY_MS = 86_400_000;

/** One published post variant of a connection, with what the page needs to know about its numbers. `latest` is the newest GOOD snapshot (status `read`). */
export type PostRec = {
  variantId: string;
  connectionId: string;
  platform: string;
  publishedAt: Date;
  /** the platform's strict address rule passed for this post's stored address (false also when there is none) */
  readable: boolean;
  latest: { readAt: Date; likes: number; replies: number; reposts: number; quotes: number; views: number | null } | null;
  /** when there is no good read: the kind of the newest bad row (`unreadable` or `not_returned`), or null when the post was never tried */
  bad: "unreadable" | "not_returned" | null;
  /**
   * [S-305 M1] when there IS a good read: the kind of a bad answer that came AFTER it (the newest answer of the post is `not_returned` or `unreadable`), else null.
   * The numbers are the last good ones and still counted (a post that disappears keeps its last numbers, design 4.2); the page says they are kept.
   */
  laterBad: "unreadable" | "not_returned" | null;
};

export type AccountRec = {
  connectionId: string;
  platform: string;
  label: string;
  createdAt: Date;
  /** one row per UTC day, oldest first */
  /** `readAt`: the moment of the read (the day above is its UTC day); the page names the day in the person's zone from it [S-309 L7] */
  snapshots: ReadonlyArray<{ day: string; followers: number; readAt?: Date }>;
};

/** Why a post is, or is not, inside a total made from its numbers (R2): every post of the range is named, none is hidden. */
export type Coverage = {
  /** posts published in the range on the selected networks */
  total: number;
  /** posts whose latest good read is in the total */
  counted: number;
  /** younger than 24 h: their numbers have not settled, they are left out */
  tooNew: number;
  /** old enough, never read yet (or the read is not due / not tried yet) */
  notReadYet: number;
  notReturned: number;
  unreadable: number;
  /** no address, or an address that fails the platform's rule: "no link to read" */
  noLink: number;
  /** posts on a platform this version does not read at all (X until its reader exists) */
  notReadPlatform: number;
};

/**
 * [S-305 M1] The dates a total of post numbers stands on (design R5, 4.2, K7): the oldest and newest read among the posts counted in it, and the counted posts
 * whose numbers are KEPT from an earlier read because the newest answer was bad. A post number is never shown without these.
 */
export type AsOf = {
  /** how many counted posts the dates are of */
  posts: number;
  oldest: Date;
  newest: Date;
  /** counted posts that the network no longer shows (deleted, or not shown yet): their last good numbers are in the total; `oldestRead` is the oldest of those reads */
  keptNotReturned: { posts: number; oldestRead: Date } | null;
  /** counted posts whose newest read could not be understood: their last good numbers are in the total */
  keptUnreadable: { posts: number; oldestRead: Date } | null;
};

/** The dates of the posts that carry a good read (null when none does). Pure; the posts are the ones the total is made of. */
export function asOfOf(posts: readonly PostRec[]): AsOf | null {
  let oldest: Date | null = null;
  let newest: Date | null = null;
  let n = 0;
  const kept = { not_returned: { posts: 0, oldestRead: null as Date | null }, unreadable: { posts: 0, oldestRead: null as Date | null } };
  for (const p of posts) {
    if (!p.latest) continue;
    const at = p.latest.readAt;
    n += 1;
    if (oldest === null || at.getTime() < oldest.getTime()) oldest = at;
    if (newest === null || at.getTime() > newest.getTime()) newest = at;
    if (p.laterBad) {
      const k = kept[p.laterBad];
      k.posts += 1;
      if (k.oldestRead === null || at.getTime() < k.oldestRead.getTime()) k.oldestRead = at;
    }
  }
  if (n === 0 || oldest === null || newest === null) return null;
  const keep = (k: { posts: number; oldestRead: Date | null }) => (k.posts > 0 && k.oldestRead ? { posts: k.posts, oldestRead: k.oldestRead } : null);
  return { posts: n, oldest, newest, keptNotReturned: keep(kept.not_returned), keptUnreadable: keep(kept.unreadable) };
}

export const emptyCoverage = (): Coverage => ({ total: 0, counted: 0, tooNew: 0, notReadYet: 0, notReturned: 0, unreadable: 0, noLink: 0, notReadPlatform: 0 });

export type WindowOf = { days: RangeDays; start: Date; end: Date; prevStart: Date };

export function windowOf(now: Date, days: RangeDays): WindowOf {
  return { days, start: new Date(now.getTime() - days * DAY_MS), end: now, prevStart: new Date(now.getTime() - 2 * days * DAY_MS) };
}

const inNetwork = (platform: string, network: Network) => (network === "all" ? platform === "bluesky" || platform === "x" : platform === network);

/** published in (from, to] */
const publishedIn = (p: PostRec, from: Date, to: Date) => p.publishedAt.getTime() > from.getTime() && p.publishedAt.getTime() <= to.getTime();

export function classify(p: PostRec, now: Date, readPlatforms: readonly string[]): keyof Omit<Coverage, "total"> {
  if (!readPlatforms.includes(p.platform)) return "notReadPlatform";
  if (p.latest) return "counted";
  if (now.getTime() - p.publishedAt.getTime() < MIN_POST_AGE_MS) return "tooNew";
  if (!p.readable) return "noLink";
  if (p.bad === "unreadable") return "unreadable";
  if (p.bad === "not_returned") return "notReturned";
  return "notReadYet";
}

export function coverageOf(posts: readonly PostRec[], now: Date, readPlatforms: readonly string[]): Coverage {
  const c = emptyCoverage();
  for (const p of posts) {
    c.total += 1;
    c[classify(p, now, readPlatforms)] += 1;
  }
  return c;
}

// ---- the tiles ----------------------------------------------------------------------------------------------------------------------

export type PostsTile = {
  value: number;
  /** the same count in the previous N days, or null when the previous period was not (all) counted: "Nothing earlier to compare yet" (R7) */
  previous: number | null;
  delta: number | null;
};

export type ViewsTile =
  | { kind: "number"; value: number; coverage: Coverage; viewsMissing: number; /** the dates of the posts that gave a view number (M1) */ asOf: AsOf | null }
  /** the selected networks give no view numbers at all (Bluesky): the words "Not given by ...", never a 0 (R1, R3) */
  | { kind: "not_given"; networks: string[] }
  /** the networks that give views are not read in this version (X): no number */
  | { kind: "not_read_yet"; networks: string[]; coverage: Coverage };

export type InteractionsTile = { kind: "number"; value: number; coverage: Coverage; /** the dates of the counted posts (M1) */ asOf: AsOf } | { kind: "none"; coverage: Coverage };

export type FollowerGain = { connectionId: string; label: string; platform: string; gain: number; since: string };

export type FollowersTile =
  /** nobody has two snapshots in the range: no number */
  | { kind: "counting_starts"; waiting: Array<{ label: string; snapshots: number }> }
  /** one common start day, one sum */
  | {
      kind: "sum";
      value: number;
      since: string;
      included: FollowerGain[];
      /** in the group but without a snapshot on the start day: named, left out */
      leftOut: Array<{ label: string }>;
      waiting: Array<{ label: string; snapshots: number }>;
      /** the previous period's gain of the same accounts when it was counted whole, else null (R7) */
      previous: number | null;
      delta: number | null;
    }
  /** the accounts' own periods differ by more than FOLLOWER_SPREAD_DAYS: no sum, each account's gain and period (Q18) */
  | { kind: "different_periods"; accounts: FollowerGain[]; waiting: Array<{ label: string; snapshots: number }> };

export type Totals = {
  window: WindowOf;
  network: Network;
  posts: PostsTile;
  views: ViewsTile;
  interactions: InteractionsTile;
  followers: FollowersTile;
};

export type TotalsInput = {
  now: Date;
  days: RangeDays;
  network: Network;
  posts: readonly PostRec[];
  accounts: readonly AccountRec[];
  /** platforms whose numbers this build reads (Bluesky; X joins in Part 2) */
  readPlatforms: readonly string[];
  /** platforms that give a view count at all (X) */
  viewPlatforms: readonly string[];
};

const sumInteractions = (l: NonNullable<PostRec["latest"]>) => l.likes + l.replies + l.reposts + l.quotes;

/** The Interactions figure of a set of counted posts, with the dates it stands on: no counted post, no number and no date (never a 0). */
function interactionsOf(settled: readonly PostRec[], coverage: Coverage): InteractionsTile {
  const asOf = asOfOf(settled);
  if (coverage.counted === 0 || asOf === null) return { kind: "none", coverage };
  return { kind: "number", value: settled.reduce((n, p) => n + sumInteractions(p.latest!), 0), coverage, asOf };
}

export function viewsOf(posts: readonly PostRec[], now: Date, network: Network, readPlatforms: readonly string[], viewPlatforms: readonly string[], allPostsInRange: readonly PostRec[], connected: readonly string[] = ["bluesky", "x"]): ViewsTile {
  // "All" means the networks this person has connected: a Bluesky-only person is told about Bluesky, not about an X they never connected
  const selected: string[] = network === "all" ? ["bluesky", "x"].filter((n) => connected.includes(n)) : [network];
  const giving = selected.filter((n) => viewPlatforms.includes(n));
  if (giving.length === 0) return { kind: "not_given", networks: selected };
  const readable = giving.filter((n) => readPlatforms.includes(n));
  const coverage = coverageOf(allPostsInRange.filter((p) => giving.includes(p.platform)), now, readPlatforms);
  if (readable.length === 0) return { kind: "not_read_yet", networks: giving, coverage };
  let value = 0;
  let viewsMissing = 0;
  const gave: PostRec[] = [];
  for (const p of posts) {
    if (!giving.includes(p.platform) || !readable.includes(p.platform) || !p.latest) continue;
    if (p.latest.views === null) viewsMissing += 1;
    else {
      value += p.latest.views;
      gave.push(p);
    }
  }
  return { kind: "number", value, coverage, viewsMissing, asOf: asOfOf(gave) };
}

export function computeTotals(a: TotalsInput): Totals {
  const w = windowOf(a.now, a.days);
  const accounts = a.accounts.filter((x) => inNetwork(x.platform, a.network));
  const inRange = a.posts.filter((p) => inNetwork(p.platform, a.network) && publishedIn(p, w.start, a.now));
  const previousPosts = a.posts.filter((p) => inNetwork(p.platform, a.network) && publishedIn(p, w.prevStart, w.start));

  // Posts published: an exact count of our own rows. The delta is shown only when the previous period starts on or after the UTC day of the first
  // connection of the selected networks, so a "0 earlier" is a real 0 (1.2).
  const firstConn = accounts.length > 0 ? Math.min(...accounts.map((x) => startOfUtcDay(x.createdAt).getTime())) : null;
  const comparable = firstConn !== null && w.prevStart.getTime() >= firstConn;
  const posts: PostsTile = { value: inRange.length, previous: comparable ? previousPosts.length : null, delta: comparable ? inRange.length - previousPosts.length : null };

  // the sum is made of exactly the posts the coverage line calls counted: a number on a post of a platform this version does not read is not added
  const settled = inRange.filter((p) => classify(p, a.now, a.readPlatforms) === "counted");
  const interCoverage = coverageOf(inRange, a.now, a.readPlatforms);
  const interactions = interactionsOf(settled, interCoverage);

  return {
    window: w,
    network: a.network,
    posts,
    views: viewsOf(settled, a.now, a.network, a.readPlatforms, a.viewPlatforms, inRange, accounts.map((x) => x.platform)),
    interactions,
    followers: followersGained(accounts, w, a.now),
  };
}

// ---- followers gained (1.2, G5, Q18) ------------------------------------------------------------------------------------------------

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);

export function followersGained(accounts: readonly AccountRec[], w: WindowOf, now: Date): FollowersTile {
  const startDay = utcDay(w.start);
  const today = utcDay(now);
  const inWindow = (x: AccountRec) => x.snapshots.filter((s) => s.day >= startDay && s.day <= today);
  const group = accounts.map((x) => ({ x, snaps: inWindow(x) })).filter((g) => g.snaps.length >= 2);
  const waiting = accounts.filter((x) => inWindow(x).length < 2).map((x) => ({ label: x.label, snapshots: inWindow(x).length }));
  if (group.length === 0) return { kind: "counting_starts", waiting };

  const firstDays = group.map((g) => g.snaps[0].day);
  const common = group.every((g) => g.snaps.some((s) => s.day === startDay)) ? startDay : firstDays.reduce((m, d) => (d > m ? d : m));
  const gainOf = (snaps: AccountRec["snapshots"], from: string) => {
    const at = snaps.find((s) => s.day === from);
    return at ? snaps[snaps.length - 1].followers - at.followers : null;
  };

  // the periods differ by more than 7 days (the common start day is that far after the earliest first day): no sum, each account's own gain and period
  const earliest = firstDays.reduce((m, d) => (d < m ? d : m));
  if (daysBetween(earliest, common) > FOLLOWER_SPREAD_DAYS) {
    return {
      kind: "different_periods",
      accounts: group.map((g) => ({ connectionId: g.x.connectionId, label: g.x.label, platform: g.x.platform, gain: g.snaps[g.snaps.length - 1].followers - g.snaps[0].followers, since: g.snaps[0].day })),
      waiting,
    };
  }

  const included: FollowerGain[] = [];
  const leftOut: Array<{ label: string }> = [];
  for (const g of group) {
    const gain = gainOf(g.snaps, common);
    if (gain === null) leftOut.push({ label: g.x.label });
    else included.push({ connectionId: g.x.connectionId, label: g.x.label, platform: g.x.platform, gain, since: common });
  }
  const value = included.reduce((n, g) => n + g.gain, 0);

  // R7: the previous period is compared only when it was counted WHOLE: every account of the sum has a snapshot on the previous period's first day
  // AND on this period's first day (the window's own start). The second one keeps the two periods the same length: an account that began counting later has
  // none, so the comparison is dropped without a separate test of the common start day (a guard on it was dead code: mutant P9 could not be killed).
  const prevDay = utcDay(w.prevStart);
  let previous: number | null = null;
  if (included.length > 0) {
    let sum = 0;
    let whole = true;
    for (const g of group) {
      if (!included.some((i) => i.connectionId === g.x.connectionId)) continue;
      const p0 = g.x.snapshots.find((s) => s.day === prevDay);
      const p1 = g.x.snapshots.find((s) => s.day === startDay);
      if (!p0 || !p1) {
        whole = false;
        break;
      }
      sum += p1.followers - p0.followers;
    }
    if (whole) previous = sum;
  }
  return { kind: "sum", value, since: common, included, leftOut, waiting, previous, delta: previous === null ? null : value - previous };
}

// ---- one account's figures (the per-account card, 1.4) -----------------------------------------------------------------------------

export type CardTotals = {
  connectionId: string;
  platform: string;
  label: string;
  posts: number;
  views: ViewsTile;
  interactions: InteractionsTile;
  followers: {
    /** the newest snapshot ever taken (not only in the range), with its day */
    now: { value: number; day: string; readAt?: Date } | null;
    /** the account's own gain inside the range; null = fewer than two snapshots */
    gain: { value: number; since: string; fromWindowStart: boolean } | null;
    /** the snapshots in the range, oldest first (the line: a day nobody counted is a gap, not a bridge) */
    series: Array<{ day: string; followers: number }>;
    /** the first day Spectravo counted in the range, when it is after the range's own first day ("Counting since ...") */
    countingSince: string | null;
    snapshotsInRange: number;
  };
  coverage: Coverage;
  /** the dates of the posts counted on this card (M1); null when none is */
  asOf: AsOf | null;
};

export function computeCards(a: TotalsInput): CardTotals[] {
  const w = windowOf(a.now, a.days);
  const startDay = utcDay(w.start);
  const today = utcDay(a.now);
  return a.accounts
    .filter((x) => inNetwork(x.platform, a.network))
    .map((x) => {
      const mine = a.posts.filter((p) => p.connectionId === x.connectionId);
      const inRange = mine.filter((p) => publishedIn(p, w.start, a.now));
      const settled = inRange.filter((p) => classify(p, a.now, a.readPlatforms) === "counted");
      const coverage = coverageOf(inRange, a.now, a.readPlatforms);
      const views = viewsOf(settled, a.now, x.platform as Network, a.readPlatforms, a.viewPlatforms, inRange);
      const interactions = interactionsOf(settled, coverage);
      const series = x.snapshots.filter((s) => s.day >= startDay && s.day <= today);
      const last = x.snapshots[x.snapshots.length - 1];
      const gain = series.length >= 2 ? { value: series[series.length - 1].followers - series[0].followers, since: series[0].day, fromWindowStart: series[0].day === startDay } : null;
      return {
        connectionId: x.connectionId,
        platform: x.platform,
        label: x.label,
        posts: inRange.length,
        views,
        interactions,
        followers: {
          now: last ? { value: last.followers, day: last.day, ...(last.readAt ? { readAt: last.readAt } : {}) } : null,
          gain,
          series,
          countingSince: series.length > 0 && series[0].day > startDay ? series[0].day : null,
          snapshotsInRange: series.length,
        },
        coverage,
        asOf: asOfOf(settled),
      };
    });
}
