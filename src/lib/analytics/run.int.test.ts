import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeBluesky } from "@/test-support/fake-bluesky";
import { atUri, setupAnalyticsDb, type AnalyticsDb } from "@/test-support/analytics-db";
import { READERS, blueskyReader } from "@/worker/jobs/analytics";
import { runAnalyticsTick, type PlatformReader, type Readers } from "./run";

// S-299 R4: one tick of the analytics worker against a REAL Postgres and a FakeBluesky over real HTTP (design tests 10, 12, 13, 14, 15, 18, 19, 30).
// Nothing here reaches a real host: BLUESKY_APPVIEW_URL points at the fake before the first read, and the only reader wired is the real Bluesky one.

const url = process.env.TEST_DATABASE_URL;
const H = 3_600_000;
const NOW = new Date("2026-12-20T12:00:00Z");
const COUNTS = { likeCount: 4, replyCount: 1, repostCount: 2, quoteCount: 0 };

describe.skipIf(!url)("one analytics tick (Postgres + FakeBluesky)", () => {
  const fake = new FakeBluesky();
  let db: AnalyticsDb;
  let saved: string | undefined;
  let clock = NOW;

  beforeAll(async () => {
    await fake.start();
    saved = process.env.BLUESKY_APPVIEW_URL;
    process.env.BLUESKY_APPVIEW_URL = fake.url;
    db = await setupAnalyticsDb();
  }, 60_000);
  afterAll(async () => {
    if (saved === undefined) delete process.env.BLUESKY_APPVIEW_URL;
    else process.env.BLUESKY_APPVIEW_URL = saved;
    await db?.cleanup();
    await fake.stop();
  }, 60_000);
  beforeEach(() => {
    clock = NOW;
    fake.requests.length = 0;
    fake.publicPosts.clear();
    fake.publicProfiles.clear();
    fake.publicAccountStates.clear();
    fake.publicScript.length = 0;
    fake.publicHook = null;
    fake.publicDelayMs = 0;
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await db.cleanup(); // every test starts with no connection of an earlier test in the database: a tick reads EVERY Bluesky connection
  });

  // a tick reads EVERY connection of its platforms, and the full suite shares one database that other test files leave connections in: these tests read only their own
  const tick = (over: Partial<Parameters<typeof runAnalyticsTick>[0]> = {}) => runAnalyticsTick({ pool: db.pool, readers: READERS, now: () => clock, onlyConnections: db.connectionIds(), ...over });
  const routes = () => fake.publicRequests().map((r) => r.path.split("?")[0].replace("/xrpc/app.bsky.", ""));
  const stateOf = async (connectionId: string) => (await db.pool.query("select * from analytics_state where connection_id = $1", [connectionId])).rows[0];
  const ledger = async (connectionId: string) => (await db.pool.query("select * from analytics_reads where connection_id = $1 order by requested_at, kind, asked desc nulls last, id", [connectionId])).rows;
  const snaps = async (variantId: string) => (await db.pool.query("select * from post_metric_snapshots where post_variant_id = $1 order by read_at, slot", [variantId])).rows;

  /** a workspace with one Bluesky connection and `n` posts published 2 days ago that the fake host knows */
  async function world(n = 3, o: { known?: boolean } = {}) {
    const ws = await db.workspace();
    const conn = await db.connection(ws);
    fake.publicProfiles.set(conn.did, { followersCount: 120 });
    const variants: Array<{ id: string; address: string }> = [];
    for (let i = 0; i < n; i++) {
      const address = atUri(conn.did, `post${String(i).padStart(3, "0")}x`);
      const id = await db.published(ws, conn.id, { at: new Date(NOW.getTime() - 2 * 24 * H - i * 60_000), address });
      if (o.known !== false) fake.publicPosts.set(address, { ...COUNTS, likeCount: i + 1 });
      variants.push({ id, address });
    }
    return { ws, conn, variants };
  }

  it("`onlyConnections`: a tick that is told which connections to read touches no other (the full suite shares one database: other test files leave Bluesky connections behind)", async () => {
    const a = await world(2);
    const b = await world(2);
    const s = await tick({ onlyConnections: [a.conn.id] });
    expect(s).toMatchObject({ connections: 1, followersCalls: 1, postsCalls: 1, postsStored: 2 });
    expect(await stateOf(b.conn.id)).toBeUndefined();
    expect((await ledger(b.conn.id)).length).toBe(0);
    expect(routes()).toEqual(["actor.getProfile", "feed.getPosts"]);
    expect(await tick({ onlyConnections: [] })).toMatchObject({ connections: 0 }); // an empty list is "none", not "all"
  });

  it("a tick reads the follower count, then the due posts in batches of 25, writes the rows, and a second tick makes no call at all", async () => {
    const w = await world(30);
    const s = await tick();
    expect(s).toMatchObject({ connections: 1, followersCalls: 1, postsCalls: 2, postsStored: 30, stopped: false });
    expect(routes()).toEqual(["actor.getProfile", "feed.getPosts", "feed.getPosts"]); // followers FIRST, then posts
    const reads = (await db.pool.query("select count(*)::int as n from post_metric_snapshots where workspace_id = $1 and status = 'read' and slot = 'd1'", [w.ws.workspaceId])).rows[0].n;
    expect(reads).toBe(30);
    const first = (await snaps(w.variants[0].id))[0];
    expect(first).toMatchObject({ status: "read", slot: "d1", source: "bluesky_getposts", likes: "1", replies: "1", reposts: "2", quotes: "0", bookmarks: null, views: null });
    expect(first.read_at.getTime()).toBe(NOW.getTime());
    const acct = (await db.pool.query("select day::text as day, followers::int as followers from account_snapshots where connection_id = $1", [w.conn.id])).rows;
    expect(acct).toEqual([{ day: "2026-12-20", followers: 120 }]);
    expect((await ledger(w.conn.id)).map((r) => [r.kind, r.outcome, r.http_status, r.asked, r.returned, Number(r.est_micro_usd)])).toEqual([
      ["followers", "ok", 200, 1, 1, 0],
      ["posts", "ok", 200, 25, 25, 0],
      ["posts", "ok", 200, 5, 5, 0],
    ]);
    expect((await db.pool.query("select count(*)::int as n from analytics_reads where connection_id = $1 and outcome = 'reserved'", [w.conn.id])).rows[0].n).toBe(0);
    const st = await stateOf(w.conn.id);
    expect(st).toMatchObject({ followers_last_outcome: "ok", posts_last_outcome: "ok", followers_failures: 0, posts_failures: 0, followers_next_try_at: null, posts_next_try_at: null });
    expect(st.last_ok_at.getTime()).toBe(NOW.getTime());

    fake.requests.length = 0;
    clock = new Date(NOW.getTime() + 15 * 60_000);
    const again = await tick();
    expect(routes()).toEqual([]);
    expect(again).toMatchObject({ followersCalls: 0, postsCalls: 0 });
    expect(again.skipped).toMatchObject({ have_today: 1, nothing_due: 1 });
  });

  it("the next UTC day: one more follower row (the day's first read wins, one row a day), the posts are not read again", async () => {
    const w = await world(2);
    await tick();
    fake.publicProfiles.set(w.conn.did, { followersCount: 125 });
    clock = new Date("2026-12-21T00:10:00Z");
    await tick();
    const acct = (await db.pool.query("select day::text as day, followers::int as followers from account_snapshots where connection_id = $1 order by day", [w.conn.id])).rows;
    expect(acct).toEqual([{ day: "2026-12-20", followers: 120 }, { day: "2026-12-21", followers: 125 }]);
    expect(routes().filter((r) => r === "feed.getPosts")).toHaveLength(1);
  });

  it("a post the host does not return is `not_returned` (its neighbours are read); the slot is tried once more after 24 h and closed by a second one; an earlier good read is kept", async () => {
    const w = await world(2);
    fake.publicPosts.delete(w.variants[1].address);
    await tick();
    expect((await snaps(w.variants[1].id)).map((r) => [r.slot, r.status, r.likes])).toEqual([["d1", "not_returned", null]]);
    expect((await snaps(w.variants[0].id)).map((r) => r.status)).toEqual(["read"]);
    fake.requests.length = 0;
    clock = new Date(NOW.getTime() + 23 * H);
    await tick();
    expect(routes().filter((r) => r === "feed.getPosts")).toHaveLength(0); // not before 24 h
    clock = new Date(NOW.getTime() + 25 * H);
    await tick();
    expect((await snaps(w.variants[1].id)).map((r) => r.status)).toEqual(["not_returned", "not_returned"]);
    fake.requests.length = 0;
    clock = new Date(NOW.getTime() + 60 * H);
    await tick();
    expect(routes().filter((r) => r === "feed.getPosts")).toHaveLength(0); // the slot is CLOSED
  });

  it("a stored address that fails the strict rule is never sent and never stops the others (`no link`)", async () => {
    const w = await world(2);
    await db.published(w.ws, w.conn.id, { at: new Date(NOW.getTime() - 3 * 24 * H), address: `at://${w.conn.did}/app.bsky.feed.post/not!valid` });
    await db.published(w.ws, w.conn.id, { at: new Date(NOW.getTime() - 3 * 24 * H), address: null });
    await tick();
    const asked = fake.publicRequests("getPosts").flatMap((r) => new URL(r.path, "http://x").searchParams.getAll("uris"));
    expect(asked).toHaveLength(2);
    expect(asked.every((u) => !u.includes("not!valid"))).toBe(true);
    expect((await ledger(w.conn.id)).filter((r) => r.kind === "posts")).toHaveLength(1);
  });

  describe("the Bluesky account states (design 2.1a, test 28)", () => {
    it("a deactivated account: the profile read says so, NO getPosts call in that tick or the later ticks of the day, no not_returned row, no slot closed; the next day it is read again", async () => {
      const w = await world(2);
      fake.publicAccountStates.set(w.conn.did, "deactivated");
      await tick();
      clock = new Date(NOW.getTime() + 3 * H);
      await tick();
      expect(routes()).toEqual(["actor.getProfile"]);
      expect((await ledger(w.conn.id)).map((r) => [r.kind, r.outcome, r.http_status])).toEqual([["followers", "account_deactivated", 400]]);
      expect((await db.pool.query("select count(*)::int as n from post_metric_snapshots where workspace_id = $1", [w.ws.workspaceId])).rows[0].n).toBe(0);
      const st = await stateOf(w.conn.id);
      expect(st.followers_last_outcome).toBe("account_deactivated");
      expect(st.followers_next_try_at.toISOString()).toBe("2026-12-21T00:00:00.000Z");
      fake.publicAccountStates.delete(w.conn.did);
      clock = new Date("2026-12-21T00:05:00Z");
      await tick();
      expect((await snaps(w.variants[0].id)).map((r) => r.status)).toEqual(["read"]);
    });

    it("a 5xx on the next day's profile read does not lift the skip (the latest DECISIVE answer is read from the ledger): still no getPosts", async () => {
      const w = await world(1);
      fake.publicAccountStates.set(w.conn.did, "takedown");
      await tick();
      fake.publicAccountStates.delete(w.conn.did);
      fake.publicScript.push({ status: 503, body: {}, route: "getProfile" });
      clock = new Date("2026-12-21T00:05:00Z");
      await tick();
      expect(routes()).toEqual(["actor.getProfile", "actor.getProfile"]);
      expect((await ledger(w.conn.id)).map((r) => r.outcome)).toEqual(["account_suspended", "server_error"]);
    });
  });

  describe("what a connection is NOT read at all", () => {
    it("LinkedIn and X connections (and their posts) make ZERO calls and leave no state row; a Bluesky connection that is not active makes none either", async () => {
      const ws = await db.workspace();
      const li = await db.connection(ws, { platform: "linkedin" });
      const x = await db.connection(ws, { platform: "x" });
      await db.published(ws, li.id, { at: new Date(NOW.getTime() - 3 * 24 * H), address: "urn:li:share:1" });
      await db.published(ws, x.id, { at: new Date(NOW.getTime() - 3 * 24 * H), address: "123456789" });
      const expired = await db.connection(ws, { status: "expired" });
      await db.published(ws, expired.id, { at: new Date(NOW.getTime() - 3 * 24 * H), address: atUri(expired.did, "abcdefgh") });
      fake.publicProfiles.set(expired.did, { followersCount: 5 });
      const s = await tick();
      expect(routes()).toEqual([]);
      for (const c of [li, x, expired]) expect(await ledger(c.id)).toEqual([]);
      for (const c of [li, x]) expect(await stateOf(c.id)).toBeUndefined();
      expect(s.skipped).toMatchObject({ login_ended: 2 });
    });

    it("no readers at all: the tick does not even look at the database", async () => {
      const spy = vi.spyOn(db.pool, "query");
      const s = await runAnalyticsTick({ pool: db.pool, readers: {}, now: () => clock, onlyConnections: db.connectionIds() });
      expect(s).toMatchObject({ connections: 0, followersCalls: 0, postsCalls: 0 });
      expect(spy).not.toHaveBeenCalled();
    });
  });

  describe("two workers at once (design test 12, the Bluesky half)", () => {
    it("a connection with NO state row, both workers start together and the host is slow: ONE profile call, ONE posts call, no duplicate row", async () => {
      const w = await world(3);
      fake.publicDelayMs = 400;
      const [a, b] = await Promise.all([tick(), tick()]);
      expect(fake.publicRequests("getProfile")).toHaveLength(1);
      expect(fake.publicRequests("getPosts")).toHaveLength(1);
      expect(a.followersCalls + b.followersCalls).toBe(1);
      expect(a.postsCalls + b.postsCalls).toBe(1);
      expect(a.skipped.in_flight ?? 0 + (b.skipped.in_flight ?? 0)).toBeGreaterThan(0);
      const all = (await db.pool.query("select count(*)::int as n from post_metric_snapshots where workspace_id = $1", [w.ws.workspaceId])).rows[0].n;
      expect(all).toBe(3);
      expect((await ledger(w.conn.id)).map((r) => [r.kind, r.outcome])).toEqual([["followers", "ok"], ["posts", "ok"]]);
      expect((await db.pool.query("select count(*)::int as n from account_snapshots where connection_id = $1", [w.conn.id])).rows[0].n).toBe(1);
    });
  });

  describe("the retry of an armed stop is spent at RESERVATION, not by the answer (5.3a step 4)", () => {
    const arm = (connectionId: string, workspaceId: string, kind: "posts" | "followers", retryAt: Date) =>
      db.pool.query(
        `insert into analytics_state (connection_id, workspace_id, ${kind}_unreadable_streak, ${kind}_unreadable_version, ${kind}_unreadable_retry_at, ${kind}_last_outcome)
         values ($1, $2, 2, 1, $3, 'unreadable') on conflict (connection_id) do update set ${kind}_unreadable_streak = 2, ${kind}_unreadable_version = 1, ${kind}_unreadable_retry_at = $3`,
        [connectionId, workspaceId, retryAt],
      );
    const crashing = (kind: "followers" | "posts"): Readers => ({
      bluesky: { ...blueskyReader, [kind]: async () => { throw new Error("the worker died here, with a secret-looking value xyz-123"); } } as PlatformReader,
    });

    for (const kind of ["followers", "posts"] as const) {
      it(`${kind}: a crash between the reservation and the answer leaves NO retry (the next ticks do not give a second one) and one stale \`reserved\` row`, async () => {
        const w = await world(2);
        if (kind === "posts") await db.pool.query("insert into account_snapshots (workspace_id, connection_id, day, followers) values ($1, $2, '2026-12-20', 5)", [w.ws.workspaceId, w.conn.id]);
        await arm(w.conn.id, w.ws.workspaceId, kind, new Date(NOW.getTime() - H));
        // the whole connection's other kind is not asked in this test: followers armed + posts fresh are read by the real reader later
        await expect(tick({ readers: crashing(kind) })).rejects.toThrow(/analytics: 1 connection\(s\) failed/);
        const st = await stateOf(w.conn.id);
        expect(st[`${kind}_unreadable_retry_at`]).toBeNull();
        expect(st[`${kind}_unreadable_version`]).toBe(1);
        expect((await ledger(w.conn.id)).filter((r) => r.kind === kind).map((r) => r.outcome)).toEqual(["reserved"]);
        // a restarted worker 1 minute later: the call looks in flight; 11 minutes later it is a dead worker's: still NO retry, no call
        fake.requests.length = 0;
        clock = new Date(NOW.getTime() + 1 * 60_000);
        await tick();
        clock = new Date(NOW.getTime() + 11 * 60_000);
        await tick();
        expect(fake.publicRequests(kind === "followers" ? "getProfile" : "getPosts")).toHaveLength(0);
      });
    }

    it("the error text of a crashed reader never reaches the thrown message (only a code)", async () => {
      const w = await world(1);
      await expect(tick({ readers: crashing("followers") })).rejects.not.toThrow(/secret-looking/);
      void w;
    });
  });

  describe("one connection's failure never stops the others", () => {
    it("A's reader throws, B is still read; the tick then reports ONE failed connection", async () => {
      const a = await world(1);
      const b = await world(1);
      const flaky: Readers = {
        bluesky: { ...blueskyReader, followers: async (i) => { if (i.accountId === a.conn.did) throw new Error("boom"); return blueskyReader.followers(i); } },
      };
      await expect(tick({ readers: flaky })).rejects.toThrow(/1 connection\(s\) failed/);
      expect((await ledger(b.conn.id)).map((r) => r.outcome)).toEqual(["ok", "ok"]);
    });
  });

  describe("the stop flag (design 5.4, test 15)", () => {
    it("raised while the FIRST call is in flight: that call finishes and is stored, nothing more is asked, not for this connection's posts and not for the next connection", async () => {
      const a = await world(2);
      const b = await world(2);
      let stop = false;
      const stoppy: Readers = { bluesky: { ...blueskyReader, followers: async (i) => { const r = await blueskyReader.followers(i); stop = true; return r; } } };
      const s = await tick({ readers: stoppy, shouldStop: () => stop });
      expect(s).toMatchObject({ followersCalls: 1, postsCalls: 0, stopped: true });
      expect(routes()).toEqual(["actor.getProfile"]); // a was created first, so it is read first
      const lA = await ledger(a.conn.id);
      expect(lA.map((r) => [r.kind, r.outcome])).toEqual([["followers", "ok"]]); // the call in flight finished and was settled
      expect((await db.pool.query("select count(*)::int as n from account_snapshots where connection_id = $1", [a.conn.id])).rows[0].n).toBe(1);
      expect(await ledger(b.conn.id)).toEqual([]);
    });

    it("raised during a 30-post read: the first batch of 25 is stored, the second is never asked, and those 5 posts stay due for the next tick", async () => {
      const w = await world(30);
      let stop = false;
      fake.publicHook = (route) => {
        if (route === "getPosts") stop = true;
        return undefined;
      };
      const s = await tick({ shouldStop: () => stop });
      expect(s.postsCalls).toBe(1);
      expect(fake.publicRequests("getPosts")).toHaveLength(1);
      expect((await db.pool.query("select count(*)::int as n from post_metric_snapshots where workspace_id = $1", [w.ws.workspaceId])).rows[0].n).toBe(25);
      fake.publicHook = null;
      fake.requests.length = 0;
      clock = new Date(NOW.getTime() + 15 * 60_000);
      await tick();
      expect((await db.pool.query("select count(*)::int as n from post_metric_snapshots where workspace_id = $1 and status = 'read'", [w.ws.workspaceId])).rows[0].n).toBe(30);
    });

    it("raised before the tick: not one call, not one row", async () => {
      const w = await world(2);
      const s = await tick({ shouldStop: () => true });
      expect(s).toMatchObject({ stopped: true, connections: 0 });
      expect(routes()).toEqual([]);
      expect(await ledger(w.conn.id)).toEqual([]);
    });
  });

  it("the call budget of a tick is shared by the connections: with 1 call, only the first connection is asked; the second waits and is read by the next tick", async () => {
    const a = await world(1);
    const b = await world(1);
    const first = a; // connections are read in the order they were made
    const second = b;
    await tick({ callBudget: 1 });
    expect(fake.publicRequests()).toHaveLength(1);
    expect((await ledger(first.conn.id)).map((r) => r.kind)).toEqual(["followers"]);
    expect(await ledger(second.conn.id)).toEqual([]);
    clock = new Date(NOW.getTime() + 15 * 60_000);
    await tick();
    expect((await ledger(second.conn.id)).map((r) => r.kind)).toEqual(["followers", "posts"]);
  });

  it("the budget is spent by POST calls too, and a tick's first posts read is cut to what is left: with 2 calls in all, A gets its profile and ONE batch of 25, and B is not asked", async () => {
    const a = await world(30);
    const b = await world(1);
    const s = await tick({ callBudget: 2 });
    expect(s).toMatchObject({ followersCalls: 1, postsCalls: 1 });
    expect(fake.publicRequests("getPosts")).toHaveLength(1);
    expect((await db.pool.query("select count(*)::int as n from post_metric_snapshots where workspace_id = $1", [a.ws.workspaceId])).rows[0].n).toBe(25);
    expect(await ledger(b.conn.id)).toEqual([]);
  });

  it("a batch the host refuses with a 400 is halved: ONE `unreadable` row for the bad address, every other post read, both 400 calls in the ledger, and the SCHEDULE does not move (the posts line says ok)", async () => {
    const w = await world(4);
    const bad = w.variants[3].address; // the OLDEST post is asked last, so the isolating 400 is the LAST call of the tick: if it moved the schedule, the state would show it
    fake.publicHook = (route, u) => {
      if (route !== "getPosts") return undefined;
      return u.searchParams.getAll("uris").includes(bad) ? { status: 400, body: { error: "InvalidRequest", message: "bad" } } : undefined;
    };
    await tick();
    expect((await snaps(w.variants[3].id)).map((r) => [r.status, r.likes])).toEqual([["unreadable", null]]);
    for (const i of [0, 1, 2]) expect((await snaps(w.variants[i].id)).map((r) => r.status), `variant ${i}`).toEqual(["read"]);
    const st = await stateOf(w.conn.id);
    expect(st).toMatchObject({ posts_last_outcome: "ok", posts_unreadable_streak: 0, posts_unreadable_version: null, posts_failures: 0 });
    const calls = (await ledger(w.conn.id)).filter((r) => r.kind === "posts").map((r) => [r.outcome, r.http_status, r.asked]);
    expect(calls.filter(([, status]) => status === 400).length).toBeGreaterThanOrEqual(2);
    expect(calls.some(([o, , asked]) => o === "ok" && Number(asked) >= 1)).toBe(true);
  });

  it("the day's follower row: the FIRST read of a UTC day wins even when a row appeared while the call was in flight", async () => {
    const w = await world(0);
    fake.publicDelayMs = 200;
    fake.publicHook = (route) => {
      if (route === "getProfile") void db.pool.query("insert into account_snapshots (workspace_id, connection_id, day, followers, read_at) values ($1, $2, '2026-12-20', 1, now())", [w.ws.workspaceId, w.conn.id]);
      return undefined;
    };
    await tick();
    expect((await db.pool.query("select followers::int as f from account_snapshots where connection_id = $1", [w.conn.id])).rows).toEqual([{ f: 1 }]);
  });

  it("[S-279 J1] the follower ladder counts within ONE UTC day: a 5xx at 23:30 then another at 00:30 is the FIRST failure of the new day (+60 min), not the second (+300 min)", async () => {
    const w = await world(0);
    clock = new Date("2026-12-20T23:30:00Z");
    fake.publicScript.push({ status: 503, body: {}, route: "getProfile" });
    await tick();
    let st = await stateOf(w.conn.id);
    expect(st).toMatchObject({ followers_failures: 1 });
    expect(st.followers_next_try_at.toISOString()).toBe("2026-12-21T00:30:00.000Z");
    clock = new Date("2026-12-21T00:30:00Z");
    fake.publicScript.push({ status: 503, body: {}, route: "getProfile" });
    await tick();
    st = await stateOf(w.conn.id);
    expect(st).toMatchObject({ followers_failures: 1 });
    expect(st.followers_next_try_at.toISOString()).toBe("2026-12-21T01:30:00.000Z");
  });

  describe("each kind is gated alone (design 5.3 step 1: per-kind skip) and `last_outcome` is written on every answer", () => {
    it("followers answer 403 (`rejected`): the next try is the next 00:00 UTC, and the posts are still read in the SAME tick", async () => {
      const w = await world(2);
      fake.publicScript.push({ status: 403, body: { error: "Forbidden" }, route: "getProfile" });
      await tick();
      const st = await stateOf(w.conn.id);
      expect(st).toMatchObject({ followers_last_outcome: "rejected", followers_failures: 0, posts_last_outcome: "ok" });
      expect(st.followers_next_try_at.toISOString()).toBe("2026-12-21T00:00:00.000Z");
      expect((await snaps(w.variants[0].id)).map((r) => r.status)).toEqual(["read"]);
      // the 403 spends no extra call that day
      clock = new Date(NOW.getTime() + 6 * H);
      await tick();
      expect(fake.publicRequests("getProfile")).toHaveLength(1);
    });

    it("a 503 on the profile read: ladder +60 min, failures 1; a 503 on posts: ladder +15 min; each later `ok` writes `ok` and clears the failures", async () => {
      const w = await world(1);
      fake.publicScript.push({ status: 503, body: {}, route: "getProfile" }, { status: 503, body: {}, route: "getPosts" });
      await tick();
      let st = await stateOf(w.conn.id);
      expect(st).toMatchObject({ followers_last_outcome: "server_error", followers_failures: 1, posts_last_outcome: "server_error", posts_failures: 1 });
      expect(st.followers_next_try_at.toISOString()).toBe("2026-12-20T13:00:00.000Z");
      expect(st.posts_next_try_at.toISOString()).toBe("2026-12-20T12:15:00.000Z");
      clock = new Date("2026-12-20T13:00:00Z");
      await tick();
      st = await stateOf(w.conn.id);
      expect(st).toMatchObject({ followers_last_outcome: "ok", followers_failures: 0, followers_next_try_at: null, posts_last_outcome: "ok", posts_failures: 0, posts_next_try_at: null });
    });

    it("the posts stop armed does NOT block the follower read (the other kind keeps reading)", async () => {
      const w = await world(1);
      await db.pool.query("insert into analytics_state (connection_id, workspace_id, posts_unreadable_streak, posts_unreadable_version, posts_unreadable_retry_at) values ($1, $2, 3, 1, null)", [w.conn.id, w.ws.workspaceId]);
      await tick();
      expect((await ledger(w.conn.id)).find((r) => r.kind === "followers")?.outcome).toBe("ok");
      expect((await db.pool.query("select count(*)::int as n from account_snapshots where connection_id = $1", [w.conn.id])).rows[0].n).toBe(1);
    });
  });

  describe("a variant deleted while its read is in flight does not fail the settle", () => {
    /** a reader that, once the platform has answered, deletes variant `id` (committed at once, or `holdMs` later by a transaction that already holds the row) */
    const deleting = (id: string, holdMs = 0): Readers => ({
      bluesky: {
        ...blueskyReader,
        posts: async (i) => {
          const r = await blueskyReader.posts(i);
          if (holdMs === 0) {
            await db.pool.query("delete from post_variants where id = $1", [id]);
          } else {
            const c = await db.pool.connect();
            await c.query("begin");
            await c.query("delete from post_variants where id = $1", [id]);
            setTimeout(() => void c.query("commit").finally(() => c.release()), holdMs);
          }
          return r;
        },
      },
    });

    it("deleted before the settle: the others are stored, no row for it, the call is logged", async () => {
      const w = await world(3);
      await tick({ readers: deleting(w.variants[1].id) });
      expect((await snaps(w.variants[0].id)).map((r) => r.status)).toEqual(["read"]);
      expect(await snaps(w.variants[1].id)).toEqual([]);
      expect((await snaps(w.variants[2].id)).map((r) => r.status)).toEqual(["read"]);
      expect((await ledger(w.conn.id)).map((r) => r.outcome)).toEqual(["ok", "ok"]);
    });

    it("being deleted RIGHT NOW (its transaction is still open when the settle runs): the settle waits for it and then goes on, no foreign-key error", async () => {
      const w = await world(3);
      await tick({ readers: deleting(w.variants[1].id, 300) });
      expect(await snaps(w.variants[1].id)).toEqual([]);
      expect((await snaps(w.variants[0].id)).map((r) => r.status)).toEqual(["read"]);
      expect((await ledger(w.conn.id)).map((r) => r.outcome)).toEqual(["ok", "ok"]);
    });
  });

  it("two workspaces: each tick writes only into its own workspace (snapshots, ledger, state, follower rows carry the owner's workspace id)", async () => {
    const a = await world(2);
    const b = await world(2);
    await tick();
    const q = (t: string, col: string) => db.pool.query(`select distinct ${col} as w from ${t} where ${col} = any($1::uuid[])`, [[a.ws.workspaceId, b.ws.workspaceId]]);
    expect((await q("post_metric_snapshots", "workspace_id")).rows).toHaveLength(2);
    const own = await db.pool.query(
      `select count(*)::int as n from post_metric_snapshots s join post_variants v on v.id = s.post_variant_id where s.workspace_id <> v.workspace_id`,
    );
    expect(own.rows[0].n).toBe(0);
    for (const w of [a, b]) {
      expect((await db.pool.query("select count(*)::int as n from analytics_reads where workspace_id = $1 and connection_id <> $2", [w.ws.workspaceId, w.conn.id])).rows[0].n).toBe(0);
    }
  });

  it("a tick logs nothing (no console call) and stores no platform text, no token, no URL", async () => {
    const spies = (["log", "warn", "error", "info", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    const w = await world(2);
    fake.publicScript.push({ status: 503, body: { error: "SomeText", message: "platform words that must never be kept" }, route: "getPosts" });
    await tick();
    for (const sp of spies) expect(sp).not.toHaveBeenCalled();
    const dump = JSON.stringify([await ledger(w.conn.id), await stateOf(w.conn.id)]);
    expect(dump).not.toMatch(/platform words|SomeText|http:\/\/|Bearer/);
  });
});
