// Numbers of the analytics reader, in one place (design 5.2, 5.3, 5.3a, 5.4; every number names its section). Part 1 (Bluesky) only: the X prices and
// caps (3.1, 3.3) belong to Part 2 and are not here. No imports: pure constants.
import type { Slot } from "./types";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** A slot is due this long after the post went out (5.2). */
export const SLOT_DELAY_MS: Record<Slot, number> = { d1: DAY, d7: 7 * DAY, d28: 28 * DAY };
/** Slots from the oldest to the newest. [S-284 L3] Three reads (Q4's default) with the cut-down column (Q17) chosen: the two defaults disagree; design 11 Q4 says how to go to two (remove `d28` here and in SLOT_DELAY_MS). */
export const SLOT_ORDER: readonly Slot[] = ["d1", "d7", "d28"];
/** Posts older than this are ignored (5.2): the longest comparison is a 90-day tile against its previous 90 days. */
export const MAX_POST_AGE_MS = 180 * DAY;
/** A slot that got `not_returned` or `unreadable` is tried once more after this (4.2). */
export const SLOT_RETRY_AFTER_MS = DAY;
/** A slot with this many `not_returned` rows, or this many `unreadable` rows, is closed (4.2). */
export const SLOT_CLOSE_AT = 2;

/** The ladder of transient failures, in minutes (5.3 step 6): posts 15, 30, 60, 120, 240, then 360 for the 6th and every later failure. */
export const POSTS_LADDER_MIN: readonly number[] = [15, 30, 60, 120, 240, 360];
/** The follower read spreads its retries (S-273 H3): 60 minutes after the 1st failure, 300 after the 2nd, and the 3rd waits for the next 00:00 UTC. */
export const FOLLOWERS_LADDER_MIN: readonly number[] = [60, 300];
/** After the first whole-call `unreadable` a fixed look 15 minutes later (not the ladder, S-273 H1). */
export const UNREADABLE_FIRST_LOOK_MS = 15 * MIN;
/** After the stop is armed: exactly one retry after this (5.3a step 4). */
export const UNREADABLE_RETRY_MS = DAY;
/** An integer bumped whenever a reader or a field name changes: a stop armed under another version no longer holds (5.3a step 4). */
export const READER_VERSION = 1;
/** Daily probes while a posts stop holds: at most this many 1-id calls a UTC day, a probe whose post was left out not counting [S-279 J2] (5.3a step 5). */
export const PROBES_PER_UTC_DAY = 3;
/** `credits_empty` is tried again every 6 hours (5.3 step 6; X only, Part 2 writes it). */
export const CREDITS_RETRY_MS = 6 * HOUR;

/** Bluesky: `getPosts` takes 25 addresses at most (2.1), and a tick makes at most 12 such calls per connection (2.1a, 5.4). */
export const GETPOSTS_MAX_URIS = 25;
export const GETPOSTS_MAX_CALLS_PER_TICK = 12;
/** An answer bigger than this is not an answer Spectravo understands (a post list of 25 is a few hundred KB at most). */
export const MAX_ANSWER_BYTES = 2_000_000;

/**
 * The caps (design 3.3), in whole micro-dollars (X's price per post returned is $0.005 = 5,000). Our own accounting window is the UTC calendar month. Posts and
 * followers have a cap each, so a busy post month can never stop the follower history (it cannot be back-filled). Day caps stop a loop bug from burning a month
 * in a day. [S-299] Bluesky reads cost nothing and have no cap; these numbers are used by a reader that spends money (X, Part 2) and by the cap tests.
 */
export const READ_CAPS: Record<"posts" | "followers", { monthMicroUsd: number; dayCalls: number }> = {
  posts: { monthMicroUsd: 1_150_000, dayCalls: 60 },
  followers: { monthMicroUsd: 350_000, dayCalls: 3 },
};
/** The two caps added up, as the page's cost line says it ($1.50). */
export const TOTAL_MONTH_CAP_MICRO_USD = READ_CAPS.posts.monthMicroUsd + READ_CAPS.followers.monthMicroUsd;

/** A tick makes about this many platform calls in all, over every connection (design 5.4); what is not reached waits for the next tick. */
export const CALLS_PER_TICK = 20;
/** The worker looks every 15 minutes (design 5.1): a cheap database check, a platform is called only when a read is due. */
export const ANALYTICS_EVERY_MS = 15 * MIN;

/** Followers gained (design 1.2, Q18): accounts whose own counting periods differ by more than this many days get no sum, only each account's gain and period. */
export const FOLLOWER_SPREAD_DAYS = 7;
/** A post's numbers settle for this long after it went out: younger posts are left out of Views and Interactions and are named (design 1.2, R2). */
export const MIN_POST_AGE_MS = DAY;

/**
 * Which networks' numbers THIS build reads (the worker's readers, src/worker/jobs/analytics.ts, must be exactly these: a test says so) and which networks give a
 * view number at all (X; Bluesky gives none, design 2.1). The page uses both to say "not given" or "not read yet" instead of a number. Part 2 adds "x" to the first.
 */
export const READ_PLATFORMS: readonly string[] = ["bluesky"];
export const VIEW_PLATFORMS: readonly string[] = ["x"];
