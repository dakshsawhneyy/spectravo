// LinkedIn through the REAL worker (publish.ts, sweeper, resolver) against a real Postgres and FakeLinkedIn over HTTP.
// This is where "never posts twice" is proven for LinkedIn (design 6c, 10 rows 6, 9): a lost answer leaves the attempt `unknown` and the post
// stays `publishing`; NOTHING sends it again, however many resolver rounds and sweeper rounds run, however old the attempt gets. FakeLinkedIn
// counts every POST. Skipped when TEST_DATABASE_URL is not set (CI sets it).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { FakeLinkedIn, type PostBehavior } from "@/test-support/fake-linkedin";
import { assertNoSecrets } from "@/test-support/no-secrets";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("LinkedIn in the worker: published / failed / unknown, and never twice (Postgres + FakeLinkedIn)", () => {
  let p: Pipeline;
  const li = new FakeLinkedIn();
  let liConnection = "";
  let token = "";
  const logged: string[] = [];

  beforeAll(async () => {
    delete process.env.DISCORD_WEBHOOK_URL;
    delete process.env.NTFY_TOPIC;
    process.env.DISCORD_WEBHOOK_URL = "http://127.0.0.1:9/api/webhooks/1/x"; // a channel must exist for an alert row to be written; nothing is dispatched here
    for (const m of ["log", "error", "warn", "info"] as const) {
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(" ")));
    }
    p = await setupPipeline();
    await li.start();
    process.env.LINKEDIN_BASE_URL = li.url;
    token = li.issueToken();
    // exactly what the OAuth callback saves for LinkedIn: no refresh token, a 60-day hard end
    const saved = await p.conns.saveOAuthConnection({
      workspaceId: p.workspaceId,
      userId: p.userId,
      platform: "linkedin",
      credentials: { accessToken: token, refreshToken: "", accountId: li.account.sub, accountLabel: li.account.name },
      tokenExpiresAt: new Date(Date.now() + 5_184_000_000),
      hardExpiresAt: new Date(Date.now() + 5_184_000_000),
      scopes: "openid profile w_member_social",
      refreshTokenOptional: true,
    });
    if (!saved.ok) throw new Error(`connection not saved: ${saved.reason}`);
    liConnection = saved.connectionId;
  }, 60_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    delete process.env.DISCORD_WEBHOOK_URL;
    delete process.env.LINKEDIN_BASE_URL;
    await li.stop();
    await p?.cleanup();
  }, 60_000);

  /** A LinkedIn post due now, through the real draft + moveToScheduled path. Bluesky is left out of it. */
  async function linkedinPostDueNow(text: string) {
    const d = await p.draft(text, [{ platform: "bluesky", linked: true, included: false }]);
    const r = await p.moveDraft(d.postId, { kind: "now" });
    if (!r.ok) throw new Error(`not scheduled: ${JSON.stringify(r)}`);
    const v = await p.pool.query("select id from post_variants where workspace_id = $1 and post_id = $2 and connection_id = $3", [p.workspaceId, d.postId, liConnection]);
    if (v.rowCount !== 1) throw new Error("no LinkedIn variant");
    return v.rows[0].id as string;
  }
  const only = async (variantId: string) => {
    const a = await p.attempts(variantId);
    return { attempts: a, last: a[a.length - 1] };
  };
  /** Many rounds of everything that runs by itself: resolver (with the attempt made 2 days old) and sweeper. */
  async function letTheWorkerRun(rounds = 6) {
    for (let i = 0; i < rounds; i++) {
      await p.resolve.resolveUnknownAttempts(undefined, 48 * 3_600_000);
      await p.sweep.sweepDue();
    }
  }

  it("published: the login with NO refresh token is read, one POST, the id and link are saved, the body is what the provider builds (PUBLIC)", async () => {
    const before = li.postCount;
    const variantId = await linkedinPostDueNow("A plain (test) post #devlog");
    expect(await p.publish.publishVariant(variantId)).toBe("claimed-and-finished");
    const { attempts, last } = await only(variantId);
    expect(attempts).toHaveLength(1);
    expect(last).toMatchObject({ status: "succeeded", error_code: null });
    expect(String(last.external_post_id)).toMatch(/^urn:li:share:\d+$/);
    expect(last.external_url).toBe(`https://www.linkedin.com/feed/update/${last.external_post_id}/`);
    expect((await p.variant(variantId)).status).toBe("published");
    expect(li.postCount - before).toBe(1);
    expect(li.lastPostBody()).toMatchObject({ commentary: "A plain \\(test\\) post #devlog", visibility: "PUBLIC" });
    // the Bluesky fake never heard of it
    expect(p.createRecordCount()).toBe(0);
  });

  const LOST: Array<[string, PostBehavior]> = [
    ["created but the answer is a 500", "store-then-500"],
    ["created but the answer is a 409", "store-then-409"],
    ["created but the connection is cut (the answer is lost)", "store-then-drop"],
    ["created, 201, but no id header", "created-without-id"],
    ["created, 201, an id that is not a post urn", "created-bad-id"],
    ["a redirect", "redirect"],
    ["a 503 (maybe created, maybe not)", { status: 503 }],
  ];
  for (const [label, behavior] of LOST) {
    it(`UNKNOWN is never sent again: ${label} -> exactly 1 POST after 6 resolver rounds on a 2-day-old attempt and 6 sweeper rounds`, async () => {
      const text = `lost answer ${typeof behavior === "string" ? behavior : `status ${behavior.status}`}`;
      const variantId = await linkedinPostDueNow(text);
      const before = li.postCount;
      li.postQueue.push(behavior);
      await p.publish.publishVariant(variantId);
      let { attempts, last } = await only(variantId);
      expect(last.status).toBe("unknown");
      expect(String(last.error_message)).toMatch(/may or may not be live|probably live/);
      expect((await p.variant(variantId)).status).toBe("publishing"); // "We're not sure yet", never failed, never retried

      await letTheWorkerRun(6);
      ({ attempts, last } = await only(variantId));
      expect(attempts).toHaveLength(1); // no second attempt exists
      expect(last.status).toBe("unknown"); // nobody settled it: only a person can (slice A5)
      expect((await p.variant(variantId)).status).toBe("publishing");
      expect((await p.variant(variantId)).retry_at).toBeNull();
      expect(li.postCount - before).toBe(1); // THE rule: the fake saw one POST
      expect(li.postsWithText(text).length).toBeLessThanOrEqual(1); // so at most one post exists (503 may have created none)
      expect(await p.publish.publishVariant(variantId)).toBe("skipped"); // a second delivery of the job does nothing either
      expect(li.postCount - before).toBe(1);
      // the person is told (the existing 1-hour escalation; the 5-minute check is slice A5), and no `failed` alert exists
      const kinds = (await p.alertRows(variantId)).map((a) => a.kind);
      expect(kinds).toContain("unknown_stuck");
      expect(kinds).not.toContain("failed");
    });
  }

  it("FAILED, retried only after PROOF: a 429 (nothing written) is retried later as a NEW attempt, and the post exists once", async () => {
    const text = "rate limited once";
    const variantId = await linkedinPostDueNow(text);
    const before = li.postCount;
    li.postQueue.push({ status: 429 });
    await p.publish.publishVariant(variantId);
    let { attempts, last } = await only(variantId);
    expect(last).toMatchObject({ status: "failed", error_code: "rate_limited" });
    const v = await p.variant(variantId);
    expect(v.status).toBe("scheduled"); // the retry policy scheduled attempt 2
    expect(v.retry_at).not.toBeNull();
    await p.setRetryDue(variantId, -1000);
    await p.sweep.sweepDue();
    ({ attempts, last } = await only(variantId));
    expect(attempts.map((a) => a.status)).toEqual(["failed", "succeeded"]);
    expect(li.postCount - before).toBe(2);
    expect(li.postsWithText(text)).toHaveLength(1);
    expect((await p.variant(variantId)).status).toBe("published");
  });

  it("FAILED: 401 (login ended) is not retried, nothing is written, the words say reconnect", async () => {
    const variantId = await linkedinPostDueNow("login ended");
    const before = li.postCount;
    li.postQueue.push({ status: 401 });
    await p.publish.publishVariant(variantId);
    await letTheWorkerRun(3);
    const { attempts, last } = await only(variantId);
    expect(attempts).toHaveLength(1);
    expect(last).toMatchObject({ status: "failed", error_code: "connection_expired" });
    expect(String(last.error_message)).toMatch(/Reconnect LinkedIn/);
    expect((await p.variant(variantId)).status).toBe("failed");
    expect(li.postCount - before).toBe(1);
    expect(li.postsWithText("login ended")).toHaveLength(0);
  });

  it("FAILED: too long is refused before sending (the composer already blocks it; this is the second lock): no request, `too_long`, not retried", async () => {
    const variantId = await linkedinPostDueNow("short for now");
    await p.pool.query("update post_variants set body = $2 where id = $1", [variantId, "a".repeat(3001)]);
    const before = li.requests.length;
    await p.publish.publishVariant(variantId);
    await letTheWorkerRun(2);
    const { attempts, last } = await only(variantId);
    expect(attempts).toHaveLength(1);
    expect(last).toMatchObject({ status: "failed", error_code: "too_long" });
    expect(li.requests.length - before).toBe(0);
  });

  it("test 64 through the worker: with a platform that echoes the token, the Client Secret and the post words, nothing of it is stored, alerted or logged", async () => {
    const text = "secret words 5d41402abc4b2a76";
    const variantId = await linkedinPostDueNow(text);
    li.postQueue.push({ status: 500, body: { message: `Bearer ${token} ${li.clientSecret} ${text}` } });
    await p.publish.publishVariant(variantId);
    await letTheWorkerRun(2);
    const { attempts } = await only(variantId);
    const alerts = await p.alertRows(variantId);
    const stored = JSON.stringify({ attempts, alerts });
    const secrets = { token, clientSecret: li.clientSecret };
    assertNoSecrets(stored, secrets, "the database rows");
    assertNoSecrets(logged.join("\n"), { ...secrets, postText: text }, "the log lines");
    // the stored error message is ours, not LinkedIn's
    expect(String(attempts[0].error_message)).not.toContain("Bearer");
    // and no request address held a secret
    for (const r of li.requests) assertNoSecrets(r.url, { ...secrets }, `request ${r.url}`);
  });
});
