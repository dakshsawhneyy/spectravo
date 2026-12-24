// One analytics tick (S-299, design 5.1 to 5.4): the worker's loop body. For every connection that has a reader: followers first, then posts (for Bluesky
// that also puts the profile read before the post read, 2.1a); each kind is gated by the PURE planner (read-plan.ts), reserved in one locked transaction,
// called OUTSIDE any transaction, and settled in a second locked transaction by the PURE state function (read-state.ts).
//
// This file never calls a platform itself: the readers come in as arguments (`Readers`), like the design's `run.ts (one tick; takes the readers as arguments)`.
// So it imports no provider (rule 66, the boundary test), and a test can hand it a counting stub.
//
// What a reader of ONE platform looks like (`PlatformReader`) is declared below as plain types, copied in shape from src/providers/atproto-metrics.ts; the
// worker job (src/worker/jobs/analytics.ts) assigns the real functions to it, so a drift between the two fails the TypeScript build.
import type { Pool, PoolClient } from "pg";
import { CALLS_PER_TICK, GETPOSTS_MAX_CALLS_PER_TICK, MAX_POST_AGE_MS } from "./config";
import { inFlight, lockState, NO_CAPS, reserveRead, settleCalls, writeState, type SettledCall } from "./ledger";
import { decisiveAccountState, gateConnection, gateFollowers, gatePosts, planPostReads, type DueRead, type LedgerRow, type PlanPost } from "./read-plan";
import { applyAnswer, reserveCall, type CallType, type ConnectionState } from "./read-state";
import type { ReadKind, ReadMode, ReadOutcome, Slot, SnapshotSource, SnapshotStatus } from "./types";
import { startOfUtcDay, utcDay } from "./utc";

// ---- the port a reader must fit -----------------------------------------------------------------------------------------------------

export type CallPort = {
  kind: ReadKind;
  outcome: ReadOutcome;
  httpStatus: number | null;
  asked: number;
  returned: number;
  read: number;
  resetAt: Date | null;
  countsForState: boolean;
};
export type PostRowPort =
  | { uri: string; status: "read"; likes: number; replies: number; reposts: number; quotes: number; bookmarks: number | null; views: number | null }
  | { uri: string; status: "not_returned" }
  | { uri: string; status: "unreadable" };
export type PostsReadPort = { calls: CallPort[]; rows: PostRowPort[]; noLink: string[]; notReached: string[]; stoppedBy: ReadOutcome | null };
export type FollowersReadPort = { call: CallPort; followers: number | null };

export type PlatformReader = {
  mode: ReadMode;
  source: SnapshotSource;
  /** the strict address rule of the platform, bound to the connection's own account id (checked BEFORE batching) */
  isReadable(address: string, accountId: string): boolean;
  followers(input: { accountId: string; now: Date }): Promise<FollowersReadPort>;
  posts(input: { accountId: string; addresses: readonly string[]; maxCalls: number; now: Date; shouldStop: () => boolean }): Promise<PostsReadPort>;
};
/** platform id (`connections.platform`) -> its reader. A platform with no reader here is never touched (LinkedIn: nothing is read, design 2.3; X until Part 2). */
export type Readers = Partial<Record<string, PlatformReader>>;

export type TickDeps = {
  pool: Pool;
  readers: Readers;
  /** the clock (a test moves it); the default is the real one */
  now?: () => Date;
  /** the worker's stop flag: checked before every platform call, so a stop never waits for a queue of calls (design 5.4) */
  shouldStop?: () => boolean;
  /** at most this many platform calls in the whole tick, over every connection; what is not reached waits for the next tick (design 5.4) */
  callBudget?: number;
  /** TESTS: read only these connections (the worker passes nothing and reads them all). An empty list reads none. */
  onlyConnections?: string[];
};

export type TickSummary = {
  connections: number;
  followersCalls: number;
  postsCalls: number;
  postsStored: number;
  /** why a kind was not called, by word (the planner's `why`, or `in_flight`) */
  skipped: Record<string, number>;
  stopped: boolean;
};

type Conn = { id: string; workspaceId: string; platform: string; accountId: string; status: string; updatedAt: Date };

const bump = (m: Record<string, number>, k: string) => {
  m[k] = (m[k] ?? 0) + 1;
};

