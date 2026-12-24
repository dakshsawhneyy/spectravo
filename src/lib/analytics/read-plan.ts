// The read planner (S-283 R3; analytics design 5.2 "what is due", 5.3 step 1 "skip", 5.3a steps 4 and 5 "the retry and the daily probe"; rev 3.1 J2).
// PURE: no clock (every function takes `now`), no database, no platform, no provider import. The worker (a later slice) loads the rows, asks these
// functions what to read, calls a reader, and hands the answers to read-state.ts.
import {
  MAX_POST_AGE_MS,
  PROBES_PER_UTC_DAY,
  SLOT_CLOSE_AT,
  SLOT_DELAY_MS,
  SLOT_ORDER,
  SLOT_RETRY_AFTER_MS,
} from "./config";
import { stopHolds, type ConnectionState, type KindState } from "./read-state";
import type { ReadOutcome, Slot, SnapshotStatus } from "./types";
import { startOfUtcDay } from "./utc";

/** How many posts one Bluesky tick asks for: a first pass of 4 calls of 25 (design 5.4). */
export const BLUESKY_POSTS_PER_TICK = 100;

/** A published post variant of an active connection, with the snapshot rows it already has. */
export type PlanPost = {
  variantId: string;
  publishedAt: Date;
  /** the stored `external_post_id`, if any */
  address: string | null;
  snapshots: ReadonlyArray<{ slot: Slot; status: SnapshotStatus; readAt: Date }>;
};

export type DueRead = {
  variantId: string;
  slot: Slot;
  address: string;
  publishedAt: Date;
  /** a post with no `unreadable` and no `not_returned` row in any slot: the only kind a probe may ask [S-279 J2] */
  fresh: boolean;
};

/** The newest slot whose time has passed, or null when even the first (24 h) has not. */
export function newestPassedSlot(publishedAt: Date, now: Date): Slot | null {
  let found: Slot | null = null;
  for (const s of SLOT_ORDER) if (publishedAt.getTime() + SLOT_DELAY_MS[s] <= now.getTime()) found = s;
  return found;
}

/** A slot is closed when it has a `read`, or two `unreadable` rows, or two `not_returned` rows (design 4.2). */
export function slotIsClosed(snapshots: PlanPost["snapshots"], slot: Slot): boolean {
  const mine = snapshots.filter((s) => s.slot === slot);
  return (
    mine.some((s) => s.status === "read") ||
    mine.filter((s) => s.status === "unreadable").length >= SLOT_CLOSE_AT ||
    mine.filter((s) => s.status === "not_returned").length >= SLOT_CLOSE_AT
  );
}

/**
 * The one slot of a post that is due now, or null.
 * LATE-SLOT RULE (5.2): only the NEWEST passed slot is ever read; older passed slots are skipped, and "skipped" is DERIVED (never stored). A post
 * whose job first sees it 40 days after it went out is read once, as `d28`. A slot that has a `read` (or a later slot that has one) is done; a slot
 * that got `not_returned` or `unreadable` is tried once more after 24 h and is closed by the second such row (4.2). Posts older than 180 days are ignored.
 */
export function dueSlotOf(post: PlanPost, now: Date): Slot | null {
  const age = now.getTime() - post.publishedAt.getTime();
  if (age > MAX_POST_AGE_MS) return null;
  const slot = newestPassedSlot(post.publishedAt, now);
  if (!slot) return null;
  const at = SLOT_ORDER.indexOf(slot);
  // a read of this slot or of a LATER one settles it (derived "skipped", 4.2)
  if (post.snapshots.some((s) => s.status === "read" && SLOT_ORDER.indexOf(s.slot) >= at)) return null;
  if (slotIsClosed(post.snapshots, slot)) return null;
  const failed = post.snapshots.filter((s) => s.slot === slot);
  if (failed.length > 0) {
    const last = Math.max(...failed.map((s) => s.readAt.getTime()));
    if (last + SLOT_RETRY_AFTER_MS > now.getTime()) return null;
  }
  return slot;
}

/**
 * What to read, newest post first (so a cap that runs out always drops the OLDEST numbers; ties by id so the order is stable), and what has no link.
 * The address check runs here, BEFORE batching: `isReadable` is the platform's strict rule (for Bluesky atproto-metrics.ts strictPostUri bound to the
 * connection's DID; passed in so this file imports no provider). A post with no address, or one that fails the rule, is "no link to read": counted,
 * never due. Posts older than 180 days are ignored altogether.
 */
export function planPostReads(posts: readonly PlanPost[], now: Date, isReadable: (address: string) => boolean): { due: DueRead[]; noLink: PlanPost[] } {
  const due: DueRead[] = [];
  const noLink: PlanPost[] = [];
  const ordered = [...posts].sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime() || (a.variantId < b.variantId ? -1 : a.variantId > b.variantId ? 1 : 0));
  for (const p of ordered) {
    if (now.getTime() - p.publishedAt.getTime() > MAX_POST_AGE_MS) continue;
    if (p.address === null || !isReadable(p.address)) {
      noLink.push(p);
      continue;
    }
    const slot = dueSlotOf(p, now);
    if (!slot) continue;
    due.push({ variantId: p.variantId, slot, address: p.address, publishedAt: p.publishedAt, fresh: !p.snapshots.some((s) => s.status === "unreadable" || s.status === "not_returned") });
  }
  return { due, noLink };
}

// ---- gates: may this kind be called now, and how --------------------------------------------------------------------------------------

/** A row of `analytics_reads` of the last UTC day, as far as the gates need it. */
export type LedgerRow = { requestedAt: Date; kind: "posts" | "followers"; outcome: ReadOutcome; asked: number | null; returned: number | null };

export type Gate = { run: false; why: string } | { run: true; mode: "normal" | "retry" | "probe"; reads: DueRead[] };

