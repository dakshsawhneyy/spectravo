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
});
