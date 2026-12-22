// LinkedIn through the REAL worker (publish.ts, sweeper, resolver) against a real Postgres and FakeLinkedIn over HTTP.
// This is where "never posts twice" is proven for LinkedIn (design 6c, 10 rows 6, 9): a lost answer leaves the attempt `unknown` and the post
// stays `publishing`; NOTHING sends it again, however many resolver rounds and sweeper rounds run, however old the attempt gets. FakeLinkedIn
// counts every POST. Skipped when TEST_DATABASE_URL is not set (CI sets it).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { FakeLinkedIn, type PostBehavior } from "@/test-support/fake-linkedin";
import { assertNoSecrets } from "@/test-support/no-secrets";
import { getProvider } from "@/providers";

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

  it("401 (login ended) is not retried, nothing is written, the post is PAUSED (A3), not failed; a reconnect gives the post back", async () => {
    const variantId = await linkedinPostDueNow("login ended");
    const before = li.postCount;
    li.postQueue.push({ status: 401 });
    await p.publish.publishVariant(variantId);
    await letTheWorkerRun(3);
    const { attempts, last } = await only(variantId);
    expect(attempts).toHaveLength(1);
    expect(last).toMatchObject({ status: "failed", error_code: "connection_expired" });
    expect(String(last.error_message)).toMatch(/Reconnect LinkedIn/);
    // A3: held, not failed (S-163). Before A3 this was 'failed' plus a "failed" alert.
    expect((await p.variant(variantId)).status).toBe("paused");
    expect((await p.alertRows(variantId)).map((a) => a.kind)).not.toContain("failed");
    expect(li.postCount - before).toBe(1);
    expect(li.postsWithText("login ended")).toHaveLength(0);
    // Put the shared login back for the tests below (same account, a fresh token). The real resume is tested in connection-expiry.int.test.ts.
    const again = await p.conns.saveOAuthConnection({
      workspaceId: p.workspaceId,
      userId: p.userId,
      platform: "linkedin",
      credentials: { accessToken: li.issueToken(), refreshToken: "", accountId: li.account.sub, accountLabel: li.account.name },
      tokenExpiresAt: new Date(Date.now() + 5_184_000_000),
      hardExpiresAt: new Date(Date.now() + 5_184_000_000),
      scopes: "openid profile w_member_social",
      refreshTokenOptional: true,
    });
    expect(again.ok).toBe(true);
    await p.pool.query("update post_variants set status = 'cancelled' where id = $1", [variantId]); // this post is done with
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

  // ---- S-159 F1: the "unknown" words are TRUE for a platform nobody can look up (lookupPolicy "human-only") ----------------------------
  // Before: after a lost answer the post page said "we're checking, this page updates by itself, until it says Live or Failed" (never true for
  // LinkedIn: nothing looks and nothing ever moves it), refreshed every 2 s forever, and hid the careful LinkedIn sentence that was stored.
  const FALSE_FOR_LINKEDIN = /checking|updates by itself|refresh by itself|until it says Live or Failed|reload it/i;

  it("F1 post page, /week and the list: a lost LinkedIn answer shows the stored 'open LinkedIn, look at Posts' sentence and does not auto-refresh", async () => {
    const { describeVariant } = await import("@/lib/status");
    const { loadPostView } = await import("@/lib/post-view");
    const { toWeekRow } = await import("@/lib/week-view");
    const text = "lost on the way F1";
    const variantId = await linkedinPostDueNow(text);
    li.postQueue.push("store-then-500");
    await p.publish.publishVariant(variantId);
    const stored = String((await only(variantId)).last.error_message);

    const view = await loadPostView(p.workspaceId, (await p.pool.query("select post_id from post_variants where id = $1", [variantId])).rows[0].post_id);
    const tab = view!.tabs.find((t) => t.variantId === variantId)!;
    expect(tab.platform).toBe("linkedin");
    const shown = describeVariant({
      status: tab.status,
      externalUrl: tab.externalUrl,
      attempt: tab.attemptStatus ? { status: tab.attemptStatus, errorMessage: tab.attemptError } : null,
      platform: tab.platform ?? undefined,
    });
    expect(shown).toMatchObject({ state: "unknown", label: "Not sure yet", link: null, inFlight: false }); // the page stops refreshing
    expect(shown.detail).toBe(stored); // the sentence the provider stored, word for word
    expect(shown.detail).toContain("open LinkedIn, go to your profile and look at Posts");
    expect(shown.detail).toContain("will not send it again by itself");
    expect(shown.detail).not.toMatch(FALSE_FOR_LINKEDIN);

    const week = toWeekRow(
      {
        variantId, postId: "p", platform: "linkedin", status: "publishing", body: text, at: new Date(), externalUrl: null, scheduledAt: new Date(), scheduledTimezone: "UTC",
        retryAt: null, attemptStatus: tab.attemptStatus, attemptError: tab.attemptError, attemptCount: 1,
      },
      { timeZone: "UTC", now: new Date(), graceMinutes: 15, maxAttempts: 4 },
    );
    expect(week).toMatchObject({ state: "unknown", label: "Not sure yet", when: "Not confirmed by LinkedIn" });
    expect(week.detail).toBe(`${stored} Open the post and tell Spectravo what you found.`); // M5a A5: /week adds one line that leads to the post page (the sentence itself is the stored one, word for word)
    expect(String(week.detail).startsWith(stored)).toBe(true);
    expect(week.detail).not.toMatch(FALSE_FOR_LINKEDIN);
  });

  // ---- S-161 F1: the buttons on a stuck post must not promise "it is being sent / this page will show whether it went out" ----------------
  // After a lost answer the card says "open LinkedIn and look at Posts". Cancel / Post now / change the time then used to answer
  // "It is being sent to LinkedIn right now ... This page will show whether it went out" (false: nothing is sent, nothing ever shows it).
  const NOT_SURE_CANNOT_CHANGE = "Spectravo is not sure whether this went out, so it cannot be changed. Open LinkedIn, go to your profile and look at Posts.";
  const FALSE_FOR_STUCK = /being sent|will show whether|Reload|right now|checking/i;

  it("S-161 F1: Cancel, Post now and a post-wide move on a stuck (unknown) LinkedIn tab say Spectravo is not sure, and the post page banner says the same", async () => {
    const { isStuckUnknown } = await import("@/lib/human-only");
    const { SCHEDULE_MESSAGES, messageFor } = await import("@/lib/schedule-messages");
    const variantId = await linkedinPostDueNow("stuck, then the buttons F1");
    const before = li.postCount;
    li.postQueue.push("store-then-500");
    await p.publish.publishVariant(variantId);
    expect((await only(variantId)).last.status).toBe("unknown");
    const jobs = async () => (await p.jobs(variantId)).length;
    const jobs0 = await jobs();

    const cancel = await p.schedule.cancelVariant({ workspaceId: p.workspaceId, variantId });
    expect(cancel).toMatchObject({ ok: false, code: "already_sending", message: NOT_SURE_CANNOT_CHANGE });
    const now = await p.reschedule({ workspaceId: p.workspaceId, variantId, at: { kind: "now" } });
    expect(now).toMatchObject({ ok: false, code: "already_sending", message: NOT_SURE_CANNOT_CHANGE });
    const seen = await p.seenFor(variantId);
    const postId = String((await p.pool.query("select post_id from post_variants where id = $1", [variantId])).rows[0].post_id);
    const wholePost = await p.mts.moveToScheduled({ workspaceId: p.workspaceId, scope: { kind: "post", postId }, at: { kind: "now" }, seen: { revision: seen.revision, texts: {}, mainText: seen.mainText } });
    expect(wholePost).toMatchObject({ ok: false, code: "already_sending", message: NOT_SURE_CANNOT_CHANGE });
    for (const r of [cancel, now, wholePost]) expect((r as { message: string }).message).not.toMatch(FALSE_FOR_STUCK);

    // the post page's ?m=already_sending banner (what the person actually reads after the redirect) is the same sentence
    const tab = (await (await import("@/lib/post-view")).loadPostView(p.workspaceId, postId))!.tabs.find((t) => t.variantId === variantId)!;
    expect(isStuckUnknown(tab.platform, tab.attemptStatus)).toBe(true);
    expect(messageFor(SCHEDULE_MESSAGES, "already_sending", tab.platform ?? undefined, isStuckUnknown(tab.platform, tab.attemptStatus))).toBe(NOT_SURE_CANNOT_CHANGE);

    // refusing changed nothing: still publishing, still one unknown attempt, no new job, nothing sent
    expect((await p.variant(variantId)).status).toBe("publishing");
    expect((await only(variantId)).attempts).toHaveLength(1);
    expect(await jobs()).toBe(jobs0);
    expect(li.postCount - before).toBe(1);
  });

  it("S-161 F1: a LinkedIn tab whose attempt is still 'started' IS being sent: the old sentences stay (only `unknown` changes)", async () => {
    const { platformName } = await import("@/lib/platform-name");
    const variantId = await linkedinPostDueNow("really in flight F1");
    await stuckStarted(variantId, "li-key-s162-started");
    const cancel = await p.schedule.cancelVariant({ workspaceId: p.workspaceId, variantId });
    expect(cancel).toMatchObject({ ok: false, code: "already_sending", message: `It is being sent to ${platformName("linkedin")} right now, so it can no longer be changed. This page will show whether it went out.` });
    const now = await p.reschedule({ workspaceId: p.workspaceId, variantId, at: { kind: "now" } });
    expect(now).toMatchObject({ ok: false, code: "already_sending", message: `It is being sent to ${platformName("linkedin")} right now, so it can no longer be changed. This page will show whether it went out.` });
    const seen = await p.seenFor(variantId);
    const postId = String((await p.pool.query("select post_id from post_variants where id = $1", [variantId])).rows[0].post_id);
    const wholePost = await p.mts.moveToScheduled({ workspaceId: p.workspaceId, scope: { kind: "post", postId }, at: { kind: "now" }, seen: { revision: seen.revision, texts: {}, mainText: seen.mainText } });
    expect(wholePost).toMatchObject({ ok: false, code: "already_sending", message: "It is being sent right now, so it can no longer be changed. Reload to see whether it went out." });
  });

  it("S-161 F1: Bluesky's `unknown` keeps the old sentences byte for byte (the resolver does look it up)", async () => {
    const bs = await blueskyVariantDue("bluesky unknown F1");
    await p.pool.query("update post_variants set status = 'publishing' where id = $1", [bs]);
    await p.pool.query(
      `insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, platform_key, started_at, error_message)
       values ($1, $2, 1, $3, 'unknown', $4, now() - interval '1 minute', 'timeout')`,
      [p.workspaceId, bs, `${bs}:1`, "3kzzzzzzzzzzs"],
    );
    expect(await p.schedule.cancelVariant({ workspaceId: p.workspaceId, variantId: bs })).toMatchObject({
      ok: false, code: "already_sending", message: "It is being sent to Bluesky right now, so it can no longer be changed. This page will show whether it went out.",
    });
    expect(await p.reschedule({ workspaceId: p.workspaceId, variantId: bs, at: { kind: "now" } })).toMatchObject({
      ok: false, code: "already_sending", message: "It is being sent to Bluesky right now, so it can no longer be changed. This page will show whether it went out.",
    });
  });

  /** The Bluesky tab of a post that is due now (this workspace also has a LinkedIn connection, so `scheduled()` makes both tabs: pick the Bluesky one). */
  async function blueskyVariantDue(text: string) {
    const made = await p.scheduled(text, -1000);
    const r = await p.pool.query("select id, status from post_variants where workspace_id = $1 and post_id = $2 and connection_id = $3", [p.workspaceId, made.postId, p.connectionId]);
    if (r.rowCount !== 1 || r.rows[0].status !== "scheduled") throw new Error(`no scheduled Bluesky tab: ${JSON.stringify(r.rows)}`);
    await p.setDue(r.rows[0].id, -1000); // `scheduled()` moves the clock of ONE of the two tabs: move this one too
    return r.rows[0].id as string;
  }
  /** A variant of the given platform whose worker "died" mid-publish: an attempt stuck in `started`, 10 minutes old. */
  async function stuckStarted(variantId: string, key: string) {
    await p.pool.query("update post_variants set status = 'publishing' where id = $1", [variantId]);
    await p.pool.query(
      `insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, platform_key, started_at)
       values ($1, $2, 1, $3, 'started', $4, now() - interval '10 minutes')`,
      [p.workspaceId, variantId, `${variantId}:1`, key],
    );
  }
  /** Bluesky answers "cannot tell" here, so its `unknown` attempt stays `unknown` and the sentence the resolver wrote can be read. */
  const blueskyCannotTell = (platform: string) => {
    const real = getProvider(platform);
    return platform === "bluesky" && real ? { ...real, getStatus: async () => ({ state: "indeterminate" as const, message: "cannot tell" }) } : real;
  };

  it("F1 interrupted: the worker died before LinkedIn answered -> the stored sentence says look at Posts; Bluesky keeps the OLD sentence byte for byte", async () => {
    const OLD_BLUESKY =
      "Spectravo stopped before it heard back from the platform. The post may or may not have gone out. We are checking.";
    const liVariant = await linkedinPostDueNow("died before the answer (LinkedIn)");
    await stuckStarted(liVariant, "li-key-f1");
    const bsVariant = await blueskyVariantDue("died before the answer (Bluesky)");
    await stuckStarted(bsVariant, "3kzzzzzzzzzzb");
    const summary = await p.resolve.resolveUnknownAttempts(blueskyCannotTell);
    expect(summary.markedUnknown).toBeGreaterThanOrEqual(2);

    const li1 = (await only(liVariant)).last;
    expect(li1).toMatchObject({ status: "unknown", error_code: "interrupted" });
    expect(String(li1.error_message)).toBe(
      "Spectravo stopped before it heard back from LinkedIn. The post may or may not have gone out. " +
        "Spectravo cannot look up your LinkedIn posts, so please open LinkedIn, go to your profile and look at Posts. Spectravo will not send it again by itself.",
    );
    expect(String(li1.error_message)).not.toMatch(FALSE_FOR_LINKEDIN);
    const bs = (await p.attempts(bsVariant))[0];
    expect(bs).toMatchObject({ status: "unknown", error_code: "interrupted" });
    expect(bs.error_message).toBe(OLD_BLUESKY);
  });

  it("F1 unexpected error: a crash inside the call -> LinkedIn says look at Posts; Bluesky keeps the OLD sentence byte for byte", async () => {
    const OLD_BLUESKY = "Spectravo hit an unexpected error while posting. The post may or may not have gone out. We are checking.";
    const boom = (platform: string) => {
      const real = getProvider(platform);
      return real ? { ...real, publish: async () => { throw new Error("boom"); } } : null;
    };
    const liVariant = await linkedinPostDueNow("boom (LinkedIn)");
    const before = li.postCount;
    await p.publish.publishVariant(liVariant, boom);
    expect(li.postCount).toBe(before); // the throwing stand-in never reached the fake
    const liAttempt = (await only(liVariant)).last;
    expect(liAttempt).toMatchObject({ status: "unknown", error_code: "internal_error" });
    expect(String(liAttempt.error_message)).toContain("look at Posts");
    expect(String(liAttempt.error_message)).not.toMatch(FALSE_FOR_LINKEDIN);

    const bsVariant = await blueskyVariantDue("boom (Bluesky)");
    await p.publish.publishVariant(bsVariant, boom);
    const bsAttempt = (await p.attempts(bsVariant))[0];
    expect(bsAttempt).toMatchObject({ status: "unknown", error_code: "internal_error" });
    expect(bsAttempt.error_message).toBe(OLD_BLUESKY);
  });

  it("F1 the 1-hour alert for LinkedIn: no 'Spectravo has been checking', no '@' before the display name, no profile link we cannot build; Bluesky's alert is the old one", async () => {
    const liVariant = await linkedinPostDueNow("stuck for an hour (LinkedIn)");
    li.postQueue.push("store-then-500");
    await p.publish.publishVariant(liVariant);
    const bsVariant = await blueskyVariantDue("stuck for an hour (Bluesky)");
    await stuckStarted(bsVariant, "3kzzzzzzzzzzc");
    await p.pool.query("update publish_attempts set status = 'unknown', finished_at = now(), error_code = 'timeout', error_message = 'x' where post_variant_id = $1", [bsVariant]);
    await p.resolve.resolveUnknownAttempts(blueskyCannotTell, 2 * 3_600_000); // both attempts are now "an hour old": the alerts are written

    const messages: Array<{ title: string; body: string; link: string }> = [];
    const config = { discordUrl: "http://127.0.0.1:9/api/webhooks/1/x", ntfy: null, appBaseUrl: "http://localhost:3000" };
    // the earlier tests of this file left alerts too, and one round leases at most 10: run rounds until nothing is left
    for (let round = 0; round < 10; round++) {
      const sent = await p.dispatch.dispatchAlerts(async (_channel, message) => (messages.push(message), { ok: true }), config);
      if (sent.sent + sent.retrying + sent.gaveUp === 0) break;
    }

    const liPostId = (await p.pool.query("select post_id from post_variants where id = $1", [liVariant])).rows[0].post_id;
    // M5a A5: the same post also has its own "please check" alert after five minutes (check_needed); this test is about the 1-hour one
    const mine = messages.find((m) => m.body.includes("stuck for an hour (LinkedIn)") && m.title.startsWith("Please check LinkedIn"));
    expect(messages.filter((m) => m.body.includes("stuck for an hour (LinkedIn)") && m.title === "LinkedIn did not confirm your post; please check")).toHaveLength(1);
    expect(mine, "the LinkedIn alert was sent").toBeDefined();
    expect(mine!.title).toBe("Please check LinkedIn: Spectravo cannot tell if a post went out");
    expect(mine!.body).toContain(`(to ${li.account.name})`);
    expect(mine!.body).not.toContain("@");
    expect(mine!.body).not.toMatch(FALSE_FOR_LINKEDIN);
    expect(mine!.body).not.toContain("Check your profile");
    expect(mine!.body).toContain("open LinkedIn, go to your profile and look at Posts");
    expect(mine!.body).toContain("Do not post it again until you have looked");
    expect(mine!.link).toBe(`http://localhost:3000/posts/${liPostId}`); // Spectravo's own page: no verified address for "my posts" exists

    const theirs = messages.find((m) => m.body.includes("stuck for an hour (Bluesky)"));
    expect(theirs, "the Bluesky alert was sent").toBeDefined();
    expect(theirs!.body).toContain("Bluesky never gave a clear answer and Spectravo has been checking for over an hour. It may or may not be live. Do not post it again until you have looked.");
    expect(theirs!.body).toContain("(to @");
    expect(theirs!.link).toMatch(/^https:\/\/bsky\.app\/profile\//);
  });
});