async function inTransaction<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const out = await fn(client);
    await client.query("commit");
    return out;
  } catch (err) {
    await client.query("rollback").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/** A rollback that is not an error: nothing is reserved (the gate said no). */
const NOTHING = Symbol("nothing");

export async function runAnalyticsTick(deps: TickDeps): Promise<TickSummary> {
  const now = deps.now ?? (() => new Date());
  const stop = deps.shouldStop ?? (() => false);
  const budget = { left: deps.callBudget ?? CALLS_PER_TICK };
  const summary: TickSummary = { connections: 0, followersCalls: 0, postsCalls: 0, postsStored: 0, skipped: {}, stopped: false };
  const platforms = Object.keys(deps.readers);
  if (platforms.length === 0) return summary;

  const found = await deps.pool.query(
    `select id, workspace_id, platform, external_account_id, status, updated_at from connections
      where platform = any($1::text[]) and ($2::uuid[] is null or id = any($2::uuid[])) order by created_at, id`,
    [platforms, deps.onlyConnections ?? null],
  );
  const conns: Conn[] = found.rows.map((r) => ({ id: r.id, workspaceId: r.workspace_id, platform: r.platform, accountId: r.external_account_id, status: r.status, updatedAt: r.updated_at }));
  const failures: string[] = [];

  for (const conn of conns) {
    if (stop()) {
      summary.stopped = true;
      break;
    }
    if (budget.left <= 0) break;
    const reader = deps.readers[conn.platform];
    if (!reader) continue;
    summary.connections += 1;
    try {
      await followersStep(deps, reader, conn, now, stop, budget, summary);
      if (stop()) {
        summary.stopped = true;
        break;
      }
      if (budget.left > 0) await postsStep(deps, reader, conn, now, stop, budget, summary);
    } catch (err) {
      // one connection's failure never stops the others; only the error's code and constraint are kept (a database error's detail can hold row values)
      const e = err as { code?: string; constraint?: string };
      failures.push(`${conn.platform} ${conn.id}: code ${e.code ?? "none"}${e.constraint ? ` constraint ${e.constraint}` : ""}`);
    }
  }
  if (failures.length > 0) throw new Error(`analytics: ${failures.length} connection(s) failed (${failures.join("; ")})`);
  return summary;
}

// ---- followers --------------------------------------------------------------------------------------------------------------------------

async function followersStep(deps: TickDeps, reader: PlatformReader, conn: Conn, clock: () => Date, stop: () => boolean, budget: { left: number }, summary: TickSummary): Promise<void> {
  const requestedAt = clock();
  const reserved = await inTransaction(deps.pool, async (c) => {
    const state = await lockState(c, conn.workspaceId, conn.id);
    const cg = gateConnection({ state, connection: { status: conn.status, updatedAt: conn.updatedAt }, now: requestedAt });
    if (!cg.run) return skip(summary, cg.why);
    if (await inFlight(c, conn.id, "followers", requestedAt)) return skip(summary, "in_flight");
    const today = await c.query("select 1 from account_snapshots where connection_id = $1 and day = $2", [conn.id, utcDay(requestedAt)]);
    const gate = gateFollowers({ state: state.followers, now: requestedAt, hasSnapshotToday: (today.rowCount ?? 0) > 0 });
    if (!gate.run) return skip(summary, gate.why);
    const prev = await c.query("select requested_at from analytics_reads where connection_id = $1 and kind = 'followers' order by requested_at desc limit 1", [conn.id]);
    const previousCallAt: Date | null = prev.rows[0]?.requested_at ?? null;
    // a Bluesky read costs nothing: ceiling 0 and no cap. (A reader that spends money, X in Part 2, passes its ceiling, price label and caps here; the
    // ledger's reserveRead already enforces them in this same lock, see ledger.test.ts.)
    const r = await reserveRead(c, {
      workspaceId: conn.workspaceId, connectionId: conn.id, kind: "followers", mode: reader.mode, asked: 1, ceilingMicroUsd: 0, priceBasis: null, caps: NO_CAPS, now: requestedAt,
    });
    if (r.refused) return skip(summary, r.why);
    // the ONE retry of an armed stop is spent HERE, by the reservation, in the same transaction (a crash cannot give a second one)
    await writeState(c, conn.workspaceId, conn.id, reserveCall(state, "followers", gate.mode));
    return { ledgerId: r.ledgerId, mode: gate.mode, previousCallAt };
  });
  if (reserved === NOTHING) return;

  budget.left -= 1;
  summary.followersCalls += 1;
  const result = await reader.followers({ accountId: conn.accountId, now: requestedAt });
  const answerAt = clock();
  await inTransaction(deps.pool, async (c) => {
    const state = await lockState(c, conn.workspaceId, conn.id);
    const call = result.call;
    const next = applyAnswer(state, {
      kind: "followers", outcome: call.outcome, now: answerAt, httpStatus: call.httpStatus, resetAt: call.resetAt, previousCallAt: reserved.previousCallAt, callType: reserved.mode,
    });
    await writeState(c, conn.workspaceId, conn.id, next);
    await settleCalls(c, {
      workspaceId: conn.workspaceId, connectionId: conn.id, ledgerId: reserved.ledgerId, kind: "followers", mode: reader.mode, requestedAt, finished: answerAt,
      calls: [{ outcome: call.outcome, httpStatus: call.httpStatus, asked: call.asked, returned: call.returned, estMicroUsd: 0 }], priceBasis: null,
    });
    // the day's follower row: the FIRST read of the UTC day wins, a later one is ignored (design 4.1)
    if (call.outcome === "ok" && result.followers !== null) {
      await c.query(
        `insert into account_snapshots (workspace_id, connection_id, day, followers, read_at) values ($1, $2, $3, $4, $5) on conflict (connection_id, day) do nothing`,
        [conn.workspaceId, conn.id, utcDay(answerAt), result.followers, answerAt],
      );
    }
  });
}

function skip(summary: TickSummary, why: string): typeof NOTHING {
  bump(summary.skipped, why);
  return NOTHING;
}

// ---- posts ------------------------------------------------------------------------------------------------------------------------------

type PostsReserved = { ledgerId: string; mode: CallType; reads: DueRead[] };

async function loadPlanPosts(c: PoolClient, conn: Conn, now: Date): Promise<PlanPost[]> {
  const v = await c.query(
    `select id, published_at, external_post_id from post_variants
      where workspace_id = $1 and connection_id = $2 and status = 'published' and published_at is not null and published_at > $3`,
    [conn.workspaceId, conn.id, new Date(now.getTime() - MAX_POST_AGE_MS)],
  );
  if (v.rows.length === 0) return [];
  const ids = v.rows.map((r) => r.id as string);
  const s = await c.query("select post_variant_id, slot, status, read_at from post_metric_snapshots where workspace_id = $1 and post_variant_id = any($2::uuid[])", [conn.workspaceId, ids]);
  const by = new Map<string, PlanPost["snapshots"][number][]>();
  for (const r of s.rows) {
    const list = by.get(r.post_variant_id) ?? [];
    list.push({ slot: r.slot as Slot, status: r.status as SnapshotStatus, readAt: r.read_at as Date });
    by.set(r.post_variant_id, list);
  }
  return v.rows.map((r) => ({ variantId: r.id as string, publishedAt: r.published_at as Date, address: (r.external_post_id as string | null) ?? null, snapshots: by.get(r.id) ?? [] }));
}

async function postsStep(deps: TickDeps, reader: PlatformReader, conn: Conn, clock: () => Date, stop: () => boolean, budget: { left: number }, summary: TickSummary): Promise<void> {
  const requestedAt = clock();
  const reserved = await inTransaction<PostsReserved | typeof NOTHING>(deps.pool, async (c) => {
    const state = await lockState(c, conn.workspaceId, conn.id);
    const cg = gateConnection({ state, connection: { status: conn.status, updatedAt: conn.updatedAt }, now: requestedAt });
    if (!cg.run) return skip(summary, cg.why);
    if (await inFlight(c, conn.id, "posts", requestedAt)) return skip(summary, "in_flight");

    const posts = await loadPlanPosts(c, conn, requestedAt);
    const plan = planPostReads(posts, requestedAt, (a) => reader.isReadable(a, conn.accountId));
    const profile = await c.query(
      "select outcome from analytics_reads where connection_id = $1 and kind = 'followers' and outcome = any($2::text[]) order by requested_at desc limit 1",
      [conn.id, ["ok", "account_not_found", "account_deactivated", "account_suspended"]],
    );
    const accountSkip = decisiveAccountState(profile.rows.map((r) => ({ outcome: r.outcome as ReadOutcome }))) !== null;
    const today = await c.query(
      "select requested_at, kind, outcome, asked, returned from analytics_reads where connection_id = $1 and kind = 'posts' and requested_at >= $2",
      [conn.id, startOfUtcDay(requestedAt)],
    );
    const todayPostsCalls: LedgerRow[] = today.rows.map((r) => ({ requestedAt: r.requested_at, kind: "posts", outcome: r.outcome, asked: r.asked, returned: r.returned }));
    const gate = gatePosts({ state: state.posts, now: requestedAt, due: plan.due, todayPostsCalls, accountSkip });
    if (!gate.run) return skip(summary, gate.why);

    const r = await reserveRead(c, {
      workspaceId: conn.workspaceId, connectionId: conn.id, kind: "posts", mode: reader.mode, asked: gate.reads.length, ceilingMicroUsd: 0, priceBasis: null, caps: NO_CAPS, now: requestedAt,
    });
    if (r.refused) return skip(summary, r.why);
    await writeState(c, conn.workspaceId, conn.id, reserveCall(state, "posts", gate.mode));
    return { ledgerId: r.ledgerId, mode: gate.mode, reads: gate.reads };
  });
  if (reserved === NOTHING) return;

  const byAddress = new Map<string, DueRead[]>();
  for (const d of reserved.reads) byAddress.set(d.address, [...(byAddress.get(d.address) ?? []), d]);
  const result = await reader.posts({
    accountId: conn.accountId, addresses: [...byAddress.keys()], maxCalls: Math.max(1, Math.min(GETPOSTS_MAX_CALLS_PER_TICK, budget.left)), now: requestedAt, shouldStop: stop,
  });
  budget.left -= result.calls.length;
  summary.postsCalls += result.calls.length;
  const answerAt = clock();

  await inTransaction(deps.pool, async (c) => {
    let state: ConnectionState = await lockState(c, conn.workspaceId, conn.id);
    for (const call of result.calls) {
      if (!call.countsForState) continue; // a 400 that only made the reader halve a batch: the call log keeps it, the schedule does not move
      state = applyAnswer(state, {
        kind: "posts", outcome: call.outcome, now: answerAt, httpStatus: call.httpStatus, resetAt: call.resetAt, returned: call.returned, read: call.read, callType: reserved.mode,
      });
    }
    await writeState(c, conn.workspaceId, conn.id, state);

    for (const row of result.rows) {
      for (const due of byAddress.get(row.uri) ?? []) {
        // the variant may have been deleted while the call was in flight: then there is nothing to attach the row to (a foreign key would fail the whole settle).
        // `for key share` takes the variant's row lock, so a delete that is running right now waits for this transaction (its cascade then removes our row) instead of
        // slipping in between the check and the insert.
        const common = [conn.workspaceId, due.variantId, due.slot, row.status, answerAt, reader.source];
        if (row.status === "read") {
          await c.query(
            `insert into post_metric_snapshots (workspace_id, post_variant_id, slot, status, read_at, source, likes, replies, reposts, quotes, bookmarks, views)
             select $1::uuid, $2::uuid, $3::text, $4::text, $5::timestamptz, $6::text, $7::bigint, $8::bigint, $9::bigint, $10::bigint, $11::bigint, $12::bigint where exists (select 1 from post_variants where workspace_id = $1 and id = $2 for key share)
             on conflict (post_variant_id, slot) where status = 'read' do nothing`,
            [...common, row.likes, row.replies, row.reposts, row.quotes, row.bookmarks, row.views],
          );
        } else {
          await c.query(
            `insert into post_metric_snapshots (workspace_id, post_variant_id, slot, status, read_at, source)
             select $1::uuid, $2::uuid, $3::text, $4::text, $5::timestamptz, $6::text where exists (select 1 from post_variants where workspace_id = $1::uuid and id = $2::uuid for key share)`,
            common,
          );
        }
        if (row.status === "read") summary.postsStored += 1;
      }
    }

    const calls: SettledCall[] = result.calls.map((x) => ({ outcome: x.outcome, httpStatus: x.httpStatus, asked: x.asked, returned: x.returned, estMicroUsd: 0 }));
    await settleCalls(c, { workspaceId: conn.workspaceId, connectionId: conn.id, ledgerId: reserved.ledgerId, kind: "posts", mode: reader.mode, requestedAt, finished: answerAt, calls, priceBasis: null });
  });
}
