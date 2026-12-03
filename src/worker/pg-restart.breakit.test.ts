import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { exec } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { startWorker, type WorkerProcess } from "@/test-support/worker-process";

// BREAK-IT 2: restart Postgres in the middle of a scheduled window, with a REAL worker process running.
//
// This restarts the whole database server, so it can NOT run next to the other tests: it is excluded from
// `npm test` (vitest.config.mts) and run on its own with `npm run test:breakit`.
// It needs PG_RESTART_CMD: a shell command that takes the database away for several seconds and brings it
// back, for example (CI, a service container):
//     docker stop <id> && sleep 8 && docker start <id>
// Without it the test is skipped (and says so).
const url = process.env.TEST_DATABASE_URL;
const restartCmd = process.env.PG_RESTART_CMD;

describe.skipIf(!url || !restartCmd)("BREAK-IT 2: Postgres restarts during a scheduled window (real worker, real Postgres)", () => {
  let p: Pipeline;
  let w: WorkerProcess;

  beforeAll(async () => {
    delete process.env.DISCORD_WEBHOOK_URL;
    delete process.env.NTFY_TOPIC;
    p = await setupPipeline();
    w = startWorker({ DATABASE_URL: url, ENCRYPTION_KEY_VERSION: "1", BLUESKY_SERVICE_URL: p.fake.url });
    await w.waitFor(/worker: started/);
  }, 90_000);
  afterEach(() => {
    p.fake.createRecordBehavior = "ok";
    p.fake.createRecordDelayMs = 0;
  });
  afterAll(async () => {
    await w?.kill9();
    await p?.cleanup();
  }, 90_000);

  const sent = (text: string) =>
    p.fake.requests.filter((r) => r.path.startsWith("/xrpc/com.atproto.repo.createRecord") && (r.body as { record?: { text?: string } })?.record?.text === text).length;
  /** Poll, tolerating the database being down while we ask. */
  const until = async (what: string, fn: () => Promise<boolean>, timeoutMs = 120_000) => {
    const t0 = Date.now();
    for (;;) {
      try {
        if (await fn()) return;
      } catch {
        /* the database is probably still away: ask again */
      }
      if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for: ${what}`);
      await new Promise((r) => setTimeout(r, 500));
    }
  };
  const restartPostgres = () =>
    new Promise<{ from: number; to: number }>((resolve, reject) => {
      const from = Date.now();
      exec(restartCmd!, { timeout: 180_000 }, (err) => (err ? reject(err) : resolve({ from, to: Date.now() })));
    });
  const dbReady = async () => {
    await p.pool.query("select 1");
    return true;
  };

  it("a post comes due WHILE the database is away: after it returns, the worker (never restarted) publishes it exactly once", async () => {
    const text = `postgres away at the due time ${randomUUID()}`;
    const { variantId } = await p.scheduled(text, 3_600_000);
    const due = new Date(Date.now() + 6_000);
    // due in 6 s by BOTH mechanisms: the row (sweeper) and the pg-boss job
    await p.pool.query("update post_variants set scheduled_at = $2 where id = $1", [variantId, due]);
    await p.pool.query("update pgboss.job set start_after = $2 where name = $3 and data->>'variantId' = $1", [variantId, due, p.queue.PUBLISH_QUEUE]);

    const outage = await restartPostgres(); // database away for ~8 s, starting about now
    expect(outage.from).toBeLessThan(due.getTime());
    expect(outage.to).toBeGreaterThan(due.getTime()); // the due time really fell inside the outage
    expect(w.alive()).toBe(true); // the worker survived the outage

    await until("the database accepts connections again", dbReady);
    await until("the post is live", async () => (await p.variant(variantId)).status === "published");
    expect(sent(text)).toBe(1);
    expect(await p.attempts(variantId)).toHaveLength(1);
    expect((await p.attempts(variantId))[0].status).toBe("succeeded");
    expect(w.alive()).toBe(true);
    expect(w.output()).not.toMatch(/eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\./); // and still no token in its log
    // What the worker said while the database was away (evidence; messages only, no secrets are ever in them):
    const said = w.output().split("\n").filter((l) => /error|failed/i.test(l));
    process.stderr.write(`[break-it 2] worker lines mentioning errors during/after the outage (${said.length}):\n${said.slice(0, 10).join("\n")}\n`);
  }, 240_000);

  it("the database goes away WHILE Bluesky is answering: the outcome is still recorded (retry), nothing is sent twice", async () => {
    const text = `postgres away mid publish ${randomUUID()}`;
    const { variantId } = await p.scheduled(text, -1000);
    p.fake.createRecordDelayMs = 5_000; // Bluesky takes 5 s to answer, and the database leaves in the meantime
    const t0 = Date.now();
    // wait for the request to reach Bluesky: the attempt row is committed by then
    await until("the request reaches Bluesky", async () => sent(text) === 1, 60_000);
    const [attempt] = await p.attempts(variantId);
    expect(attempt.status).toBe("started");

    const outage = await restartPostgres(); // away ~8 s: Bluesky's answer (at +5 s) arrives while the database is down
    expect(outage.to - t0).toBeGreaterThan(5_000);
    await until("the database accepts connections again", dbReady);
    await until("the post is live", async () => (await p.variant(variantId)).status === "published", 60_000);

    // Settled by the worker's own write-retry, not by the 2-minute resolver path
    expect(Date.now() - t0).toBeLessThan(110_000);
    const attempts = await p.attempts(variantId);
    expect(attempts).toHaveLength(1);
    expect(attempts[0].status).toBe("succeeded");
    expect(sent(text)).toBe(1);
  }, 240_000);
});
