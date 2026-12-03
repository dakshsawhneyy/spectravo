import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import type { Provider } from "@/providers/types";

// The scheduler against a real Postgres + a fake Bluesky over real HTTP:
// sweeper (lost jobs, missed), retry/backoff, unknown handling, racing workers.
// Skipped when TEST_DATABASE_URL is not set (CI sets it).
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("scheduler: sweeper, retry, unknown, races (Postgres + fake Bluesky)", () => {
  let p: Pipeline;
  const logged: string[] = [];

  beforeAll(async () => {
    delete process.env.DISCORD_WEBHOOK_URL;
    delete process.env.NTFY_TOPIC;
    for (const m of ["log", "error", "warn", "info"] as const) {
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(" ")));
    }
    p = await setupPipeline();
  }, 60_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    await p?.cleanup();
  }, 60_000);

  const failNext = (behavior: typeof p.fake.createRecordBehavior) => (p.fake.createRecordBehavior = behavior);
  const secondsUntil = (d: Date) => (new Date(d).getTime() - Date.now()) / 1000;
  const rateLimited = { status: 429, body: { error: "RateLimitExceeded", message: "slow down" } };

  describe("the sweeper is the safety net under the queue", () => {
    it("a due post whose JOB WAS LOST still goes out (queue rows deleted), exactly once", async () => {
      const { variantId } = await p.scheduled("the job is gone", -2000);
      await p.pool.query("delete from pgboss.job where name = $1 and data->>'variantId' = $2", [p.queue.PUBLISH_QUEUE, variantId]);
      expect(await p.jobs(variantId)).toHaveLength(0);
      const before = p.createRecordCount();
      await p.sweep.sweepDue();
      await p.sweep.sweepDue();
      expect(p.createRecordCount() - before).toBe(1);
      expect((await p.variant(variantId)).status).toBe("published");
      expect(await p.attempts(variantId)).toHaveLength(1);
    });

    it("a post that is not due yet is left alone", async () => {
      const { variantId } = await p.scheduled("tomorrow", 3_600_000);
      const before = p.createRecordCount();
      const s = await p.sweep.sweepDue();
      expect(s.due).toBeGreaterThanOrEqual(0);
      expect(p.createRecordCount() - before).toBe(0);
      expect((await p.variant(variantId)).status).toBe("scheduled");
    });

    it("MISSED: due 20 minutes ago (worker was down) is NOT posted late: status 'missed', nothing sent, no attempt", async () => {
      const { variantId } = await p.scheduled("too late", -20 * 60_000);
      const before = p.createRecordCount();
      expect(await p.publish.publishVariant(variantId)).toBe("skipped"); // the queue's late job: refused by the claim itself
      await p.sweep.sweepDue();
      await p.sweep.sweepDue();
      const v = await p.variant(variantId);
      expect(v.status).toBe("missed");
      expect(v.retry_at).toBeNull();
      expect(p.createRecordCount() - before).toBe(0);
      expect(await p.attempts(variantId)).toHaveLength(0);
    });

    it("the grace window edge: 14 minutes late still goes out, 16 minutes late is missed", async () => {
      const ok = await p.scheduled("a bit late", -14 * 60_000);
      const late = await p.scheduled("too late", -16 * 60_000);
      await p.sweep.sweepDue();
      expect((await p.variant(ok.variantId)).status).toBe("published");
      expect((await p.variant(late.variantId)).status).toBe("missed");
    });

    it("a missed post can be posted on purpose with 'Post it now' (and only then)", async () => {
      const { variantId } = await p.scheduled("missed then rescued", -30 * 60_000);
      await p.sweep.sweepDue();
      expect((await p.variant(variantId)).status).toBe("missed");
      const r = await p.schedule.rescheduleVariant({ workspaceId: p.workspaceId, variantId, at: { kind: "now" } });
      expect(r).toMatchObject({ ok: true });
      const before = p.createRecordCount();
      await p.sweep.sweepDue();
      expect(p.createRecordCount() - before).toBe(1);
      expect((await p.variant(variantId)).status).toBe("published");
    });
  });

  describe("retry with backoff: only after a PROVEN not-posted failure", () => {
    it("429 -> retried after the backoff (not before), as a NEW attempt with the SAME key (sticky per post); the user's scheduled time is untouched", async () => {
      const { variantId } = await p.scheduled("rate limited once", -1000);
      const scheduledAt = new Date((await p.variant(variantId)).scheduled_at).getTime();
      failNext(rateLimited);
      await p.publish.publishVariant(variantId);
      failNext("ok");

      let v = await p.variant(variantId);
      expect(v.status).toBe("scheduled");
      expect(secondsUntil(v.retry_at)).toBeGreaterThan(50);
      expect(secondsUntil(v.retry_at)).toBeLessThan(70); // 1 minute after attempt 1
      expect(new Date(v.scheduled_at).getTime()).toBe(scheduledAt);
      let [a1] = await p.attempts(variantId);
      expect(a1).toMatchObject({ status: "failed", error_code: "rate_limited" });

      const before = p.createRecordCount();
      await p.sweep.sweepDue(); // too early: nothing happens
      expect(p.createRecordCount() - before).toBe(0);

      await p.setRetryDue(variantId, -1000);
      await p.sweep.sweepDue();
      v = await p.variant(variantId);
      expect(v.status).toBe("published");
      expect(v.retry_at).toBeNull();
      const attempts = await p.attempts(variantId);
      expect(attempts).toHaveLength(2);
      [a1] = attempts;
      expect(attempts[1].idempotency_key).toBe(`${variantId}:2`);
      expect(attempts[1].platform_key).toBe(a1.platform_key);
      expect(attempts[1].status).toBe("succeeded");
      expect(p.createRecordCount() - before).toBe(1); // the retry; the first one was refused by the platform
    });

    it("keeps failing: 4 attempts at 1 / 5 / 15 minute waits, then FAILED for good (one failed alert, no 5th try)", async () => {
      process.env.DISCORD_WEBHOOK_URL = "http://127.0.0.1:9/api/webhooks/1/x"; // any valid channel: we only look at the rows
      try {
        const { variantId } = await p.scheduled("always limited", -1000);
        failNext(rateLimited);
        const waits: number[] = [];
        for (let n = 1; n <= 4; n++) {
          await p.sweep.sweepDue();
          const v = await p.variant(variantId);
          if (n < 4) {
            expect(v.status).toBe("scheduled");
            waits.push(Math.round(secondsUntil(v.retry_at) / 60));
            await p.setRetryDue(variantId, -1000);
          }
        }
        failNext("ok");
        expect(waits).toEqual([1, 5, 15]);
        const v = await p.variant(variantId);
        expect(v.status).toBe("failed");
        expect(v.retry_at).toBeNull();
        expect((await p.attempts(variantId)).map((a) => a.status)).toEqual(["failed", "failed", "failed", "failed"]);
        const alerts = await p.alertRows(variantId);
        expect(alerts.map((a) => a.kind)).toEqual(["failed"]); // ONE alert, only at the end
        const before = p.createRecordCount();
        await p.sweep.sweepDue();
        await p.sweep.sweepDue();
        expect(p.createRecordCount() - before).toBe(0); // no fifth attempt
      } finally {
        delete process.env.DISCORD_WEBHOOK_URL;
      }
    });

    it("invalid content (400) is NEVER retried: failed at once, one attempt", async () => {
      const { variantId } = await p.scheduled("refused content", -1000);
      failNext({ status: 400, body: { error: "InvalidRequest", message: "Invalid record" } });
      await p.publish.publishVariant(variantId);
      failNext("ok");
      const v = await p.variant(variantId);
      expect(v.status).toBe("failed");
      expect(v.retry_at).toBeNull();
      const before = p.createRecordCount();
      await p.sweep.sweepDue();
      expect(p.createRecordCount() - before).toBe(0);
      expect(await p.attempts(variantId)).toHaveLength(1);
    });

    it("a rejected login (401) is NEVER retried either", async () => {
      const { variantId } = await p.scheduled("login rejected", -1000);
      failNext({ status: 401, body: { error: "AuthenticationRequired", message: "no" } });
      await p.publish.publishVariant(variantId);
      failNext("ok");
      expect((await p.variant(variantId)).status).toBe("failed");
      expect(await p.attempts(variantId)).toHaveLength(1);
    });

    it("a retry that waited longer than the grace window becomes MISSED instead of firing late", async () => {
      const { variantId } = await p.scheduled("retry too late", -1000);
      failNext(rateLimited);
      await p.publish.publishVariant(variantId);
      failNext("ok");
      await p.setRetryDue(variantId, -20 * 60_000); // the worker was down for 20 minutes during the wait
      const before = p.createRecordCount();
      await p.sweep.sweepDue();
      expect((await p.variant(variantId)).status).toBe("missed");
      expect(p.createRecordCount() - before).toBe(0);
    });

    it("a deliberate reschedule after a failure gets a FRESH retry budget", async () => {
      const { variantId } = await p.scheduled("try again later", -1000);
      failNext(rateLimited);
      for (let n = 1; n <= 4; n++) {
        await p.sweep.sweepDue();
        if (n < 4) await p.setRetryDue(variantId, -1000);
      }
      expect((await p.variant(variantId)).status).toBe("failed");
      await p.schedule.rescheduleVariant({ workspaceId: p.workspaceId, variantId, at: { kind: "now" } });
      await p.sweep.sweepDue(); // attempt 5, rate limited again
      failNext("ok");
      const v = await p.variant(variantId);
      expect(v.status).toBe("scheduled"); // retried, not failed: the budget counts from the reschedule
      expect(v.attempts_at_schedule).toBe(4);
      expect(await p.attempts(variantId)).toHaveLength(5);
    });
  });

  describe("BREAK-IT 6: a platform timeout is 'unknown', resolved by getStatus, never blindly re-sent", () => {
    it("REAL 12 s timeout, the platform stored the post: no re-send, ever; the resolver finds it and links it", async () => {
      const { variantId } = await p.scheduled("timed out but saved", -1000);
      failNext("store-then-hang");
      const before = p.createRecordCount();
      const t0 = Date.now();
      await p.publish.publishVariant(variantId);
      failNext("ok");
      expect(Date.now() - t0).toBeGreaterThan(11_000); // it really waited for the 12 s limit
      let [a] = await p.attempts(variantId);
      expect(a.status).toBe("unknown");
      expect((await p.variant(variantId)).status).toBe("publishing"); // not failed, not scheduled: nobody may re-send

      // the sweeper (and the late queue job) come by several times: they must not touch it
      await p.sweep.sweepDue();
      await p.sweep.sweepDue();
      expect(await p.publish.publishVariant(variantId)).toBe("skipped");
      expect(p.createRecordCount() - before).toBe(1);

      const summary = await p.resolve.resolveUnknownAttempts();
      expect(summary.succeeded).toBeGreaterThanOrEqual(1);
      [a] = await p.attempts(variantId);
      expect(a.status).toBe("succeeded");
      expect((await p.variant(variantId)).status).toBe("published");
      expect(p.createRecordCount() - before).toBe(1); // ONE request in total, for the whole story
      expect(await p.attempts(variantId)).toHaveLength(1);
    }, 60_000);

    it("connection dropped and nothing stored: stays unknown through the grace period (no re-send), then proven absent -> ONE retry -> live", async () => {
      const { variantId } = await p.scheduled("dropped, never arrived", -1000);
      failNext("drop");
      const before = p.createRecordCount();
      await p.publish.publishVariant(variantId);
      failNext("ok");
      expect((await p.attempts(variantId))[0].status).toBe("unknown");

      await p.sweep.sweepDue();
      await p.resolve.resolveUnknownAttempts(); // "no such record" one second after: proves nothing
      expect((await p.attempts(variantId))[0].status).toBe("unknown");
      expect(p.createRecordCount() - before).toBe(1);

      const later = p.resolve.NOT_FOUND_GRACE_MS + 1000;
      await p.resolve.resolveUnknownAttempts(undefined, later);
      expect((await p.attempts(variantId))[0]).toMatchObject({ status: "failed", error_code: "not_found_after_unknown" });
      let v = await p.variant(variantId);
      expect(v.status).toBe("scheduled");
      expect(v.retry_at).not.toBeNull();
      expect(p.createRecordCount() - before).toBe(1); // still not re-sent: it waits out the backoff

      await p.setRetryDue(variantId, -1000);
      await p.sweep.sweepDue();
      v = await p.variant(variantId);
      expect(v.status).toBe("published");
      const attempts = await p.attempts(variantId);
      expect(attempts.map((a) => a.status)).toEqual(["failed", "succeeded"]);
      expect(p.createRecordCount() - before).toBe(2);
      // and exactly ONE record of this text exists on the platform
      expect([...p.fake.records.values()].filter((t) => t === "dropped, never arrived")).toHaveLength(1);
    });

    it("F3: the original LANDS LATE after the resolver said 'absent', and the retry fires: the retry REUSES the key, ONE post exists, the loser is 'unknown' and the resolver settles it", async () => {
      const text = "original lands late";
      const { variantId } = await p.scheduled(text, -1000);
      failNext("drop"); // the connection breaks; as far as we can see, nothing arrived
      const before = p.createRecordCount();
      await p.publish.publishVariant(variantId);
      failNext("ok");
      const [a1] = await p.attempts(variantId);
      expect(a1.status).toBe("unknown");

      // 2+ minutes later Bluesky still has no record: proven absent, one retry is scheduled.
      const later = p.resolve.NOT_FOUND_GRACE_MS + 1000;
      await p.resolve.resolveUnknownAttempts(undefined, later);
      expect((await p.attempts(variantId))[0]).toMatchObject({ status: "failed", error_code: "not_found_after_unknown" });
      expect((await p.variant(variantId)).status).toBe("scheduled");

      // ... and NOW the original request finally lands on the platform (stuck in a queue over there).
      expect(p.fake.records.has(a1.platform_key)).toBe(false);
      p.fake.records.set(a1.platform_key, text);

      // The retry fires. Same key => the platform refuses the duplicate (the fake answers 500 like the real PDS).
      await p.setRetryDue(variantId, -1000);
      await p.sweep.sweepDue();
      const attempts = await p.attempts(variantId);
      expect(attempts).toHaveLength(2);
      expect(attempts[1].platform_key).toBe(a1.platform_key); // <- the fix
      expect(attempts[1].status).toBe("unknown"); // the loser: we cannot tell, so we ask
      expect((await p.variant(variantId)).status).toBe("publishing"); // nobody may re-send
      expect([...p.fake.records.values()].filter((t) => t === text)).toHaveLength(1);

      await p.resolve.resolveUnknownAttempts();
      const final = await p.attempts(variantId);
      expect(final.map((a) => a.status)).toEqual(["failed", "succeeded"]);
      expect(final[1].external_post_id).toContain(a1.platform_key);
      const v = await p.variant(variantId);
      expect(v.status).toBe("published");
      expect(v.external_url).toContain(a1.platform_key);
      expect([...p.fake.records.values()].filter((t) => t === text)).toHaveLength(1); // exactly ONE post on the platform
      expect(p.createRecordCount() - before).toBe(2); // the dropped original + the one retry; nothing else was sent
    });

    it("F13: the key is STICKY: a retry after a 429 sends the same key as the attempt before it", async () => {
      const { variantId } = await p.scheduled("same key after 429", -1000);
      failNext(rateLimited);
      await p.publish.publishVariant(variantId);
      failNext("ok");
      await p.setRetryDue(variantId, -1000);
      await p.sweep.sweepDue();
      const [a1, a2] = await p.attempts(variantId);
      expect(a1).toMatchObject({ status: "failed", error_code: "rate_limited" });
      expect(a2.platform_key).toBe(a1.platform_key);
      expect(a2.status).toBe("succeeded");
      expect(a2.external_post_id).toContain(a1.platform_key);
    });

    it("SK-1 (F3/F13): absent -> the retry is dropped too -> absent -> attempt 3 still sends the ORIGINAL key, one post", async () => {
      const text = "sk1 twice dropped";
      const { variantId } = await p.scheduled(text, -1000);
      failNext("drop");
      await p.publish.publishVariant(variantId);
      await p.resolve.resolveUnknownAttempts(undefined, p.resolve.NOT_FOUND_GRACE_MS + 1000);
      await p.setRetryDue(variantId, -1000);
      failNext("drop");
      await p.sweep.sweepDue();
      await p.resolve.resolveUnknownAttempts(undefined, p.resolve.NOT_FOUND_GRACE_MS + 1000);
      await p.setRetryDue(variantId, -1000);
      failNext("ok");
      await p.sweep.sweepDue();
      const a = await p.attempts(variantId);
      expect(a.map((x) => [x.status, x.error_code])).toEqual([
        ["failed", "not_found_after_unknown"],
        ["failed", "not_found_after_unknown"],
        ["succeeded", null],
      ]);
      expect(a[1].platform_key).toBe(a[0].platform_key);
      expect(a[2].platform_key).toBe(a[0].platform_key);
      expect([...p.fake.records.values()].filter((t) => t === text)).toHaveLength(1);
    });

    it("SK-2 (F13): absent -> the retry gets a 429 -> attempt 3 -> the ORIGINAL lands late: still exactly ONE post (the key survives the in-between 429)", async () => {
      const text = "sk2 absent then 429";
      const { variantId } = await p.scheduled(text, -1000);
      failNext("drop");
      await p.publish.publishVariant(variantId);
      const [a1] = await p.attempts(variantId);
      await p.resolve.resolveUnknownAttempts(undefined, p.resolve.NOT_FOUND_GRACE_MS + 1000);
      expect((await p.attempts(variantId))[0].error_code).toBe("not_found_after_unknown");
      // attempt 2 (same key as a1) is refused with 429: nothing is stored under that key
      await p.setRetryDue(variantId, -1000);
      failNext(rateLimited);
      await p.sweep.sweepDue();
      expect((await p.attempts(variantId))[1]).toMatchObject({ status: "failed", error_code: "rate_limited" });
      // attempt 3
      await p.setRetryDue(variantId, -1000);
      failNext("ok");
      await p.sweep.sweepDue();
      // the ORIGINAL request (attempt 1, key a1) finally lands on the platform
      if (!p.fake.records.has(a1.platform_key)) p.fake.records.set(a1.platform_key, text);
      await p.resolve.resolveUnknownAttempts(undefined, p.resolve.NOT_FOUND_GRACE_MS + 1000);
      const a = await p.attempts(variantId);
      expect(a).toHaveLength(3);
      expect([...p.fake.records.values()].filter((t) => t === text)).toHaveLength(1); // the whole point: one post
      expect(a[1].platform_key).toBe(a1.platform_key);
      expect(a[2].platform_key).toBe(a1.platform_key);
      expect((await p.variant(variantId)).status).toBe("published");
    });

    it("F8: the grace period is judged by the DATABASE clock: a worker whose own clock runs 1 hour fast does not shorten it", async () => {
      const { variantId } = await p.scheduled("fast worker clock", -1000);
      failNext("drop");
      await p.publish.publishVariant(variantId);
      failNext("ok");
      expect((await p.attempts(variantId))[0].status).toBe("unknown");

      const realNow = Date.now.bind(Date);
      const spy = vi.spyOn(Date, "now").mockImplementation(() => realNow() + 3_600_000); // this process's clock is an hour ahead
      try {
        await p.resolve.resolveUnknownAttempts(); // Bluesky says "absent", but the attempt is only seconds old by the DB's clock
      } finally {
        spy.mockRestore();
      }
      expect((await p.attempts(variantId))[0].status).toBe("unknown");
      expect((await p.variant(variantId)).status).toBe("publishing");
      expect(await p.alertRows(variantId)).toHaveLength(0); // and the 1 h "unknown_stuck" escalation did not fire early either
    });

    it("an attempt the platform never answers for over an hour raises ONE 'unknown_stuck' alert (no silent waiting)", async () => {
      process.env.DISCORD_WEBHOOK_URL = "http://127.0.0.1:9/api/webhooks/1/x";
      try {
        const { variantId } = await p.scheduled("cannot tell", -1000);
        failNext("drop");
        await p.publish.publishVariant(variantId);
        failNext("ok");
        const indeterminate: Provider = {
          ...(await import("@/providers")).getProvider("bluesky")!,
          getStatus: async () => ({ state: "indeterminate", message: "Bluesky is down" }),
        };
        const hourLater = 61 * 60_000;
        for (let i = 0; i < 3; i++) await p.resolve.resolveUnknownAttempts(() => indeterminate, hourLater);
        expect((await p.attempts(variantId))[0].status).toBe("unknown"); // we still do not guess
        expect((await p.alertRows(variantId)).map((a) => a.kind)).toEqual(["unknown_stuck"]);
      } finally {
        delete process.env.DISCORD_WEBHOOK_URL;
      }
    });
  });

  describe("BREAK-IT 5: several workers racing the same due posts", () => {
    it("10 due posts, 3 sweepers + 3 direct publishers at once: every post goes out exactly once", async () => {
      const ids = [];
      for (let i = 0; i < 10; i++) ids.push((await p.scheduled(`race-${i}`, -1000)).variantId);
      const before = p.createRecordCount();
      await Promise.all([
        p.sweep.sweepDue(),
        p.sweep.sweepDue(),
        p.sweep.sweepDue(),
        ...ids.flatMap((id) => [p.publish.publishVariant(id), p.publish.publishVariant(id)]),
      ]);
      expect(p.createRecordCount() - before).toBe(10);
      for (const id of ids) {
        expect((await p.variant(id)).status).toBe("published");
        expect(await p.attempts(id)).toHaveLength(1);
      }
      // each text exists exactly once on the platform
      for (let i = 0; i < 10; i++) expect([...p.fake.records.values()].filter((t) => t === `race-${i}`)).toHaveLength(1);
    }, 60_000);
  });
});
