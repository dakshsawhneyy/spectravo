// M5a A6, design section 10 rows 6 and 9, WHOLE STACK: real Postgres, REAL worker processes (real pg-boss queue, resolver, alert loop), FakeLinkedIn over
// HTTP, a fake Discord endpoint the workers really deliver to. The existing tests of these rows call the worker's functions in the test process
// (linkedin-never-twice.int.test.ts, check-needed.int.test.ts, resolve-unknown-guard.int.test.ts); the one real-process break-it suite
// (breakit.int.test.ts) is Bluesky only. Here the process that sends is a separate OS process, killed with kill -9 and started again.
//   row 6: LinkedIn loses the answer -> `unknown`, FakeLinkedIn counts exactly 1 POST however many workers start, the `check_needed` alert is
//          written at 5 minutes (not at 4 min 35 s) and delivered once;
//   row 9: the worker is killed in the middle of the call -> `started` -> `unknown` (interrupted), never sent again; double job delivery plus
//          two sweepers plus two workers = one claim.
// Skipped when TEST_DATABASE_URL is not set (CI sets it). Nothing reaches LinkedIn: FakeLinkedIn is on 127.0.0.1.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { setupStack, type Stack } from "@/test-support/linkedin-stack";
import type { PostBehavior } from "@/test-support/fake-linkedin";
import { PUBLISH_QUEUE } from "@/lib/queue";

const url = process.env.TEST_DATABASE_URL;
// The design number (section 6b: the person is asked after 5 minutes), written out on purpose: a test that imports the constant would move with it.
const GATE = 5 * 60_000;

