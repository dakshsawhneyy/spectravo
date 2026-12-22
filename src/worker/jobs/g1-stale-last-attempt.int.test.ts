// S-168 G1 (Skeptic S-166): a stale 401 on the LAST attempt of the retry budget must not leave a Failed post that says "Spectravo will try again
// with the new login". Postgres + FakeLinkedIn. The post has 3 earlier failed attempts of this schedule; attempt 4 is on its way when the person
// reconnects, and LinkedIn answers 401 for the old login. The refusal was Spectravo's own doing (a replaced login), so it is not counted
// against the budget: the post is retried with the new login and goes out ONCE. Skipped when TEST_DATABASE_URL is not set (CI sets it).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { FakeLinkedIn } from "@/test-support/fake-linkedin";
import { resumePaused } from "@/lib/connection-resume";
import { shownOfTab } from "@/lib/tab-shown";
import { loadPostView } from "@/lib/post-view";
import { loadWeek } from "@/lib/week-load";
import { toWeekRow } from "@/lib/week-view";
import { MAX_ATTEMPTS } from "@/lib/retry-policy";
import { getProvider } from "@/providers";
import type { Provider } from "@/providers/types";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("S-168 G1: the stale-401 retry is not spent from the budget (Postgres + FakeLinkedIn)", () => {
  let p: Pipeline;
  const li = new FakeLinkedIn();
  let connId = "";

  async function login(): Promise<string> {
    const token = li.issueToken();
    const saved = await p.conns.saveOAuthConnection({
      workspaceId: p.workspaceId, userId: p.userId, platform: "linkedin",
      credentials: { accessToken: token, refreshToken: "", accountId: li.account.sub, accountLabel: li.account.name },
      tokenExpiresAt: new Date(Date.now() + 5_184_000_000), hardExpiresAt: new Date(Date.now() + 5_184_000_000), scopes: "openid profile w_member_social", refreshTokenOptional: true,
      afterSave: async (client, id) => {
        await resumePaused(client, { workspaceId: p.workspaceId, connectionId: id, getBoss: () => p.queue.getQueueSender() });
      },
    });
    if (!saved.ok) throw new Error(`login not saved: ${saved.reason}`);
    return saved.connectionId;
  }
  /** A due LinkedIn post that already has `earlier` failed attempts of THIS schedule (as if 429s). */
  async function postWithFailures(body: string, earlier: number) {
    const pr = await p.pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, $3, $4) returning id", [p.workspaceId, p.userId, randomUUID(), body]);
    const v = await p.pool.query(
      `insert into post_variants (workspace_id, post_id, connection_id, body, status, scheduled_at, scheduled_timezone)
       values ($1, $2, $3, $4, 'scheduled', now() - interval '1 second', 'UTC') returning id`,
      [p.workspaceId, pr.rows[0].id, connId, body],
    );
    const id = v.rows[0].id as string;
    for (let n = 1; n <= earlier; n++) {
      await p.pool.query(
        `insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, platform_key, error_code, error_message, finished_at)
         values ($1, $2, $3, $4, 'failed', $5, 'rate_limited', 'LinkedIn is busy. Nothing was posted.', now())`,
        [p.workspaceId, id, n, `${id}:${n}`, `li-test-${n}`],
      );
    }
    return id;
  }
  const providerWith = (during: (usedToken: string) => Promise<void>) => (platform: string): Provider | null => {
    const real = getProvider(platform);
    if (!real || platform !== "linkedin") return real;
    return { ...real, publish: async (input) => { await during(input.credentials.accessToken); return real.publish(input); } };
  };

  beforeAll(async () => {
    delete process.env.NTFY_TOPIC;
    process.env.DISCORD_WEBHOOK_URL = "http://127.0.0.1:9/api/webhooks/1/x";
    p = await setupPipeline();
    await li.start();
    process.env.LINKEDIN_BASE_URL = li.url;
  }, 60_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    delete process.env.DISCORD_WEBHOOK_URL;
    delete process.env.LINKEDIN_BASE_URL;
    await li.stop();
    await p?.cleanup();
  }, 60_000);
  beforeEach(async () => {
    vi.restoreAllMocks();
    for (const m of ["log", "error", "warn", "info"] as const) vi.spyOn(console, m).mockImplementation(() => {});
    await p.pool.query("delete from pgboss.job where name = $1 and data->>'variantId' in (select id::text from post_variants where workspace_id = $2)", [p.queue.PUBLISH_QUEUE, p.workspaceId]);
    await p.pool.query("update post_variants set status = 'cancelled', retry_at = null where workspace_id = $1 and status not in ('draft', 'cancelled')", [p.workspaceId]);
    await p.pool.query("delete from alerts where workspace_id = $1", [p.workspaceId]);
    await p.pool.query("update connections set status = 'active', status_reason = null, hard_expires_at = null where id = $1", [p.connectionId]);
    connId = await login();
    li.postQueue = [];
  });

  /** attempt `earlier + 1` is on its way; the person reconnects; LinkedIn refuses the old login. */
  async function staleOnAttempt(body: string, earlier: number) {
    const id = await postWithFailures(body, earlier);
    await p.publish.publishVariant(id, providerWith(async (used) => {
      await login();
      li.revokeToken(used);
    }));
    return id;
  }

  it("the last attempt of the budget (attempt 4 of 4): NOT Failed. The post is scheduled for a retry, no 'failed' alert, and the sentence 'will try again with the new login' is TRUE: the retry goes out ONCE", async () => {
    expect(MAX_ATTEMPTS).toBe(4);
    const id = await staleOnAttempt("g1 last attempt", MAX_ATTEMPTS - 1);
    const v = await p.variant(id);
    expect(v.status).toBe("scheduled");
    expect(v.retry_at).not.toBeNull();
    expect(Number(v.attempts_at_schedule)).toBe(1); // the refused attempt is not counted
    const a = await p.attempts(id);
    expect(a[a.length - 1]).toMatchObject({ attempt_number: MAX_ATTEMPTS, status: "failed", error_code: "login_replaced" });
    expect(a[a.length - 1].error_message).toContain("Spectravo will try again with the new login");
    expect((await p.alertRows(id)).map((x) => x.kind)).not.toContain("failed");
    expect(li.postsWithText("g1 last attempt")).toHaveLength(0);
    // the words on the page are now about a retry that exists. Read through the REAL loader and the page's own reading, the way the post page does (L1:
    // the sentence must count the way the budget counts: the 5th attempt is the 5th, never "attempt 4 of 4")
    const postId = (await p.pool.query("select post_id from post_variants where id = $1", [id])).rows[0].post_id as string;
    const tab = (await loadPostView(p.workspaceId, postId))!.tabs.find((t) => t.variantId === id)!;
    expect(tab).toMatchObject({ attemptNumber: MAX_ATTEMPTS, attemptsAtSchedule: 1 });
    const shown = shownOfTab(tab, 15);
    expect(shown.state).toBe("retrying");
    expect(shown.detail).toContain("Spectravo will try again at");
    expect(shown.detail).toContain("Attempt 4 did not go out");
    expect(shown.detail).toContain("(attempt 5, which is try 4 of the 4 Spectravo allows)");
    expect(shown.detail).not.toContain("attempt 4 of 4");
    // /week reads the same number through ITS loader
    const wk = await loadWeek(p.workspaceId, { start: new Date(Date.now() - 7 * 86_400_000), end: new Date(Date.now() + 7 * 86_400_000), isCurrent: true });
    const weekRow = toWeekRow(wk.rows.find((r) => r.variantId === id)!, { timeZone: "UTC", now: new Date(), graceMinutes: 15, maxAttempts: MAX_ATTEMPTS });
    expect(weekRow.detail).toContain("(attempt 5, which is try 4 of the 4 Spectravo allows)");

    // and it really does: the retry goes out with the NEW login, once
    await p.setRetryDue(id, -1000);
    await p.sweep.sweepDue();
    expect((await p.variant(id)).status).toBe("published");
    expect(li.postsWithText("g1 last attempt")).toHaveLength(1);
    expect((await p.attempts(id)).map((x) => x.status)).toEqual(["failed", "failed", "failed", "failed", "succeeded"]);
  });

  it("the budget is only NOT spent on that one refusal: after it, the post still has its remaining tries (3 more refused tries for another reason end Failed, as before)", async () => {
    const id = await staleOnAttempt("g1 budget kept", 1);
    expect(Number((await p.variant(id)).attempts_at_schedule)).toBe(1);
    // attempts 3, 4 and 5 are refused for an ordinary reason (LinkedIn busy). The budget counts from the base the stale refusal moved up by one,
    // so attempt 5 is the 4th counted try: it is the last one and ends Failed.
    for (let i = 0; i < 4; i++) {
      await p.setRetryDue(id, -1000);
      li.postQueue.push({ status: 429 });
      await p.sweep.sweepDue();
      if ((await p.variant(id)).status === "failed") break;
    }
    const v = await p.variant(id);
    expect(v.status).toBe("failed");
    expect((await p.alertRows(id)).map((x) => x.kind)).toContain("failed");
    expect(li.postsWithText("g1 budget kept")).toHaveLength(0);
  });

  it("an ordinary failure on the last attempt still ends Failed (the change is only for a refusal Spectravo caused)", async () => {
    const id = await postWithFailures("g1 ordinary last", MAX_ATTEMPTS - 1);
    li.postQueue.push({ status: 429 });
    await p.publish.publishVariant(id);
    const v = await p.variant(id);
    expect(v.status).toBe("failed");
    expect(Number(v.attempts_at_schedule)).toBe(0);
  });

  it("a refusal for the CURRENT login (nobody reconnected) still pauses the post, as before: no retry, no budget change", async () => {
    const id = await postWithFailures("g1 dead login", 1);
    await p.publish.publishVariant(id, providerWith(async (used) => { li.revokeToken(used); }));
    const v = await p.variant(id);
    expect(v.status).toBe("paused");
    expect(Number(v.attempts_at_schedule)).toBe(0);
  });
});
