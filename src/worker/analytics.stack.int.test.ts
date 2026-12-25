import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeBluesky } from "@/test-support/fake-bluesky";
import { atUri, setupAnalyticsDb, type AnalyticsDb } from "@/test-support/analytics-db";
import { startWorker, type WorkerProcess } from "@/test-support/worker-process";

// S-299: the REAL worker process (src/worker/index.ts) reads a fake Bluesky and writes the Analytics rows. What the unit and tick tests cannot show: that the loop is
// wired into the worker at all, that its first round starts at boot, that it reaches Bluesky only at the test host (BLUESKY_APPVIEW_URL), and that it asks for
// exactly what is due: one profile and one batch of posts, no more. Skipped when TEST_DATABASE_URL is not set (CI sets it).
const url = process.env.TEST_DATABASE_URL;
const DAY = 86_400_000;

describe.skipIf(!url)("the worker reads Bluesky for the Analytics page (real process, Postgres, fake Bluesky)", () => {
  const fake = new FakeBluesky();
  let db: AnalyticsDb;
  let w: WorkerProcess | null = null;

  beforeAll(async () => {
    delete process.env.DISCORD_WEBHOOK_URL;
    delete process.env.NTFY_TOPIC;
    await fake.start();
    db = await setupAnalyticsDb();
  }, 60_000);
  afterAll(async () => {
    await w?.kill9();
    await db?.cleanup();
    await fake.stop();
  }, 60_000);

  const until = async (what: string, fn: () => Promise<boolean> | boolean, timeoutMs = 45_000) => {
    const t0 = Date.now();
    while (!(await fn())) {
      if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for: ${what}`);
      await new Promise((r) => setTimeout(r, 200));
    }
  };

  it("at boot the worker reads the follower count and the numbers of a post that is a day old, from the fake host, once", async () => {
    const ws = await db.workspace();
    const conn = await db.connection(ws, { label: "stack.bsky.social", createdAt: new Date(Date.now() - 10 * DAY) });
    const old = atUri(conn.did, "stackold1");
    const fresh = atUri(conn.did, "stackfresh");
    const variantOld = await db.published(ws, conn.id, { at: new Date(Date.now() - 2 * DAY), address: old });
    const variantFresh = await db.published(ws, conn.id, { at: new Date(Date.now() - 2 * 3_600_000), address: fresh });
    fake.publicProfiles.set(conn.did, { followersCount: 321 });
    fake.publicPosts.set(old, { likeCount: 4, replyCount: 1, repostCount: 2, quoteCount: 0 });
    fake.publicPosts.set(fresh, { likeCount: 9, replyCount: 9, repostCount: 9, quoteCount: 9 });

    w = startWorker({ DATABASE_URL: url, ENCRYPTION_KEY_VERSION: "1", BLUESKY_APPVIEW_URL: fake.url });
    await w.waitFor(/worker: started/);
    await until("the follower count and the post numbers are stored", async () => {
      const a = await db.pool.query("select 1 from account_snapshots where connection_id = $1", [conn.id]);
      const s = await db.pool.query("select 1 from post_metric_snapshots where post_variant_id = $1", [variantOld]);
      return a.rowCount === 1 && s.rowCount === 1;
    });

    const snap = await db.pool.query("select followers from account_snapshots where connection_id = $1", [conn.id]);
    expect(Number(snap.rows[0].followers)).toBe(321);
    const m = await db.pool.query("select slot, status, likes, replies, reposts, quotes, views, source from post_metric_snapshots where post_variant_id = $1", [variantOld]);
    expect(m.rows).toEqual([{ slot: "d1", status: "read", likes: "4", replies: "1", reposts: "2", quotes: "0", views: null, source: "bluesky_getposts" }]);
    // a post of two hours is not read yet (its numbers have not settled), and its numbers never appear
    expect((await db.pool.query("select 1 from post_metric_snapshots where post_variant_id = $1", [variantFresh])).rowCount).toBe(0);

    // what the worker asked of the host: one profile, one batch with ONE address (the old post), nothing else, nothing twice
    await new Promise((r) => setTimeout(r, 1500));
    const asked = fake.requests.filter((r) => r.path.startsWith("/xrpc/app.bsky."));
    expect(asked.map((r) => r.path.split("?")[0]).sort()).toEqual(["/xrpc/app.bsky.actor.getProfile", "/xrpc/app.bsky.feed.getPosts"]);
    const posts = asked.find((r) => r.path.includes("getPosts"))!;
    expect([...new URL(posts.path, "http://x").searchParams.getAll("uris")]).toEqual([old]);
    // every call is logged in the ledger, free, with no error text
    const ledger = await db.pool.query("select kind, mode, outcome, est_micro_usd::int as est from analytics_reads where connection_id = $1 order by kind", [conn.id]);
    expect(ledger.rows).toEqual([
      { kind: "followers", mode: "bluesky", outcome: "ok", est: 0 },
      { kind: "posts", mode: "bluesky", outcome: "ok", est: 0 },
    ]);
    expect(w.output()).not.toMatch(/failed|error/i);
  }, 90_000);

  /** how often the fake host was asked about this account (its profile) and about this account's posts */
  const asks = (did: string) => ({
    profile: fake.requests.filter((r) => r.path.startsWith("/xrpc/app.bsky.actor.getProfile") && r.path.includes(encodeURIComponent(did))).length,
    posts: fake.requests.filter((r) => r.path.startsWith("/xrpc/app.bsky.feed.getPosts") && r.path.includes(encodeURIComponent(`at://${did}/`))).length,
  });

  it("a worker started by a TEST can never reach a real host: with no fake given its analytics reads go to a closed loopback port, and with the override emptied the guard refuses the real host before any lookup", async () => {
    await w?.kill9();
    const ws = await db.workspace();
    const conn = await db.connection(ws, { label: "walled.bsky.social", createdAt: new Date(Date.now() - 10 * DAY) });
    const before = fake.requests.length;
    const noFake = startWorker({ DATABASE_URL: url, ENCRYPTION_KEY_VERSION: "1" }); // a test that forgot to name a fake host
    try {
      await noFake.waitFor(/worker: started/);
      await until("the read is logged", async () => (await db.pool.query("select 1 from analytics_reads where connection_id = $1 and kind = 'followers' and outcome <> 'reserved'", [conn.id])).rowCount === 1);
    } finally {
      await noFake.kill9();
    }
    expect((await db.pool.query("select outcome from analytics_reads where connection_id = $1 and kind = 'followers'", [conn.id])).rows).toEqual([{ outcome: "unreachable" }]);
    // the override emptied (as a test that broke the wiring would): the real address is built, and the socket guard refuses it
    const ws2 = await db.workspace();
    const conn2 = await db.connection(ws2, { label: "walled2.bsky.social", createdAt: new Date(Date.now() - 10 * DAY) });
    const unwired = startWorker({ DATABASE_URL: url, ENCRYPTION_KEY_VERSION: "1", BLUESKY_APPVIEW_URL: "" });
    try {
      await unwired.waitFor(/worker: started/);
      await until("the guard refused it", () => /LOOPBACK-GUARD: refused a connection to public\.api\.bsky\.app/.test(unwired.output()), 30_000);
      await until("the read is logged", async () => (await db.pool.query("select 1 from analytics_reads where connection_id = $1 and kind = 'followers' and outcome <> 'reserved'", [conn2.id])).rowCount === 1);
    } finally {
      await unwired.kill9();
    }
    expect((await db.pool.query("select outcome from analytics_reads where connection_id = $1 and kind = 'followers'", [conn2.id])).rows).toEqual([{ outcome: "unreachable" }]);
    expect(fake.requests.length).toBe(before); // and the fake saw nothing either
  }, 120_000);

  it("TWO real workers started together: the host is asked once for each thing (the lock in the database, not luck)", async () => {
    await w?.kill9();
    const ws = await db.workspace();
    const conn = await db.connection(ws, { label: "race.bsky.social", createdAt: new Date(Date.now() - 10 * DAY) });
    const addr = atUri(conn.did, "racepost1");
    const variant = await db.published(ws, conn.id, { at: new Date(Date.now() - 2 * DAY), address: addr });
    fake.publicProfiles.set(conn.did, { followersCount: 77 });
    fake.publicPosts.set(addr, { likeCount: 1, replyCount: 0, repostCount: 0, quoteCount: 0 });
    fake.publicDelayMs = 1500; // both workers are up and asking before the first answer comes back
    const env = { DATABASE_URL: url, ENCRYPTION_KEY_VERSION: "1", NODE_ENV: "test", BLUESKY_APPVIEW_URL: fake.url };
    const a = startWorker(env);
    const b = startWorker(env);
    try {
      await Promise.all([a.waitFor(/worker: started/), b.waitFor(/worker: started/)]);
      await until("both reads are stored", async () => {
        const f = await db.pool.query("select 1 from account_snapshots where connection_id = $1", [conn.id]);
        const m = await db.pool.query("select 1 from post_metric_snapshots where post_variant_id = $1", [variant]);
        return f.rowCount === 1 && m.rowCount === 1;
      });
      await new Promise((r) => setTimeout(r, 3500)); // the slower worker has had every chance to ask again
      expect(asks(conn.did)).toEqual({ profile: 1, posts: 1 });
      const ledger = await db.pool.query("select kind, outcome from analytics_reads where connection_id = $1 order by kind", [conn.id]);
      expect(ledger.rows).toEqual([{ kind: "followers", outcome: "ok" }, { kind: "posts", outcome: "ok" }]);
    } finally {
      fake.publicDelayMs = 0;
      await a.kill9();
      await b.kill9();
    }
  }, 120_000);

  it("a worker killed (kill -9) while its call is in flight: the next worker does not ask again, the reservation is not wasted twice, and nothing is half written", async () => {
    const ws = await db.workspace();
    const conn = await db.connection(ws, { label: "crash.bsky.social", createdAt: new Date(Date.now() - 10 * DAY) });
    fake.publicProfiles.set(conn.did, { followersCount: 55 });
    fake.publicDelayMs = 30_000; // the answer never arrives in time
    const env = { DATABASE_URL: url, ENCRYPTION_KEY_VERSION: "1", NODE_ENV: "test", BLUESKY_APPVIEW_URL: fake.url };
    const first = startWorker(env);
    try {
      await first.waitFor(/worker: started/);
      await until("the profile call is in flight", () => asks(conn.did).profile === 1, 30_000);
      const mid = await db.pool.query("select outcome from analytics_reads where connection_id = $1 and kind = 'followers'", [conn.id]);
      expect(mid.rows).toEqual([{ outcome: "reserved" }]); // written and committed BEFORE the call
      await first.kill9();
    } finally {
      await first.kill9();
      fake.publicDelayMs = 0;
    }
    expect((await db.pool.query("select 1 from account_snapshots where connection_id = $1", [conn.id])).rowCount).toBe(0);
    const second = startWorker(env);
    try {
      await second.waitFor(/worker: started/);
      await new Promise((r) => setTimeout(r, 4000));
      expect(asks(conn.did).profile).toBe(1); // the reserved row is still inside its 10 minutes: no second call, no second spend
      const rows = await db.pool.query("select outcome from analytics_reads where connection_id = $1 and kind = 'followers'", [conn.id]);
      expect(rows.rows).toEqual([{ outcome: "reserved" }]);
    } finally {
      await second.kill9();
    }
  }, 120_000);

  it("[S-305 L4] a normal stop while the worker's first call is in flight (the worker's own shutdown): that call is answered and stored, no second call starts, no `reserved` row is left, the worker exits 0", async () => {
    await w?.kill9();
    const ws = await db.workspace();
    const conn = await db.connection(ws, { label: "stopper.bsky.social", createdAt: new Date(Date.now() - 10 * DAY) });
    const addr = atUri(conn.did, "stoppost1");
    const variant = await db.published(ws, conn.id, { at: new Date(Date.now() - 2 * DAY), address: addr });
    fake.publicProfiles.set(conn.did, { followersCount: 55 });
    fake.publicPosts.set(addr, { likeCount: 2, replyCount: 0, repostCount: 0, quoteCount: 0 });
    fake.publicDelayMs = 2500; // the profile answer takes 2.5 s: the stop lands while it is in flight
    const sw = startWorker({ DATABASE_URL: url, ENCRYPTION_KEY_VERSION: "1", NODE_ENV: "test", BLUESKY_APPVIEW_URL: fake.url });
    let code: number | null = -1;
    try {
      await sw.waitFor(/worker: started/);
      await until("the profile call is in flight", () => asks(conn.did).profile === 1);
      const inFlight = await db.pool.query("select 1 from analytics_reads where connection_id = $1 and outcome = 'reserved'", [conn.id]);
      expect(inFlight.rowCount).toBe(1); // the reservation was committed BEFORE the call went out
      code = await sw.shutdown();
    } finally {
      fake.publicDelayMs = 0;
      await sw.kill9();
    }
    expect(code).toBe(0);
    expect(sw.output()).toContain("finishing current jobs");
    // the call in flight finished and was stored: the follower count is there, its ledger row is settled
    const snap = await db.pool.query("select followers from account_snapshots where connection_id = $1", [conn.id]);
    expect(snap.rows.map((r) => Number(r.followers))).toEqual([55]);
    const ledger = await db.pool.query("select kind, outcome from analytics_reads where connection_id = $1 order by kind", [conn.id]);
    expect(ledger.rows).toEqual([{ kind: "followers", outcome: "ok" }]); // no `reserved` row, and no posts row at all
    // and no second call started: the post read (due, a day old) was never asked
    expect(asks(conn.did)).toEqual({ profile: 1, posts: 0 });
    expect((await db.pool.query("select 1 from post_metric_snapshots where post_variant_id = $1", [variant])).rowCount).toBe(0);
  }, 120_000);
});