describe.skipIf(!url)("A6 rows 6 and 9: a lost LinkedIn answer and a killed worker, through real worker processes (Postgres + pg-boss + FakeLinkedIn)", () => {
  let s: Stack;
  beforeAll(async () => {
    s = await setupStack();
  }, 90_000);
  afterAll(async () => {
    await s?.cleanup();
  }, 90_000);
  // a test that fails half way must not leave its workers running into the next one
  afterEach(async () => {
    await s?.killWorkers();
  }, 60_000);

  const lastAttempt = async (variantId: string) => (await s.p.attempts(variantId)).at(-1)!;
  const checkNeeded = async (variantId: string) => (await s.p.alertRows(variantId)).filter((a) => a.kind === "check_needed");
  /** What the workers delivered for this post that is the check_needed message (the 1-hour `unknown_stuck` alert quotes the same post and is a different message). */
  const checkMessages = (text: string) => s.delivered(text).filter((m) => JSON.stringify(m.body).includes("did not confirm your post"));
  const started = async (w: ReturnType<Stack["worker"]>) => w.waitFor(/worker: started/);

  const LOST: Array<[string, PostBehavior]> = [
    ["the answer is cut after the post was stored (store-then-drop)", "store-then-drop"],
    ["a 500 after the post was stored (store-then-500)", "store-then-500"],
    ["a 409 after the post was stored (store-then-409)", "store-then-409"],
    ["201 with no x-restli-id header", "created-without-id"],
  ];
  for (const [label, behavior] of LOST) {
    it(`row 6: ${label}: unknown, exactly 1 POST through three worker restarts, no alert at 4 min 35 s, ONE check_needed from 5 min delivered once, nothing sent again`, async () => {
      const text = `A6 row 6 ${typeof behavior === "string" ? behavior : "x"} ${s.tag()}`;
      const { variantId } = await s.postNow(text);
      const before = s.li.postCount;
      s.li.postQueue.push(behavior);

      // 1. a worker picks the job from the real queue, calls LinkedIn once, and does not get a usable answer
      const w1 = s.worker();
      await started(w1);
      await s.until("the attempt is unknown", async () => (await s.p.attempts(variantId)).at(-1)?.status === "unknown");
      expect(s.li.postCount - before).toBe(1);
      const a = await lastAttempt(variantId);
      expect(a.status).toBe("unknown");
      expect((await s.p.variant(variantId)).status).toBe("publishing"); // "not sure yet": never failed, never scheduled again
      expect((await s.p.variant(variantId)).retry_at).toBeNull();
      await w1.kill9();

      // 2. 4 min 35 s after the answer was lost a new worker starts (25 s of room: the process needs a few seconds to boot before its first round, the
      // gate to the second is covered to the second at function level in check-needed.int.test.ts). Its first resolver and alert rounds run at once: no alert.
      await s.age(a.id as string, GATE - 25_000);
      const w2 = s.worker();
      await started(w2);
      await s.sleep(4000);
      expect(await checkNeeded(variantId)).toHaveLength(0);
      expect(s.delivered(text)).toHaveLength(0);
      await w2.kill9();

      // 3. 5 min 1 s: exactly ONE check_needed, built and delivered by the worker
      await s.age(a.id as string, GATE + 1000);
      const w3 = s.worker();
      await started(w3);
      // wait until the worker has also written `sent` (a kill -9 between the delivery and that write would, by design, deliver the alert a second time:
      // at-least-once, the same rule as every alert since M3)
      await s.until("the check_needed alert is delivered and marked sent", async () => {
        const rows = await checkNeeded(variantId);
        return checkMessages(text).length >= 1 && rows.length >= 1 && rows.every((a) => a.status === "sent");
      }, 60_000);
      await w3.kill9();
      expect(await checkNeeded(variantId)).toHaveLength(1);
      const msg = JSON.stringify(checkMessages(text)[0].body);
      expect(msg).toContain("did not confirm your post; please check");
      for (const secret of [s.token, s.li.clientSecret, s.alerts.secretToken]) expect(msg).not.toContain(secret);

      // 4. more workers, more rounds, a much older attempt: still one alert, still exactly 1 POST, still unknown
      await s.age(a.id as string, 3 * 86_400_000);
      const w4 = s.worker();
      const w5 = s.worker();
      await Promise.all([started(w4), started(w5)]);
      await s.sleep(5000);
      await s.killWorkers();
      expect(s.li.postCount - before).toBe(1); // THE rule
      expect(s.posts(text)).toBeLessThanOrEqual(1);
      expect(await s.p.attempts(variantId)).toHaveLength(1);
      expect((await lastAttempt(variantId)).status).toBe("unknown");
      expect((await s.p.variant(variantId)).status).toBe("publishing");
      expect(await checkNeeded(variantId)).toHaveLength(1);
      expect(checkMessages(text)).toHaveLength(1); // the other message that may exist by now is the 1-hour `unknown_stuck` (the attempt was made 3 days old): same post, different alert
      expect(await s.alertKinds(variantId)).not.toContain("failed");
      expect((await s.alertKinds(variantId)).every((k) => k === "check_needed" || k === "unknown_stuck")).toBe(true); // nothing else was ever said about it
    }, 240_000);
  }

  for (const [label, behavior, stored] of [
    ["the post never reached LinkedIn (hang)", "hang", 0],
    ["LinkedIn stored the post and never answered (store-then-hang)", "store-then-hang", 1],
  ] as Array<[string, PostBehavior, number]>) {
    it(`row 9: worker killed (kill -9) in the middle of the call, ${label}: started -> unknown (interrupted), never sent again, whatever worker starts later`, async () => {
      const text = `A6 row 9 ${typeof behavior === "string" ? behavior : "x"} ${s.tag()}`;
      const { variantId } = await s.postNow(text);
      const before = s.li.postCount;
      s.li.postQueue.push(behavior);

      const w1 = s.worker();
      await started(w1);
      await s.until("the request reaches LinkedIn", () => s.li.postCount - before === 1);
      // the evidence was written BEFORE the call: attempt `started`, variant `publishing`
      const [a] = await s.p.attempts(variantId);
      expect(a).toMatchObject({ status: "started" });
      expect((await s.p.variant(variantId)).status).toBe("publishing");
      await w1.kill9(); // no shutdown handler, no drain, nothing
      expect(w1.alive()).toBe(false);
      expect((await lastAttempt(variantId)).status).toBe("started"); // stuck exactly like a crash leaves it
      expect(s.posts(text)).toBe(stored);

      // time passes (the attempt is older than the stale limit); a new worker's resolver turns it into `unknown`, it does NOT send it again
      await s.age(a.id as string, 10 * 60_000);
      const w2 = s.worker();
      await started(w2);
      await s.until("the interrupted attempt is unknown", async () => (await lastAttempt(variantId)).status === "unknown");
      expect((await lastAttempt(variantId)).error_code).toBe("interrupted");
      expect((await s.p.variant(variantId)).status).toBe("publishing");
      await w2.kill9();

      // worker after worker, each with its sweeper and resolver round at start, the attempt older each time: LinkedIn is never asked again
      for (const days of [1, 3]) {
        await s.age(a.id as string, days * 86_400_000);
        const w = s.worker();
        await started(w);
        await s.sleep(4000);
        await w.kill9();
      }
      expect(s.li.postCount - before).toBe(1);
      expect(s.posts(text)).toBe(stored);
      expect(await s.p.attempts(variantId)).toHaveLength(1);
      expect((await lastAttempt(variantId)).status).toBe("unknown");
      expect((await s.p.variant(variantId)).retry_at).toBeNull();
      // the person is asked (5 minutes passed long ago), once
      expect(await checkNeeded(variantId)).toHaveLength(1);
      expect(await s.alertKinds(variantId)).not.toContain("failed");
    }, 240_000);
  }

  it("row 9: double job delivery + the sweeper + two real workers at the same time: every post is claimed once and sent once", async () => {
    const tag = s.tag();
    const texts: string[] = [];
    const ids: string[] = [];
    // 3 with a queue job (and each job delivered THREE times), 3 found only by the sweepers (their job is two hours away)
    const boss = await s.p.queue.getQueueSender();
    for (let i = 0; i < 3; i++) {
      const text = `A6 row 9 race ${tag} job ${i}`;
      const { variantId } = await s.postNow(text);
      for (let k = 0; k < 2; k++) await boss.send(PUBLISH_QUEUE, { variantId });
      texts.push(text);
      ids.push(variantId);
    }
    for (let i = 0; i < 3; i++) {
      const text = `A6 row 9 race ${tag} sweep ${i}`;
      const { variantId } = await s.postDue(text, -1000);
      texts.push(text);
      ids.push(variantId);
    }
    const before = s.li.postCount;
    // every POST is answered 201 after 150 ms (a valid urn), so both workers hold the same post at the same moment
    let seq = 0;
    s.li.hook = (_n, req) =>
      req.method === "POST" && req.url.split("?")[0] === "/rest/posts"
        ? { status: 201, headers: { "x-restli-id": `urn:li:share:7${String(++seq).padStart(18, "0")}` }, delayMs: 150 }
        : undefined;
    try {
      const [a, b] = [s.worker(), s.worker()];
      await Promise.all([started(a), started(b)]);
      await s.until("all six are published", async () => {
        const r = await s.p.pool.query("select count(*)::int n from post_variants where id = any($1) and status = 'published'", [ids]);
        return r.rows[0].n === 6;
      }, 90_000);
      await s.sleep(4000); // let any late duplicate show itself
      for (const t of texts) expect(s.sentFor(t), `POSTs for "${t}"`).toBe(1);
      expect(s.li.postCount - before).toBe(6);
      for (const id of ids) expect(await s.p.attempts(id), id).toHaveLength(1);
    } finally {
      s.li.hook = null;
      await s.killWorkers();
    }
  }, 180_000);
});
