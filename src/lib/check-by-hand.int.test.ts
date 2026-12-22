// M5a A5 (Postgres + FakeLinkedIn): the human check for an `unknown` LinkedIn post, and "never twice" for every action of it.
// Design 6b, 6c, 6d; tests 6, 7, 8, 10, 42, 72. A real draft -> moveToScheduled -> the real worker (publishVariant) leaves the attempt `unknown`
// (the answer was lost); then the person's clicks (src/lib/check-by-hand.ts) are called exactly as the post page's Server Actions call them.
// FakeLinkedIn counts every POST: nothing here ever reaches a real LinkedIn. Skipped when TEST_DATABASE_URL is not set (CI sets it).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { FakeLinkedIn } from "@/test-support/fake-linkedin";
import { letMeEdit, markLive, sendAgain, editTabText } from "@/lib/check-by-hand";
import { settleSucceeded } from "@/worker/jobs/settle";
import { loadPostView } from "@/lib/post-view";
import { LINKEDIN_HUMAN_CHECK_AFTER_MS } from "@/providers/linkedin-config";

const url = process.env.TEST_DATABASE_URL;
const GATE = LINKEDIN_HUMAN_CHECK_AFTER_MS; // 5 minutes

describe.skipIf(!url)("A5: the human check of an unknown LinkedIn post: never twice (Postgres + FakeLinkedIn)", () => {
  let p: Pipeline;
  const li = new FakeLinkedIn();
  let liConnection = "";
  let n = 0;

  beforeAll(async () => {
    delete process.env.NTFY_TOPIC;
    process.env.DISCORD_WEBHOOK_URL = "http://127.0.0.1:9/api/webhooks/1/x";
    for (const m of ["log", "error", "warn", "info"] as const) vi.spyOn(console, m).mockImplementation(() => {});
    p = await setupPipeline();
    await li.start();
    process.env.LINKEDIN_BASE_URL = li.url;
    await login();
  }, 60_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    delete process.env.DISCORD_WEBHOOK_URL;
    delete process.env.LINKEDIN_BASE_URL;
    await li.stop();
    await p?.cleanup();
  }, 60_000);
  beforeEach(() => {
    li.postQueue = [];
  });

  async function login() {
    const saved = await p.conns.saveOAuthConnection({
      workspaceId: p.workspaceId, userId: p.userId, platform: "linkedin",
      credentials: { accessToken: li.issueToken(), refreshToken: "", accountId: li.account.sub, accountLabel: li.account.name },
      tokenExpiresAt: new Date(Date.now() + 5_184_000_000), hardExpiresAt: new Date(Date.now() + 5_184_000_000), scopes: "openid profile w_member_social", refreshTokenOptional: true,
    });
    if (!saved.ok) throw new Error(`connection not saved: ${saved.reason}`);
    liConnection = saved.connectionId;
  }

  type Stuck = { variantId: string; postId: string; attemptId: string; text: string };
  /** A LinkedIn post that went through the real worker and whose answer was LOST: attempt 1 `unknown`, variant `publishing`, exactly 1 POST made. */
  async function stuck(label = "stuck"): Promise<Stuck> {
    const text = `A5 ${label} ${++n}`;
    const d = await p.draft(text, [{ platform: "bluesky", linked: true, included: false }]);
    const r = await p.moveDraft(d.postId, { kind: "now" });
    if (!r.ok) throw new Error(`not scheduled: ${JSON.stringify(r)}`);
    const v = await p.pool.query("select id from post_variants where workspace_id = $1 and post_id = $2 and connection_id = $3", [p.workspaceId, d.postId, liConnection]);
    const variantId = v.rows[0].id as string;
    li.postQueue.push("store-then-500");
    await p.publish.publishVariant(variantId);
    const a = await p.attempts(variantId);
    expect(a).toHaveLength(1);
    expect(a[0].status).toBe("unknown");
    return { variantId, postId: d.postId, attemptId: a[0].id as string, text };
  }
  /** Make the attempt `ms` old (by the database clock: the gate reads the DATABASE, so this is how the clock moves). */
  async function age(s: Stuck, ms: number) {
    await p.pool.query("update publish_attempts set started_at = now() - make_interval(secs => $2::double precision), finished_at = now() - make_interval(secs => $3::double precision) where id = $1", [s.attemptId, (ms + 1000) / 1000, ms / 1000]);
  }
  const pass = (s: Stuck, extra: Record<string, unknown> = {}) => ({ workspaceId: p.workspaceId, variantId: s.variantId, attemptId: s.attemptId, ...extra });
  const jobs = async (variantId: string) => (await p.jobs(variantId)).length;
  const snapshot = async (s: Stuck) => {
    const v = await p.variant(s.variantId);
    const a = await p.attempts(s.variantId);
    return JSON.stringify({ status: v.status, retry: v.retry_at, ext: v.external_post_id, url: v.external_url, body: v.body, at: v.attempts_at_schedule, attempts: a.map((x) => [x.attempt_number, x.status, x.error_code, x.external_post_id, x.external_url]), jobs: await jobs(s.variantId) });
  };
  const alertKinds = async (variantId: string) => (await p.alertRows(variantId)).map((a) => a.kind);

  // ---------------------------------------------------------------- It is live
  describe("It is live", () => {
    it("settles as published at any time (no gate), 'confirmed by you': attempt succeeded manual:<id>, no link, no 'live' alert, nothing posted by Spectravo", async () => {
      const s = await stuck("live");
      const before = li.postCount;
      const r = await markLive({ ...pass(s), link: "" });
      expect(r).toMatchObject({ ok: true, code: "checked_live", platform: "linkedin" });
      const v = await p.variant(s.variantId);
      expect(v).toMatchObject({ status: "published", external_post_id: `manual:${s.attemptId}`, external_url: null, retry_at: null });
      expect(v.published_at).not.toBeNull();
      const a = await p.attempts(s.variantId);
      expect(a).toHaveLength(1);
      expect(a[0]).toMatchObject({ status: "succeeded", external_post_id: `manual:${s.attemptId}`, error_code: null });
      expect(await alertKinds(s.variantId)).not.toContain("live");
      expect(li.postCount).toBe(before); // no request at all
      expect(await jobs(s.variantId)).toBe(1); // the original job only
    });

    it("a real post link is saved (normalised) and shown", async () => {
      const s = await stuck("link");
      const r = await markLive({ ...pass(s), link: "  https://www.linkedin.com/feed/update/urn:li:share:7000000000000000001/ " });
      expect(r).toMatchObject({ ok: true, code: "checked_live" });
      expect((await p.variant(s.variantId)).external_url).toBe("https://www.linkedin.com/feed/update/urn:li:share:7000000000000000001/");
      expect((await p.attempts(s.variantId))[0].external_url).toBe("https://www.linkedin.com/feed/update/urn:li:share:7000000000000000001/");
    });

    it("test 42: javascript:, another site, a look-alike host, http, a name and password, a LinkedIn page that is not a post: the post IS marked live, the link is NOT saved, and the banner says so", async () => {
      for (const link of ["javascript:alert(1)", "https://evil.example", "https://www.linkedin.com.evil.example/", "http://www.linkedin.com/x", "https://user:pw@www.linkedin.com/x", "https://www.linkedin.com/in/someone", "https://www.linkedin.com/posts/abc def"]) {
        const s = await stuck("badlink");
        const r = await markLive({ ...pass(s), link });
        expect(r, link).toMatchObject({ ok: true, code: "checked_live_no_link" });
        const v = await p.variant(s.variantId);
        expect(v.status, link).toBe("published");
        expect(v.external_url, link).toBeNull();
        expect((await p.attempts(s.variantId))[0].external_url, link).toBeNull();
      }
    });

    it("double click (two requests at the same moment): ONE settlement, both answers are good news, one published_at, one attempt row", async () => {
      const s = await stuck("dbl-live");
      const [a, b] = await Promise.all([markLive({ ...pass(s), link: "" }), markLive({ ...pass(s), link: "" })]);
      expect(a.ok && b.ok).toBe(true);
      expect([a, b].filter((r) => r.ok && r.alreadyDone)).toHaveLength(1);
      const attempts = await p.attempts(s.variantId);
      expect(attempts).toHaveLength(1);
      expect(attempts[0].status).toBe("succeeded");
      expect((await p.variant(s.variantId)).status).toBe("published");
    });

    it("two tabs: the second 'It is live' (a later click on the same page) changes nothing and says it is already done", async () => {
      const s = await stuck("two-tabs-live");
      expect(await markLive({ ...pass(s), link: "" })).toMatchObject({ ok: true });
      const first = await snapshot(s);
      const second = await markLive({ ...pass(s), link: "https://www.linkedin.com/posts/other" });
      expect(second).toMatchObject({ ok: true, alreadyDone: true });
      expect(await snapshot(s)).toBe(first); // the second link was NOT written over the first outcome
    });

    it("'It is live' on a post that already settled elsewhere: refused, nothing changes (settled by the worker / by Send again)", async () => {
      // (a) the worker settled it (a late success)
      const a = await stuck("settled-by-worker");
      await p.pool.query("update publish_attempts set status = 'succeeded', error_code = null, external_post_id = 'urn:li:share:1', external_url = 'https://www.linkedin.com/feed/update/urn:li:share:1/' where id = $1", [a.attemptId]);
      await p.pool.query("update post_variants set status = 'published', external_post_id = 'urn:li:share:1' where id = $1", [a.variantId]);
      const sa = await snapshot(a);
      expect(await markLive({ ...pass(a), link: "" })).toMatchObject({ ok: false, code: "check_changed" });
      expect(await snapshot(a)).toBe(sa);
      // (b) a person pressed Send again in another tab
      const b = await stuck("settled-by-resend");
      await age(b, GATE + 1000);
      expect(await sendAgain({ ...pass(b), confirmed: true })).toMatchObject({ ok: true });
      const sb = await snapshot(b);
      expect(await markLive({ ...pass(b), link: "" })).toMatchObject({ ok: false, code: "check_changed" });
      expect(await snapshot(b)).toBe(sb);
    });

    it("a page for an OLDER attempt cannot settle a newer one (stale tab)", async () => {
      const s = await stuck("stale-attempt");
      await age(s, GATE + 1000);
      await sendAgain({ ...pass(s), confirmed: true });
      await p.publish.publishVariant(s.variantId); // the new try: another lost answer
      li.postQueue.push("store-then-500");
      const all = await p.attempts(s.variantId);
      // the second delivery may have gone out already (queue empty at that time): whichever way, ask with the FIRST attempt's id
      const snap = await snapshot(s);
      expect(await markLive({ ...pass(s), link: "" })).toMatchObject({ ok: false, code: "check_changed" });
      expect(await snapshot(s)).toBe(snap);
      expect(all[0].status).toBe("failed");
    });

    it("another workspace's variant id is 'not found'/'changed', never settled", async () => {
      const s = await stuck("other-ws");
      const other = await p.pool.query("insert into workspaces (name) values ('other') returning id");
      const before = await snapshot(s);
      const r = await markLive({ workspaceId: other.rows[0].id as string, variantId: s.variantId, attemptId: s.attemptId, link: "" });
      expect(r.ok).toBe(false);
      expect(await snapshot(s)).toBe(before);
      await p.pool.query("delete from workspaces where id = $1", [other.rows[0].id]);
    });

    it("an unknown attempt of a platform the worker looks up by itself (Bluesky) cannot be settled by a click", async () => {
      const text = `A5 bluesky unknown ${++n}`;
      const d = await p.draft(text, []);
      const r0 = await p.moveDraft(d.postId, { kind: "now" });
      expect(r0.ok).toBe(true);
      const v = await p.pool.query("select id from post_variants where workspace_id = $1 and post_id = $2 and connection_id = $3", [p.workspaceId, d.postId, p.connectionId]);
      const variantId = v.rows[0].id as string;
      await p.pool.query("update post_variants set status = 'publishing' where id = $1", [variantId]);
      const at = await p.pool.query(
        "insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, platform_key, finished_at, started_at) values ($1, $2, 1, $3, 'unknown', 'k', now() - interval '1 hour', now() - interval '1 hour') returning id",
        [p.workspaceId, variantId, `${variantId}:1`],
      );
      const s: Stuck = { variantId, postId: d.postId, attemptId: at.rows[0].id as string, text };
      const before = await snapshot(s);
      for (const act of [() => markLive({ ...pass(s), link: "" }), () => sendAgain({ ...pass(s), confirmed: true }), () => letMeEdit(pass(s))]) {
        expect(await act()).toMatchObject({ ok: false, code: "check_not_available" });
      }
      expect(await snapshot(s)).toBe(before);
    });
  });

  // ---------------------------------------------------------------- Send again
  describe("Send again", () => {
    it("test 8: refused SERVER-SIDE before the gate (a forged request, not just a hidden button): nothing changes, not even at 4 min 59 s", async () => {
      const s = await stuck("early-again");
      const before = await snapshot(s);
      for (const ageMs of [0, 60_000, GATE - 1500]) {
        await age(s, ageMs);
        expect(await sendAgain({ ...pass(s), confirmed: true }), `age ${ageMs}`).toMatchObject({ ok: false, code: "check_too_early" });
      }
      await age(s, 0);
      expect(JSON.parse(await snapshot(s)).status).toBe("publishing");
      expect(JSON.parse(before).attempts).toEqual(JSON.parse(await snapshot(s)).attempts);
      expect(li.postsWithText(s.text)).toHaveLength(1);
    });

    it("needs an explicit confirm: a request without it sends nothing", async () => {
      const s = await stuck("no-confirm");
      await age(s, GATE + 1000);
      const before = await snapshot(s);
      expect(await sendAgain({ ...pass(s), confirmed: false })).toMatchObject({ ok: false, code: "check_confirm" });
      expect(await sendAgain({ ...pass(s), confirmed: undefined as unknown as boolean })).toMatchObject({ ok: false, code: "check_confirm" });
      expect(await snapshot(s)).toBe(before);
    });

    it("after the gate and a confirm: the attempt is settled by the person, the post is due NOW with a fresh budget and ONE job, and the worker then sends it exactly once more (2 POSTs in all)", async () => {
      const s = await stuck("again");
      await age(s, GATE + 1000);
      const posts = li.postCount;
      const r = await sendAgain({ ...pass(s), confirmed: true });
      expect(r).toMatchObject({ ok: true, code: "checked_again" });
      const v = await p.variant(s.variantId);
      expect(v.status).toBe("scheduled");
      expect(v.retry_at).toBeNull();
      expect(Number(v.attempts_at_schedule)).toBe(1);
      expect(Math.abs(new Date(v.scheduled_at).getTime() - Date.now())).toBeLessThan(5000);
      const a = await p.attempts(s.variantId);
      expect(a).toHaveLength(1);
      expect(a[0]).toMatchObject({ status: "failed", error_code: "confirmed_absent_by_user" });
      expect(a[0].error_message).toBe("You looked on LinkedIn and did not see this post. It can still show up later, and Spectravo cannot check LinkedIn for you.");
      expect(li.postCount).toBe(posts); // clicking sends nothing by itself: the worker does, from the job
      expect(await jobs(s.variantId)).toBe(2); // the original (done) + exactly one new

      expect(await p.publish.publishVariant(s.variantId)).toBe("claimed-and-finished");
      expect(li.postCount - posts).toBe(1);
      expect((await p.variant(s.variantId)).status).toBe("published");
      expect((await p.attempts(s.variantId)).map((x) => x.status)).toEqual(["failed", "succeeded"]);
      // and nothing more, however often the worker runs
      for (let i = 0; i < 3; i++) await p.sweep.sweepDue();
      expect(await p.publish.publishVariant(s.variantId)).toBe("skipped");
      expect(li.postsWithText(s.text)).toHaveLength(2); // the first one that was stored (the answer was lost) + exactly one resend
    });

    it("test 7 / double click: two requests at the same moment = exactly ONE resend (one job, one flip, one extra POST)", async () => {
      const s = await stuck("dbl-again");
      await age(s, GATE + 1000);
      const results = await Promise.all([sendAgain({ ...pass(s), confirmed: true }), sendAgain({ ...pass(s), confirmed: true }), sendAgain({ ...pass(s), confirmed: true })]);
      expect(results.every((r) => r.ok)).toBe(true);
      expect(results.filter((r) => r.ok && !r.alreadyDone)).toHaveLength(1);
      expect(await jobs(s.variantId)).toBe(2);
      expect((await p.attempts(s.variantId))).toHaveLength(1);
      await p.publish.publishVariant(s.variantId);
      await p.publish.publishVariant(s.variantId);
      await p.sweep.sweepDue();
      expect(li.postsWithText(s.text)).toHaveLength(2); // the stored first one + exactly ONE resend
    });

    it("test 7 / two tabs: 'It is live' in one tab, then 'Send again' in the other (older page) = refused, nothing changes", async () => {
      const s = await stuck("live-then-again");
      await age(s, GATE + 1000);
      expect(await markLive({ ...pass(s), link: "" })).toMatchObject({ ok: true });
      const snap = await snapshot(s);
      expect(await sendAgain({ ...pass(s), confirmed: true })).toMatchObject({ ok: false, code: "check_changed" });
      expect(await letMeEdit(pass(s))).toMatchObject({ ok: false, code: "check_changed" });
      expect(await snapshot(s)).toBe(snap);
      expect(await jobs(s.variantId)).toBe(1);
    });

    it("while the FIRST attempt is still in flight (status `started`): refused, nothing changes; and it cannot be settled by a click at all", async () => {
      const text = `A5 in flight ${++n}`;
      const d = await p.draft(text, [{ platform: "bluesky", linked: true, included: false }]);
      await p.moveDraft(d.postId, { kind: "now" });
      const v = (await p.pool.query("select id from post_variants where workspace_id = $1 and post_id = $2 and connection_id = $3", [p.workspaceId, d.postId, liConnection])).rows[0].id as string;
      const at = await p.pool.query(
        "insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, platform_key) values ($1, $2, 1, $3, 'started', 'li-x') returning id",
        [p.workspaceId, v, `${v}:1`],
      );
      await p.pool.query("update post_variants set status = 'publishing' where id = $1", [v]);
      const s: Stuck = { variantId: v, postId: d.postId, attemptId: at.rows[0].id as string, text };
      await p.pool.query("update publish_attempts set started_at = now() - interval '1 hour' where id = $1", [s.attemptId]); // even a very old `started` one
      const before = await snapshot(s);
      expect(await sendAgain({ ...pass(s), confirmed: true })).toMatchObject({ ok: false, code: "check_changed" });
      expect(await letMeEdit(pass(s))).toMatchObject({ ok: false, code: "check_changed" });
      expect(await markLive({ ...pass(s), link: "" })).toMatchObject({ ok: false, code: "check_changed" });
      expect(await snapshot(s)).toBe(before);
    });

    it("the login ended: refused with 'Reconnect first' (a post due now would only be paused and then missed); nothing changes", async () => {
      const s = await stuck("reconnect-first");
      await age(s, GATE + 1000);
      await p.pool.query("update connections set status = 'expired', status_reason = 'token_expired' where id = $1", [liConnection]);
      try {
        const before = await snapshot(s);
        expect(await sendAgain({ ...pass(s), confirmed: true })).toMatchObject({ ok: false, code: "check_reconnect" });
        expect(await snapshot(s)).toBe(before);
        // "It is live" and "Let me edit" do not need a working login
        expect(await letMeEdit(pass(s))).toMatchObject({ ok: true });
      } finally {
        await p.pool.query("update connections set status = 'active', status_reason = null where id = $1", [liConnection]);
      }
    });

    it("the worker settles at the SAME moment (a late success): 25 rounds, never two stories (published XOR scheduled-with-a-new-job), never a second POST from Spectravo", async () => {
      let humanWon = 0;
      let workerWon = 0;
      for (let i = 0; i < 25; i++) {
        const s = await stuck(`race-${i}`);
        await age(s, GATE + 1000);
        const workerRecords = async () => {
          const c = await p.pool.connect();
          try {
            await c.query("begin");
            // exactly the two statements of publish.ts recordOnce for a late success
            const r = await c.query(`update publish_attempts set status = 'succeeded', finished_at = now(), external_post_id = 'urn:li:share:99', external_url = 'https://www.linkedin.com/feed/update/urn:li:share:99/', error_code = null, error_message = null where id = $1 and status in ('started', 'unknown')`, [s.attemptId]);
            if (r.rowCount === 1) await settleSucceeded(c, { workspaceId: p.workspaceId, variantId: s.variantId, attemptNumber: 1, externalPostId: "urn:li:share:99", externalUrl: "https://www.linkedin.com/feed/update/urn:li:share:99/" });
            await c.query("commit");
          } catch (e) {
            await c.query("rollback").catch(() => {});
            throw e;
          } finally {
            c.release();
          }
        };
        const order = i % 2 === 0 ? [sendAgain({ ...pass(s), confirmed: true }), workerRecords()] : [workerRecords(), sendAgain({ ...pass(s), confirmed: true })];
        await Promise.all(order);
        const v = await p.variant(s.variantId);
        const a = await p.attempts(s.variantId);
        const j = await jobs(s.variantId);
        if (v.status === "published") {
          workerWon++;
          expect(a.map((x) => x.status)).toEqual(["succeeded"]);
          expect(j).toBe(1); // no resend was queued
        } else {
          humanWon++;
          expect(v.status).toBe("scheduled");
          expect(a.map((x) => [x.status, x.error_code])).toEqual([["failed", "confirmed_absent_by_user"]]);
          expect(j).toBe(2);
        }
      }
      expect(humanWon + workerWon).toBe(25);
    });

    it("deterministic: the worker's late success ARRIVES while the person's click holds the attempt: it waits, then changes nothing (the person's look wins; one story)", async () => {
      const s = await stuck("worker-during-click");
      await age(s, GATE + 1000);
      let late: Promise<unknown> = Promise.resolve();
      const r = await sendAgain({
        ...pass(s), confirmed: true,
        testHooks: {
          beforeCas: async () => {
            // started on ANOTHER connection, not awaited: it blocks on the row lock the click already holds
            late = (async () => {
              const c = await p.pool.connect();
              try {
                await c.query("begin");
                const u = await c.query(`update publish_attempts set status = 'succeeded', finished_at = now(), external_post_id = 'urn:li:share:77', external_url = 'https://www.linkedin.com/feed/update/urn:li:share:77/', error_code = null, error_message = null where id = $1 and status in ('started', 'unknown')`, [s.attemptId]);
                if (u.rowCount === 1) await settleSucceeded(c, { workspaceId: p.workspaceId, variantId: s.variantId, attemptNumber: 1, externalPostId: "urn:li:share:77", externalUrl: "https://www.linkedin.com/feed/update/urn:li:share:77/" });
                await c.query("commit");
                return u.rowCount;
              } finally {
                c.release();
              }
            })();
            await new Promise((resolve) => setTimeout(resolve, 150)); // let it reach the lock
          },
        },
      });
      expect(r).toMatchObject({ ok: true, code: "checked_again" });
      expect(await late).toBe(0); // it found the attempt already settled by the person
      const v = await p.variant(s.variantId);
      expect(v.status).toBe("scheduled");
      expect((await p.attempts(s.variantId)).map((x) => x.status)).toEqual(["failed"]);
      expect(await jobs(s.variantId)).toBe(2);
    });

    it("deterministic, the other way: the worker settles FIRST (the click starts afterwards): refused, nothing queued", async () => {
      const s = await stuck("worker-first");
      await age(s, GATE + 1000);
      await p.pool.query("update publish_attempts set status = 'succeeded', error_code = null, external_post_id = 'urn:li:share:78' where id = $1", [s.attemptId]);
      await p.pool.query("update post_variants set status = 'published', external_post_id = 'urn:li:share:78' where id = $1", [s.variantId]);
      expect(await sendAgain({ ...pass(s), confirmed: true })).toMatchObject({ ok: false, code: "check_changed" });
      expect(await jobs(s.variantId)).toBe(1);
      expect((await p.variant(s.variantId)).status).toBe("published");
    });
  });

  // ---------------------------------------------------------------- Let me edit
  describe("Let me edit", () => {
    it("test 72 / test 8: refused before the gate; after it the post is Failed and editable, NOTHING is sent (POST count stays 1), no job, no failed alert", async () => {
      const s = await stuck("edit");
      const before = await snapshot(s);
      expect(await letMeEdit(pass(s))).toMatchObject({ ok: false, code: "check_too_early" });
      expect(await snapshot(s)).toBe(before);
      await age(s, GATE + 1000);
      const posts = li.postCount;
      const r = await letMeEdit(pass(s));
      expect(r).toMatchObject({ ok: true, code: "checked_edit" });
      const v = await p.variant(s.variantId);
      expect(v.status).toBe("failed");
      expect(v.retry_at).toBeNull();
      expect((await p.attempts(s.variantId))[0]).toMatchObject({ status: "failed", error_code: "confirmed_absent_by_user" });
      expect(li.postCount).toBe(posts);
      expect(li.postsWithText(s.text)).toHaveLength(1);
      expect(await jobs(s.variantId)).toBe(1);
      expect(await alertKinds(s.variantId)).not.toContain("failed");
      // the worker never touches it
      for (let i = 0; i < 3; i++) await p.sweep.sweepDue();
      expect(await p.publish.publishVariant(s.variantId)).toBe("skipped");
      expect(li.postsWithText(s.text)).toHaveLength(1);
    });

    it("double click and two tabs: one settlement; a later 'Send again' from the same old page is refused (the person chose to edit)", async () => {
      const s = await stuck("dbl-edit");
      await age(s, GATE + 1000);
      const [a, b] = await Promise.all([letMeEdit(pass(s)), letMeEdit(pass(s))]);
      expect(a.ok && b.ok).toBe(true);
      expect([a, b].filter((r) => r.ok && r.alreadyDone)).toHaveLength(1);
      const snap = await snapshot(s);
      expect(await sendAgain({ ...pass(s), confirmed: true })).toMatchObject({ ok: false, code: "check_changed" });
      expect(await snapshot(s)).toBe(snap);
    });

    it("test 10 (6d): the words cannot be edited while `unknown`; after 'let me edit' they can, once, and the new words go out exactly once when scheduled again", async () => {
      const s = await stuck("edit-words");
      const seen = await p.seenFor(s.variantId);
      // while unknown: the edit is refused (and so is any scheduling)
      expect(await editTabText({ workspaceId: p.workspaceId, variantId: s.variantId, seenRevision: seen.revision, seenText: s.text, newText: "new words" })).toMatchObject({ ok: false, code: "check_cannot_edit" });
      expect((await p.variant(s.variantId)).body).toBe(s.text);
      await age(s, GATE + 1000);
      expect(await letMeEdit(pass(s))).toMatchObject({ ok: true });

      const fresh = await p.seenFor(s.variantId);
      // a stale page (wrong text / wrong revision) is refused
      expect(await editTabText({ workspaceId: p.workspaceId, variantId: s.variantId, seenRevision: fresh.revision, seenText: "not what the page showed", newText: "x" })).toMatchObject({ ok: false, code: "check_changed" });
      expect(await editTabText({ workspaceId: p.workspaceId, variantId: s.variantId, seenRevision: fresh.revision + 5, seenText: s.text, newText: "x" })).toMatchObject({ ok: false, code: "check_changed" });
      // empty and too-long words are refused with the platform's own rules
      expect(await editTabText({ workspaceId: p.workspaceId, variantId: s.variantId, seenRevision: fresh.revision, seenText: s.text, newText: "   " })).toMatchObject({ ok: false, code: "check_empty" });
      expect(await editTabText({ workspaceId: p.workspaceId, variantId: s.variantId, seenRevision: fresh.revision, seenText: s.text, newText: "a".repeat(3001) })).toMatchObject({ ok: false, code: "check_over_limit" });
      expect((await p.variant(s.variantId)).body).toBe(s.text);

      const ok = await editTabText({ workspaceId: p.workspaceId, variantId: s.variantId, seenRevision: fresh.revision, seenText: s.text, newText: "the new words, better" });
      expect(ok).toMatchObject({ ok: true, code: "check_edited" });
      const v = await p.variant(s.variantId);
      expect(v).toMatchObject({ body: "the new words, better", linked: false, status: "failed" });
      // the old page (same revision as before the edit) cannot be used to schedule words it never showed
      const stale = await p.reschedule({ workspaceId: p.workspaceId, variantId: s.variantId, at: { kind: "now" }, seen: fresh });
      expect(stale.ok).toBe(false);
      // the post's revision moved on, so a page drawn before the edit cannot schedule words it never showed (checked on its own, not through the text)
      expect((await p.seenFor(s.variantId)).revision).toBe(fresh.revision + 1);
      // schedule it again the normal way, with what the page shows NOW
      const moved = await p.reschedule({ workspaceId: p.workspaceId, variantId: s.variantId, at: { kind: "now" } });
      expect(moved.ok).toBe(true);
      const posts = li.postCount;
      await p.publish.publishVariant(s.variantId);
      expect(li.postCount - posts).toBe(1);
      expect(li.lastPostBody()).toMatchObject({ commentary: "the new words, better" });
    });

    it("editing the words is refused when an attempt that may be live freezes the tab, even on a Failed tab that was settled by hand (the freeze rule sits inside the UPDATE)", async () => {
      const s = await stuck("edit-frozen");
      await age(s, GATE + 1000);
      expect(await letMeEdit(pass(s))).toMatchObject({ ok: true });
      const seen = await p.seenFor(s.variantId);
      expect((await loadPostView(p.workspaceId, s.postId))!.tabs.find((t) => t.variantId === s.variantId)!.wordsEditable).toBe(true);
      // an older attempt that may still be live turns up on the tab (X's code; the rule is the same for every platform)
      await p.pool.query("insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, error_code, finished_at) values ($1, $2, 0, $3, 'failed', 'x_not_seen', now())", [p.workspaceId, s.variantId, `${s.variantId}:0`]);
      expect((await loadPostView(p.workspaceId, s.postId))!.tabs.find((t) => t.variantId === s.variantId)!.wordsEditable).toBe(false);
      expect(await editTabText({ workspaceId: p.workspaceId, variantId: s.variantId, seenRevision: seen.revision, seenText: s.text, newText: "other words" })).toMatchObject({ ok: false, code: "check_cannot_edit" });
      expect((await p.variant(s.variantId)).body).toBe(s.text);
    });

    it("6d: another attempt of the tab that may still be live keeps the words frozen: 'Let me edit' is refused and nothing changes; 'Send again' still works and ends that freeze too (the person looked)", async () => {
      const s = await stuck("frozen-other");
      await age(s, GATE + 1000);
      // an EARLIER attempt of this tab that may still be live (X's code, which is decided as freezing; the rule is the same for every platform)
      await p.pool.query(
        "insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, error_code, finished_at) values ($1, $2, 0, $3, 'failed', 'x_not_seen', now())",
        [p.workspaceId, s.variantId, `${s.variantId}:0`],
      );
      const before = await snapshot(s);
      expect(await letMeEdit(pass(s))).toMatchObject({ ok: false, code: "check_cannot_edit" });
      expect(await snapshot(s)).toBe(before);
      expect(await sendAgain({ ...pass(s), confirmed: true })).toMatchObject({ ok: true });
      const codes = (await p.attempts(s.variantId)).map((x) => x.error_code);
      expect(codes).toEqual(["confirmed_absent_by_user", "confirmed_absent_by_user"]); // the earlier x_not_seen was rewritten by the person's look
    });
  });
});
