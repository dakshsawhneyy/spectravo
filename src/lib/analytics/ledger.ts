// The database side of the analytics reader (S-299, design 4.1 and 5.3 steps 3 to 6): the per-connection state row, its lock, and the cost ledger.
// NO fetch, no provider import (src/repo-safety rule 66 and the analytics boundary test): this file only talks to Postgres.
//
//   insert-then-lock  `lockState` makes the state row with `insert ... on conflict do nothing` and then `select ... for update` IN THE SAME TRANSACTION,
//                     so the lock exists on the very first tick too (design F9). Two workers cannot both pass the cap check or both spend the one retry.
//   reserve first     `reserveRead` writes the ledger row (`reserved`, with its ceiling) and the state change of the reservation (the follower/posts retry is
//                     spent HERE, not by the clock) in that one transaction, and commits BEFORE any platform is called.
//   settle after      `settleCalls` turns the reserved row into the outcome of the first call and adds one row per further call.
import type { Pool, PoolClient } from "pg";
import { READ_CAPS } from "./config";
import { emptyState, type ConnectionState, type KindState } from "./read-state";
import type { ReadKind, ReadMode, ReadOutcome, StopReason } from "./types";
import { startOfUtcDay, startOfUtcMonth } from "./utc";

type Queryable = Pick<Pool | PoolClient, "query">;

// ---- the state row ------------------------------------------------------------------------------------------------------------------

type Row = Record<string, unknown>;
const date = (v: unknown): Date | null => (v instanceof Date ? v : null);
const int = (v: unknown): number => Number(v ?? 0);

function kindFromRow(r: Row, p: "posts" | "followers"): KindState {
  return {
    failures: int(r[`${p}_failures`]),
    nextTryAt: date(r[`${p}_next_try_at`]),
    lastOutcome: (r[`${p}_last_outcome`] as ReadOutcome | null) ?? null,
    unreadableStreak: int(r[`${p}_unreadable_streak`]),
    unreadableVersion: r[`${p}_unreadable_version`] === null || r[`${p}_unreadable_version`] === undefined ? null : Number(r[`${p}_unreadable_version`]),
    unreadableRetryAt: date(r[`${p}_unreadable_retry_at`]),
  };
}

export function stateFromRow(r: Row | undefined): ConnectionState {
  if (!r) return emptyState();
  return {
    lastOkAt: date(r.last_ok_at),
    stopReason: (r.stop_reason as StopReason | null) ?? null,
    stopRetryAt: date(r.stop_retry_at),
    stopConnectionUpdatedAt: date(r.stop_connection_updated_at),
    posts: kindFromRow(r, "posts"),
    followers: kindFromRow(r, "followers"),
  };
}

/** insert-then-lock (F9): the row exists after this call and is locked until the transaction ends. Call it inside `begin`. */
export async function lockState(client: Queryable, workspaceId: string, connectionId: string): Promise<ConnectionState> {
  await client.query("insert into analytics_state (connection_id, workspace_id) values ($1, $2) on conflict (connection_id) do nothing", [connectionId, workspaceId]);
  const r = await client.query("select * from analytics_state where connection_id = $1 and workspace_id = $2 for update", [connectionId, workspaceId]);
  return stateFromRow(r.rows[0]);
}

/** Every state column, in one statement (the pure functions of read-state.ts decide the values; this only stores them). */
export async function writeState(client: Queryable, workspaceId: string, connectionId: string, s: ConnectionState): Promise<void> {
  const k = (x: KindState) => [x.failures, x.nextTryAt, x.lastOutcome, x.unreadableStreak, x.unreadableVersion, x.unreadableRetryAt];
  await client.query(
    `update analytics_state set last_ok_at = $3, stop_reason = $4, stop_retry_at = $5, stop_connection_updated_at = $6,
       posts_failures = $7, posts_next_try_at = $8, posts_last_outcome = $9, posts_unreadable_streak = $10, posts_unreadable_version = $11, posts_unreadable_retry_at = $12,
       followers_failures = $13, followers_next_try_at = $14, followers_last_outcome = $15, followers_unreadable_streak = $16, followers_unreadable_version = $17, followers_unreadable_retry_at = $18,
       updated_at = now()
     where connection_id = $1 and workspace_id = $2`,
    [connectionId, workspaceId, s.lastOkAt, s.stopReason, s.stopRetryAt, s.stopConnectionUpdatedAt, ...k(s.posts), ...k(s.followers)],
  );
}

// ---- the ledger ---------------------------------------------------------------------------------------------------------------------

/** A `reserved` row younger than this means another worker is reading this kind right now; an older one is a crashed worker's and is ignored (its ceiling stays counted). */
export const IN_FLIGHT_MS = 10 * 60_000;

export type Caps = { monthMicroUsd: number | null; dayCalls: number | null };
/** The caps of one kind (design 3.3). Bluesky has none: it spends nothing. X's numbers are READ_CAPS (Part 2 uses them; the tests here use them with a synthetic ceiling). */
export const NO_CAPS: Caps = { monthMicroUsd: null, dayCalls: null };
export const capsOf = (kind: ReadKind): Caps => READ_CAPS[kind];

export type Reservation = { refused: false; ledgerId: string } | { refused: true; why: "cap_month" | "cap_day" };

/**
 * [S-305 L6] The modes that belong to ONE network: a day cap counts the calls of the network of the call being reserved, not the whole workspace's calls of the
 * kind (three free Bluesky follower reads must not use up X's three paid ones a day: Skeptic S-300 L6).
 */