/** A posts call that asked ONE post and got no post back: a probe that was left out does not use up the day's probe [S-279 J2]. */
const isLeftOutProbe = (r: LedgerRow) => r.kind === "posts" && r.outcome === "ok" && r.asked === 1 && r.returned === 0;

/**
 * Posts of one connection (5.3 step 1 and 5.3a). `due` is the planner's list; `todayPostsCalls` is every `analytics_reads` row of kind `posts` with
 * `requested_at` since 00:00 UTC today (the worker reads it from the ledger; no column); `accountSkip` is true while the Bluesky account's latest
 * decisive profile answer is one of the three account states (see decisiveAccountState).
 * - a kind in backoff (its own `next_try_at` in the future) is skipped;
 * - no stop: read what is due, newest first, up to one tick's worth;
 * - stop armed: the ONE retry when its time has come and something is due (it asks whatever is due, newest first; it is spent by the call);
 *   otherwise ONE 1-id probe of the newest fresh due post when no posts call was requested since 00:00 UTC (a left-out probe not counting, at most
 *   3 probes a day) [S-273 H2, S-279 J2].
 */
export function gatePosts(args: { state: KindState; now: Date; due: readonly DueRead[]; todayPostsCalls: readonly LedgerRow[]; accountSkip: boolean }): Gate {
  const { state, now, due, todayPostsCalls, accountSkip } = args;
  if (accountSkip) return { run: false, why: "account_state" };
  if (state.nextTryAt && state.nextTryAt.getTime() > now.getTime()) return { run: false, why: "backoff" };
  if (due.length === 0) return { run: false, why: "nothing_due" };
  if (!stopHolds(state)) return { run: true, mode: "normal", reads: due.slice(0, BLUESKY_POSTS_PER_TICK) };

  if (state.unreadableRetryAt && state.unreadableRetryAt.getTime() <= now.getTime()) return { run: true, mode: "retry", reads: due.slice(0, BLUESKY_POSTS_PER_TICK) };

  const today = todayPostsCalls.filter((r) => r.requestedAt.getTime() >= startOfUtcDay(now).getTime() && r.kind === "posts");
  const others = today.filter((r) => !isLeftOutProbe(r));
  const leftOut = today.length - others.length;
  if (others.length > 0 || leftOut >= PROBES_PER_UTC_DAY) return { run: false, why: "stop_no_probe_today" };
  const newestFresh = due.find((d) => d.fresh);
  if (!newestFresh) return { run: false, why: "stop_no_fresh_post" };
  return { run: true, mode: "probe", reads: [newestFresh] };
}

/**
 * Followers (5.2): once per UTC day, the first tick after 00:00 UTC that finds no snapshot row for today, and not while the kind is in backoff.
 * [S-284 F1] The follower kind has the SAME `unreadable` stop as posts (5.3a "per connection and kind"): while it holds, a day without a snapshot is
 * NOT a reason to call. The only call is THE one retry (its `retry_at` has come; the worker spends it with `reserveCall(.., "followers", "retry")`
 * and passes `callType: "retry"` to applyAnswer). There is no daily probe for this kind (a profile read is already one call a day, and 5.3a step 5 is
 * about posts): with no retry left nothing is called until READER_VERSION changes or the stop is lifted by a readable answer.
 */
export function gateFollowers(args: { state: KindState; now: Date; hasSnapshotToday: boolean }): Gate {
  if (args.hasSnapshotToday) return { run: false, why: "have_today" };
  if (args.state.nextTryAt && args.state.nextTryAt.getTime() > args.now.getTime()) return { run: false, why: "backoff" };
  if (!stopHolds(args.state)) return { run: true, mode: "normal", reads: [] };
  if (!args.state.unreadableRetryAt) return { run: false, why: "stop_no_retry" };
  if (args.state.unreadableRetryAt.getTime() > args.now.getTime()) return { run: false, why: "stop_retry_not_due" };
  return { run: true, mode: "retry", reads: [] };
}

/** The connection-wide stops (5.3 step 1): they stop BOTH kinds. `login_ended` mirrors the connection row, it is never stored. */
export function gateConnection(args: {
  state: Pick<ConnectionState, "stopReason" | "stopRetryAt" | "stopConnectionUpdatedAt">;
  connection: { status: string; updatedAt: Date };
  now: Date;
}): { run: true } | { run: false; why: "login_ended" | "login_rejected" | "credits_empty" } {
  const { state, connection, now } = args;
  if (connection.status !== "active") return { run: false, why: "login_ended" };
  if (state.stopReason === "login_rejected" && state.stopConnectionUpdatedAt && connection.updatedAt.getTime() === state.stopConnectionUpdatedAt.getTime()) {
    return { run: false, why: "login_rejected" };
  }
  if (state.stopReason === "credits_empty" && state.stopRetryAt && state.stopRetryAt.getTime() > now.getTime()) return { run: false, why: "credits_empty" };
  return { run: true };
}

const ACCOUNT_STATES: readonly ReadOutcome[] = ["account_not_found", "account_deactivated", "account_suspended"];

/**
 * The latest DECISIVE profile answer (2.1a, S-273 H4): the newest `followers` ledger row whose outcome is `ok` or one of the three account states.
 * A timeout, a 5xx, a 429 (or any other failure) is not decisive and does not lift a skip. Pass the rows newest first. Returns the account state
 * the post reads must skip for, or null.
 */
export function decisiveAccountState(followersRowsNewestFirst: ReadonlyArray<{ outcome: ReadOutcome }>): ReadOutcome | null {
  for (const r of followersRowsNewestFirst) {
    if (r.outcome === "ok") return null;
    if (ACCOUNT_STATES.includes(r.outcome)) return r.outcome;
  }
  return null;
}
