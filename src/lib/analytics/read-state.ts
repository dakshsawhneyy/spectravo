// What an answer does to the schedule (S-283 R3; analytics design 4.1 columns, 5.3 step 6 "values written per outcome", 5.3a the unreadable chain,
// rev 3.1 J1 and J3). ONE pure function writes the state columns for every outcome: no clock, no database, no platform. The worker (a later slice)
// reads the row, calls applyAnswer with what the reader returned, and writes the result back in the same transaction.
//
// `now` is when the answer or the failure arrived. `M(now)` is the first 00:00 UTC strictly after `now`.
import {
  CREDITS_RETRY_MS,
  FOLLOWERS_LADDER_MIN,
  POSTS_LADDER_MIN,
  READER_VERSION,
  UNREADABLE_FIRST_LOOK_MS,
  UNREADABLE_RETRY_MS,
} from "./config";
import type { ReadKind, ReadOutcome, StopReason } from "./types";
import { nextUtcMidnight, sameUtcDay } from "./utc";

/** The six columns kept once per kind, prefix `posts_` and `followers_` in `analytics_state` (design 4.1). */
export type KindState = {
  /** the ladder for transient outcomes; for `followers` it counts within one UTC day [S-279 J1] */
  failures: number;
  nextTryAt: Date | null;
  lastOutcome: ReadOutcome | null;
  /** whole-call `unreadable` answers of this kind in a row */
  unreadableStreak: number;
  /** not null = this kind's `unreadable` stop is armed; the value is READER_VERSION at that time */
  unreadableVersion: number | null;
  /** the one retry, earliest time; null with a version set = no retry left */
  unreadableRetryAt: Date | null;
};

/** The state of one connection: the per-connection columns plus both kinds. */
export type ConnectionState = {
  lastOkAt: Date | null;
  stopReason: StopReason | null;
  stopRetryAt: Date | null;
  stopConnectionUpdatedAt: Date | null;
  posts: KindState;
  followers: KindState;
};

export const emptyKindState = (): KindState => ({
  failures: 0,
  nextTryAt: null,
  lastOutcome: null,
  unreadableStreak: 0,
  unreadableVersion: null,
  unreadableRetryAt: null,
});

export const emptyState = (): ConnectionState => ({
  lastOkAt: null,
  stopReason: null,
  stopRetryAt: null,
  stopConnectionUpdatedAt: null,
  posts: emptyKindState(),
  followers: emptyKindState(),
});

/** A kind's `unreadable` stop holds only for the reader version that armed it: a new READER_VERSION lifts it (5.3a step 4). */
export const stopHolds = (ks: KindState): boolean => ks.unreadableVersion !== null && ks.unreadableVersion === READER_VERSION;

/** posts: a normal call, THE one retry of the armed stop, or the daily one-id probe (5.3a steps 4 and 5). */
export type CallType = "normal" | "retry" | "probe";

export type Answer = {
  kind: ReadKind;
  outcome: ReadOutcome;
  now: Date;
  /** null = no HTTP answer at all (a timeout or a reset) */
  httpStatus: number | null;
  /** a 429's reset time, when the answer gave one */
  resetAt?: Date | null;
  /** posts: how many asked posts the answer held, and how many of them were readable */
  returned?: number;
  read?: number;
  callType?: CallType;
  /** followers: when the previous follower call of this connection was requested (read from `analytics_reads` BEFORE this call's own row is written) [S-279 J1] */
  previousCallAt?: Date | null;
  /** login_rejected: the connection row's `updated_at` as read after the forced refresh (X only, Part 2) */
  connectionUpdatedAt?: Date | null;
};

/**
 * How each outcome of the closed list is handled (design 5.3 step 6). A `Record` over the whole list: a new outcome in types.ts fails to compile
 * until it is given a row here, and test 30 walks the list and fails when a handled outcome writes nothing.
 */
export const OUTCOME_HANDLING: Record<ReadOutcome, "ok" | "ladder" | "next_midnight" | "unreadable" | "stop" | "derived"> = {
  ok: "ok",
  unreachable: "ladder",
  server_error: "ladder",
  rate_limited: "ladder",
  no_token: "ladder",
  rejected: "next_midnight",
  account_not_found: "next_midnight",
  account_deactivated: "next_midnight",
  account_suspended: "next_midnight",
  unreadable: "unreadable",
  login_rejected: "stop",
  credits_empty: "stop",
  login_ended: "derived", // mirrors connections.status, never written by a call
  reserved: "derived", // the in-flight ledger row, not an answer
};

const minutes = (n: number) => n * 60_000;