export const modesOfNetwork = (mode: ReadMode): readonly ReadMode[] => (mode === "bluesky" ? ["bluesky"] : ["x_lookup", "x_user"]);

/** Is a call of this kind already in flight (a `reserved` row newer than IN_FLIGHT_MS)? Inside the lock, so two workers cannot both say no. */
export async function inFlight(client: Queryable, connectionId: string, kind: ReadKind, now: Date): Promise<boolean> {
  const r = await client.query(
    "select 1 from analytics_reads where connection_id = $1 and kind = $2 and outcome = 'reserved' and requested_at > $3 limit 1",
    [connectionId, kind, new Date(now.getTime() - IN_FLIGHT_MS)],
  );
  return (r.rowCount ?? 0) > 0;
}

/** The estimates of this UTC month for one kind (all connections of the workspace: the cap is per workspace), `reserved` rows counted at their ceiling. */
export async function monthSpendMicroUsd(client: Queryable, workspaceId: string, kind: ReadKind, now: Date): Promise<number> {
  const r = await client.query(
    "select coalesce(sum(est_micro_usd), 0)::text as s from analytics_reads where workspace_id = $1 and kind = $2 and requested_at >= $3",
    [workspaceId, kind, startOfUtcMonth(now)],
  );
  return Number(r.rows[0].s);
}

/**
 * Reserve one platform read (design 5.3 step 3). Call inside the transaction that holds `lockState`. Refuses (nothing written) when
 * `sum of this month + ceiling` would pass the month cap, or when the day already holds `dayCalls` calls of this kind. Else inserts the `reserved` row with
 * its ceiling. The caller then writes the reservation's state change (the spent retry) and commits, and only THEN calls the platform.
 */
export async function reserveRead(
  client: Queryable,
  a: { workspaceId: string; connectionId: string; kind: ReadKind; mode: ReadMode; asked: number; ceilingMicroUsd: number; priceBasis: string | null; caps: Caps; now: Date },
): Promise<Reservation> {
  if (a.caps.monthMicroUsd !== null && a.ceilingMicroUsd > 0) {
    const spent = await monthSpendMicroUsd(client, a.workspaceId, a.kind, a.now);
    if (spent + a.ceilingMicroUsd > a.caps.monthMicroUsd) return { refused: true, why: "cap_month" };
  }
  if (a.caps.dayCalls !== null) {
    const r = await client.query("select count(*)::int as n from analytics_reads where workspace_id = $1 and kind = $2 and requested_at >= $3 and mode = any($4::text[])", [
      a.workspaceId, a.kind, startOfUtcDay(a.now), [...modesOfNetwork(a.mode)],
    ]);
    if (Number(r.rows[0].n) >= a.caps.dayCalls) return { refused: true, why: "cap_day" };
  }
  const ins = await client.query(
    `insert into analytics_reads (workspace_id, connection_id, kind, mode, requested_at, outcome, asked, est_micro_usd, price_basis)
     values ($1, $2, $3, $4, $5, 'reserved', $6, $7, $8) returning id`,
    [a.workspaceId, a.connectionId, a.kind, a.mode, a.now, a.asked, a.ceilingMicroUsd, a.ceilingMicroUsd > 0 ? a.priceBasis : null],
  );
  return { refused: false, ledgerId: ins.rows[0].id as string };
}

/** One finished platform call, as the ledger keeps it (R11: the closed word and the status number, never the platform's text). */
export type SettledCall = { outcome: ReadOutcome; httpStatus: number | null; asked: number; returned: number; estMicroUsd: number };

/**
 * Turn the reserved row into the first call's outcome and add one row per further call (the Bluesky reader may make several calls in one tick when it
 * halves a bad batch). `finished` is when the answers arrived. Every call but the first is a row of its own with the SAME `requested_at` as the reservation.
 * No call at all (nothing could be sent): the reserved row is removed, because nothing was asked.
 */
export async function settleCalls(
  client: Queryable,
  a: { workspaceId: string; connectionId: string; ledgerId: string; kind: ReadKind; mode: ReadMode; requestedAt: Date; finished: Date; calls: readonly SettledCall[]; priceBasis: string | null },
): Promise<void> {
  if (a.calls.length === 0) {
    await client.query("delete from analytics_reads where id = $1 and workspace_id = $2 and outcome = 'reserved'", [a.ledgerId, a.workspaceId]);
    return;
  }
  const [first, ...rest] = a.calls;
  await client.query(
    `update analytics_reads set outcome = $3, http_status = $4, asked = $5, returned = $6, est_micro_usd = $7, price_basis = $8, finished_at = $9
      where id = $1 and workspace_id = $2`,
    [a.ledgerId, a.workspaceId, first.outcome, first.httpStatus, first.asked, first.returned, first.estMicroUsd, first.estMicroUsd > 0 ? a.priceBasis : null, a.finished],
  );
  for (const c of rest) {
    await client.query(
      `insert into analytics_reads (workspace_id, connection_id, kind, mode, requested_at, finished_at, outcome, http_status, asked, returned, est_micro_usd, price_basis)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [a.workspaceId, a.connectionId, a.kind, a.mode, a.requestedAt, a.finished, c.outcome, c.httpStatus, c.asked, c.returned, c.estMicroUsd, c.estMicroUsd > 0 ? a.priceBasis : null],
    );
  }
}

