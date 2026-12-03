import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { startWorker, type WorkerProcess } from "@/test-support/worker-process";

// BREAK-IT tests that need REAL worker processes against a real Postgres:
//   1. kill -9 the worker in the middle of a publish, start a new one, let it sweep
//   5. two real workers racing the same due posts
//   + a normal `docker stop` (SIGTERM) in the middle of a publish (Linux only: Windows has no signals)
// None of them may double-post or lose a post. Skipped when TEST_DATABASE_URL is not set (CI sets it).
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("break-it with real worker processes (Postgres + fake Bluesky)", () => {
  let p: Pipeline;
  const running: WorkerProcess[] = [];

  beforeAll(async () => {
    delete process.env.DISCORD_WEBHOOK_URL;
    delete process.env.NTFY_TOPIC;
    p = await setupPipeline();
  }, 60_000);
  afterEach(async () => {
    while (running.length) await running.pop()!.kill9();
    p.fake.createRecordBehavior = "ok";
    p.fake.createRecordDelayMs = 0;
  });
  afterAll(async () => {
    await p?.cleanup();
  }, 60_000);

  const worker = () => {
    const w = startWorker({
      DATABASE_URL: url,
      ENCRYPTION_KEY_VERSION: "1",
      BLUESKY_SERVICE_URL: p.fake.url,
    });
    running.push(w);
    return w;
  };
  /** How many createRecord requests the fake Bluesky received for this exact text. */
  const sent = (text: string) =>
    p.fake.requests.filter((r) => r.path.startsWith("/xrpc/com.atproto.repo.createRecord") && (r.body as { record?: { text?: string } })?.record?.text === text).length;
  const stored = (text: string) => [...p.fake.records.values()].filter((t) => t === text).length;
  const until = async (what: string, fn: () => Promise<boolean> | boolean, timeoutMs = 45_000) => {
    const t0 = Date.now();
    while (!(await fn())) {
      if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for: ${what}`);
      await new Promise((r) => setTimeout(r, 200));
    }
  };

  describe("BREAK-IT 1: kill -9 the worker mid-publish, restart it, let it sweep", () => {
    it("the post HAD reached Bluesky: the new worker finds it by its key and links it; nothing is sent twice", async () => {
      const text = `kill -9, post arrived ${randomUUID()}`;
      const { variantId } = await p.scheduled(text, -1000);
      p.fake.createRecordBehavior = "store-then-hang"; // Bluesky saves it and never answers

      const w1 = worker();
      await w1.waitFor(/worker: started/);
      await until("the request reaches Bluesky", () => sent(text) === 1);
      // The evidence was written BEFORE the call: attempt 'started', variant 'publishing', the key saved.
      const [a] = await p.attempts(variantId);
      expect(a).toMatchObject({ status: "started" });
      expect(a.platform_key).toBeTruthy();
      expect((await p.variant(variantId)).status).toBe("publishing");

      await w1.kill9(); // no shutdown handler, no drain
      expect(w1.alive()).toBe(false);
      expect((await p.variant(variantId)).status).toBe("publishing"); // stuck exactly like a crash leaves it

      // Time passes (the attempt is now older than the stale limit), a new worker starts.
      p.fake.createRecordBehavior = "ok";
      await p.pool.query("update publish_attempts set started_at = now() - interval '10 minutes' where post_variant_id = $1", [variantId]);
      worker();
      await until("the post is linked as live", async () => (await p.variant(variantId)).status === "published");

      expect(sent(text)).toBe(1); // NOT re-sent
      expect(stored(text)).toBe(1);
      const attempts = await p.attempts(variantId);
      expect(attempts).toHaveLength(1);
      expect(attempts[0]).toMatchObject({ status: "succeeded" });
      expect(attempts[0].external_post_id).toContain(a.platform_key);
    }, 120_000);

    it("the post had NOT reached Bluesky: the new worker proves it is absent, then sends it ONCE more; exactly one post exists", async () => {
      const text = `kill -9, post never arrived ${randomUUID()}`;
      const { variantId } = await p.scheduled(text, -1000);
      p.fake.createRecordBehavior = "hang"; // the request arrives, nothing is saved, no answer

      const w1 = worker();
      await w1.waitFor(/worker: started/);
      await until("the request reaches Bluesky", () => sent(text) === 1);
      await w1.kill9();
      expect(stored(text)).toBe(0);

      p.fake.createRecordBehavior = "ok";
      await p.pool.query("update publish_attempts set started_at = now() - interval '10 minutes' where post_variant_id = $1", [variantId]);
      worker();
      // The resolver proves "absent" and schedules ONE retry (not sent immediately: it waits out the 1 min backoff) ...
      await until("a retry is scheduled", async () => {
        const v = await p.variant(variantId);
        return v.status === "scheduled" && v.retry_at !== null;
      });
      expect(sent(text)).toBe(1);
      await p.setRetryDue(variantId, -1000); // ... time passes ...
      await until("the retry went out", async () => (await p.variant(variantId)).status === "published");

      expect(sent(text)).toBe(2); // the first never arrived, the second did
      expect(stored(text)).toBe(1); // ONE post on the platform
      const attempts = await p.attempts(variantId);
      expect(attempts.map((a) => a.status)).toEqual(["failed", "succeeded"]);
      expect(attempts[0].error_code).toBe("not_found_after_unknown");
    }, 120_000);

    it.skipIf(process.platform === "win32")("a normal stop (SIGTERM, what `docker stop` sends) in the middle of a publish: the worker finishes the post, then exits cleanly", async () => {
      const text = `sigterm mid publish ${randomUUID()}`;
      const { variantId } = await p.scheduled(text, -1000);
      p.fake.createRecordDelayMs = 3000;
      const w = worker();
      await w.waitFor(/worker: started/);
      await until("the request reaches Bluesky", () => sent(text) === 1);
      const stopping = w.stop();
      await stopping;
      expect((await p.variant(variantId)).status).toBe("published");
      expect(sent(text)).toBe(1);
      expect(w.output()).toMatch(/SIGTERM received/);
    }, 120_000);
  });

  describe("BREAK-IT 5: two real workers race the same due posts", () => {
    it("12 posts due at once (6 with a queue job, 6 found only by the sweeper): every one goes out exactly once", async () => {
      const texts: string[] = [];
      const ids: string[] = [];
      const tag = randomUUID().slice(0, 8);
      for (let i = 0; i < 6; i++) {
        // "Post now": variant due now + an immediate pg-boss job, so the job AND two sweepers all want it
        const text = `race-${tag}-job-${i}`;
        const r = await p.postNow({ workspaceId: p.workspaceId, userId: p.userId, connectionId: p.connectionId, clientRequestId: randomUUID(), text });
        if (!r.ok) throw new Error(r.message);
        const v = await p.pool.query("select id from post_variants where post_id = $1", [r.postId]);
        texts.push(text);
        ids.push(v.rows[0].id);
      }
      for (let i = 0; i < 6; i++) {
        const text = `race-${tag}-sweep-${i}`;
        texts.push(text);
        ids.push((await p.scheduled(text, -1000)).variantId); // its job is 2 hours away: only the sweeper can find it
      }
      p.fake.createRecordDelayMs = 150; // widen the window in which both workers hold the same post

      const [a, b] = [worker(), worker()];
      await Promise.all([a.waitFor(/worker: started/), b.waitFor(/worker: started/)]);
      await until("all 12 are live", async () => {
        const r = await p.pool.query("select count(*)::int n from post_variants where id = any($1) and status = 'published'", [ids]);
        return r.rows[0].n === 12;
      }, 90_000);
      await new Promise((r) => setTimeout(r, 3000)); // let any late duplicate show itself

      for (const t of texts) {
        expect(sent(t), `requests for "${t}"`).toBe(1);
        expect(stored(t), `records for "${t}"`).toBe(1);
      }
      for (const id of ids) expect(await p.attempts(id)).toHaveLength(1);
      expect(a.alive() && b.alive()).toBe(true);
      // Proof that the race really happened (not asserted: it depends on timing): how often a worker found the post already claimed.
      const collisions = (a.output() + b.output()).match(/already claimed or not due/g)?.length ?? 0;
      process.stderr.write(`[break-it 5] two workers collided on the same post ${collisions} time(s); every post still went out exactly once\n`);
    }, 150_000);
  });
});