export function applyAnswer(before: ConnectionState, a: Answer): ConnectionState {
  const handling = OUTCOME_HANDLING[a.outcome];
  if (handling === "derived") throw new Error(`the outcome ${a.outcome} is derived, never written by a call`);
  const state: ConnectionState = { ...before, posts: { ...before.posts }, followers: { ...before.followers } };
  const ks = state[a.kind];
  ks.lastOutcome = a.outcome; // written on EVERY answer of this kind, `ok` included (S-273 H1)
  const { now } = a;

  // a stop armed under another reader version no longer holds: this call starts the chain again
  if (ks.unreadableVersion !== null && !stopHolds(ks)) {
    ks.unreadableVersion = null;
    ks.unreadableRetryAt = null;
    ks.unreadableStreak = 0;
  }

  switch (handling) {
    case "ok": {
      const readable = a.kind === "followers" ? true : (a.read ?? 0) > 0;
      ks.failures = 0;
      ks.nextTryAt = null;
      if (readable) {
        state.lastOkAt = now;
        ks.unreadableStreak = 0;
        ks.unreadableVersion = null;
        ks.unreadableRetryAt = null;
      }
      // an answer that left every asked post out is `ok` and touches neither the streak nor the stop (S-273 H2)
      break;
    }
    case "ladder": {
      let failures = ks.failures;
      // [S-279 J1] the follower ladder counts within one UTC day: the first call of a new day starts again at the 1st step
      if (a.kind === "followers" && a.previousCallAt && !sameUtcDay(a.previousCallAt, now)) failures = 0;
      failures += 1;
      if (a.kind === "followers") {
        if (failures > FOLLOWERS_LADDER_MIN.length) {
          ks.failures = 0; // the day's three calls are spent
          ks.nextTryAt = nextUtcMidnight(now);
        } else {
          ks.failures = failures;
          ks.nextTryAt = new Date(now.getTime() + minutes(FOLLOWERS_LADDER_MIN[failures - 1]));
        }
      } else {
        ks.failures = failures;
        ks.nextTryAt = new Date(now.getTime() + minutes(POSTS_LADDER_MIN[Math.min(failures, POSTS_LADDER_MIN.length) - 1]));
      }
      // a 429 waits for the reset time of the answer when that is later than the ladder step
      if (a.outcome === "rate_limited" && a.resetAt && a.resetAt.getTime() > ks.nextTryAt.getTime()) ks.nextTryAt = a.resetAt;
      break;
    }
    case "next_midnight": {
      // a 4xx the same request would meet again, and the three Bluesky account states: one call a day, $0, never a loop. The ladder is not touched.
      ks.nextTryAt = nextUtcMidnight(now);
      break;
    }
    case "unreadable": {
      if (!stopHolds(ks)) {
        ks.unreadableStreak += 1;
        if (ks.unreadableStreak === 1) {
          ks.nextTryAt = new Date(now.getTime() + UNREADABLE_FIRST_LOOK_MS); // a fixed look, NOT the ladder
        } else {
          ks.nextTryAt = null; // the 2nd in a row arms the stop: one retry after 24 h, then one probe a day
          ks.unreadableVersion = READER_VERSION;
          ks.unreadableRetryAt = new Date(now.getTime() + UNREADABLE_RETRY_MS);
        }
      } else {
        ks.unreadableStreak += 1;
        ks.nextTryAt = null;
        // [S-279 J3] the RETRY is spent by its call; a PROBE leaves `retry_at` exactly as it is (it can come before the 24 h retry and never takes it)
        if (a.callType === "retry") ks.unreadableRetryAt = null;
      }
      break;
    }
    case "stop": {
      ks.nextTryAt = null;
      if (a.outcome === "login_rejected") {
        state.stopReason = "login_rejected";
        state.stopConnectionUpdatedAt = a.connectionUpdatedAt ?? null;
        state.stopRetryAt = null;
      } else {
        state.stopReason = "credits_empty";
        state.stopRetryAt = new Date(now.getTime() + CREDITS_RETRY_MS);
      }
      break;
    }
  }

  // [S-292 N1] THE follower retry is spent at reservation, so one transient failure on it (a timeout, a 5xx, a 429, `no_token`) or a next-midnight answer
  // (a 403, an account state) would leave `retry_at` null and end follower reading until READER_VERSION changes: the profile was fine again 15 minutes
  // later in the Skeptic's walk, and 0 of 30 days got a count. The Orchestrator's recommendation (Skeptic S-292, option b; Daksh may overrule): such an
  // answer on the retry puts it back for 24 h later. At most one follower call a day, and still crash-safe: the reservation has already spent THIS one.
  // An `unreadable` answer is not re-armed (the same request would be answered the same way), and the posts kind has its daily probe instead.
  if (a.kind === "followers" && a.callType === "retry" && (handling === "ladder" || handling === "next_midnight") && stopHolds(ks)) {
    ks.unreadableRetryAt = new Date(now.getTime() + UNREADABLE_RETRY_MS);
  }

  // any call made WHILE credits_empty holds: an HTTP answer that is not 402 clears the stop; a timeout or a reset keeps it and tries again in 6 h.
  // [S-284 L2] A stop this very call just wrote (login_rejected) is never undone by this rule: the new stop wins.
  if (before.stopReason === "credits_empty" && a.outcome !== "credits_empty" && handling !== "stop") {
    if (a.httpStatus !== null && a.httpStatus !== 402) {
      state.stopReason = null;
      state.stopRetryAt = null;
    } else {
      state.stopRetryAt = new Date(now.getTime() + CREDITS_RETRY_MS);
    }
  }
  return state;
}

/**
 * The state change made in the SAME transaction that reserves a call (5.3 step 3, 5.3a step 4): the one retry is spent by a CALL, not by the clock, so
 * a crash or a lost answer cannot give a second retry. Whatever the answer is, the retry is gone once its call was reserved.
 */
export function reserveCall(before: ConnectionState, kind: ReadKind, callType: CallType): ConnectionState {
  if (callType !== "retry") return before;
  return { ...before, [kind]: { ...before[kind], unreadableRetryAt: null } };
}
