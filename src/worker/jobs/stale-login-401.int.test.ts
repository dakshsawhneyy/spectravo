// M5a A3, S-165 F2 (Postgres + FakeLinkedIn): the end of a login is bound to the login that was USED.
// S-164 R10 (i): a post is claimed and its POST is on the way with token T1; the person finishes Reconnect (same row, token T2, active, 60 fresh
// days); LinkedIn answers 401 for T1. Before the fix that 401 expired the NEW login (its CAS was only `status = 'active'`): the posts were paused
// again and an alert said "Your LinkedIn login ended". Now `expireConnection` also compares the login the worker read (access_token_enc): a
// login that changed meanwhile is NOT expired and the 401 is stale: the post is retried like any refused post, no alert. The opposite order
// (the 401 comes first, the reconnect after) still pauses and resumes. Skipped when TEST_DATABASE_URL is not set (CI sets it).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { FakeLinkedIn } from "@/test-support/fake-linkedin";
import { runHealth } from "@/worker/jobs/health";
import { resumePaused } from "@/lib/connection-resume";
import { expireConnection } from "@/lib/connection-expiry";
import { getProvider } from "@/providers";
import type { Provider } from "@/providers/types";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("S-165 F2: an expiry only ever applies to the login that was used (Postgres + FakeLinkedIn)", () => {
  let p: Pipeline;
  const li = new FakeLinkedIn();
  let connId = "";
  let token = "";

  async function login(): Promise<string> {
    token = li.issueToken();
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
  async function post(body: string, dueInMs = -1000, status = "scheduled") {
    const pr = await p.pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, $3, $4) returning id", [p.workspaceId, p.userId, randomUUID(), body]);
    const v = await p.pool.query(
      `insert into post_variants (workspace_id, post_id, connection_id, body, status, scheduled_at, scheduled_timezone)
       values ($1, $2, $3, $4, $5, now() + make_interval(secs => $6::double precision), 'UTC') returning id`,
      [p.workspaceId, pr.rows[0].id, connId, body, status, dueInMs / 1000],
    );
    return v.rows[0].id as string;
  }
  const row = async (id: string) => p.variant(id);
  const conn = async () => (await p.pool.query("select * from connections where id = $1", [connId])).rows[0] as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const connAlerts = async () => (await p.pool.query("select * from alerts where connection_id = $1", [connId])).rows as Array<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const lastAttempt = async (id: string) => {
    const a = await p.attempts(id);
    return a[a.length - 1];
  };
  /** The real LinkedIn provider, but `during` runs after the worker has read its login and before LinkedIn answers: "the person reconnects while the POST is on its way". */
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

  it("R10 (i): LinkedIn answers 401 for the OLD token after the reconnect saved a new one: the NEW login stays active, nothing is paused, no 'login ended' alert; the post is retried and then goes out with the new login", async () => {
    const due = await post("stale 401 due", -1000);
    const sibling = await post("stale 401 sibling", 3_600_000);
    let oldToken = "";
    await p.publish.publishVariant(due, providerWith(async (used) => {
      oldToken = used;
      const again = await login(); // the person finishes Reconnect: the SAME row, a new token
      expect(again).toBe(connId);
      li.revokeToken(used); // LinkedIn answers 401 to the old token (UNKNOWN whether re-authorising does this: design 5a)
    }));
    expect(oldToken).not.toBe("");
    expect(oldToken).not.toBe(token);
    expect(li.postsWithText("stale 401 due")).toHaveLength(0); // the 401 refused it: nothing was posted

    // the login the person just made is untouched
    expect(await conn()).toMatchObject({ status: "active", status_reason: null });
    expect(await connAlerts()).toHaveLength(0); // no "Your LinkedIn login ended"
    // nothing is paused, the sibling is as it was
    expect((await row(sibling)).status).toBe("scheduled");
    // the refused post is settled like any refused post: back to scheduled with a retry time (not paused, not failed, no failed alert)
    const v = await row(due);
    expect(v.status).toBe("scheduled");
    expect(v.retry_at).not.toBeNull();
    expect((await p.alertRows(due)).map((x) => x.kind)).not.toContain("failed");
    const a = await lastAttempt(due);
    expect(a).toMatchObject({ status: "failed", error_code: "login_replaced" });
    expect(a.error_message).toContain("LinkedIn login was replaced");
    expect(a.error_message).toContain("try again with the new login");
    expect(a.error_message).not.toMatch(/token|401|oauth|secret/i);

    // and the retry is sent with the NEW login
    await p.setRetryDue(due, -1000);
    await p.sweep.sweepDue();
    expect((await row(due)).status).toBe("published");
    expect(li.postsWithText("stale 401 due")).toHaveLength(1);
    expect((await p.attempts(due)).map((x) => x.status)).toEqual(["failed", "succeeded"]);
    expect(await connAlerts()).toHaveLength(0);
  });

  it("the opposite order: the 401 comes first (its login is still the saved one), the reconnect after: expired + paused + ONE alert, then the reconnect resumes the post and the login stays active", async () => {
    const due = await post("401 before the reconnect", -1000);
    const sibling = await post("401 sibling", 3_600_000);
    await p.publish.publishVariant(due, providerWith(async (used) => { li.revokeToken(used); }));
    expect(await conn()).toMatchObject({ status: "expired", status_reason: "token_rejected" });
    expect((await row(due)).status).toBe("paused");
    expect((await row(sibling)).status).toBe("paused");
    expect(await connAlerts()).toHaveLength(1);
    expect(await lastAttempt(due)).toMatchObject({ status: "failed", error_code: "connection_expired" });

    await login(); // the reconnect, after
    expect(await conn()).toMatchObject({ status: "active", status_reason: null });
    expect((await row(due)).status).toBe("scheduled");
    expect((await row(sibling)).status).toBe("scheduled");
    await p.sweep.sweepDue();
    expect((await row(due)).status).toBe("published");
    expect(li.postsWithText("401 before the reconnect")).toHaveLength(1);
    expect(await connAlerts()).toHaveLength(1);
  });

  it("the end-date road is bound too: the claim read an active login whose end date had passed, the reconnect lands before the pause is written: the new login is NOT expired", async () => {
    const due = await post("end date passed, then reconnect", -1000);
    await p.pool.query("update connections set hard_expires_at = now() - interval '1 second' where id = $1", [connId]);
    const real = p.pool.query.bind(p.pool) as (...a: unknown[]) => Promise<unknown>;
    let fired = false;
    vi.spyOn(p.pool, "query").mockImplementation(((...args: unknown[]) => {
      const first = args[0] as string | { text?: string };
      const text = typeof first === "string" ? first : (first?.text ?? "");
      if (!fired && text.includes("end_date_passed")) {
        fired = true;
        return (async () => { const out = await real(...args); await login(); return out; })();
      }
      return real(...args);
    }) as never);
    const sent = li.requests.length;
    await p.publish.publishVariant(due);
    vi.restoreAllMocks();
    expect(fired).toBe(true);
    expect(li.requests.length).toBe(sent); // nothing was asked of LinkedIn
    expect(await conn()).toMatchObject({ status: "active", status_reason: null });
    expect(await connAlerts()).toHaveLength(0);
    expect((await row(due)).status).toBe("scheduled"); // retried with the new login, not paused on an active login
    expect(await lastAttempt(due)).toMatchObject({ status: "failed", error_code: "login_replaced" });
  });

  it("the login was ALREADY expired by someone else (health job) when the 401 for the old token arrives, even with a new token saved and expired again: still paused (the login really is unusable)", async () => {
    const due = await post("already expired when the 401 comes", -1000);
    await p.publish.publishVariant(due, providerWith(async (used) => {
      await p.pool.query("update connections set status = 'expired', status_reason = 'token_expired', access_token_enc = access_token_enc || 'x' where id = $1", [connId]);
      li.revokeToken(used);
    }));
    expect((await row(due)).status).toBe("paused");
    expect(await conn()).toMatchObject({ status: "expired", status_reason: "token_expired" }); // the other road's reason is kept
    expect(await lastAttempt(due)).toMatchObject({ status: "failed", error_code: "connection_expired" });
  });

  it("the health job still expires an ended login, and a 401 for the CURRENT token still expires it (the binding does not weaken the real cases)", async () => {
    const a = await post("health case", 3_600_000);
    await p.pool.query("update connections set hard_expires_at = now() - interval '1 second' where id = $1", [connId]);
    await runHealth();
    expect(await conn()).toMatchObject({ status: "expired", status_reason: "token_expired" });
    expect((await row(a)).status).toBe("paused");
    connId = await login();
    const b = await post("current token revoked", -1000);
    li.revokeToken(token);
    await p.publish.publishVariant(b);
    expect(await conn()).toMatchObject({ status: "expired", status_reason: "token_rejected" });
    expect((await row(b)).status).toBe("paused");
  });

  describe("expireConnection itself", () => {
    const withTx = async <T>(fn: (c: import("pg").PoolClient) => Promise<T>): Promise<T> => {
      const c = await p.pool.connect();
      try {
        await c.query("begin");
        const r = await fn(c);
        await c.query("commit");
        return r;
      } catch (e) {
        await c.query("rollback").catch(() => {});
        throw e;
      } finally {
        c.release();
      }
    };
    const keyOf = async () => (await p.pool.query("select access_token_enc from connections where id = $1", [connId])).rows[0].access_token_enc as string;

    it("the login it was told about: expired. A different login (the row was re-saved): NOT expired, loginChanged says why, nothing paused, no alert", async () => {
      const v = await post("bound", 3_600_000);
      const old = await keyOf();
      await login(); // a new login in the same row
      expect(await keyOf()).not.toBe(old);
      const r = await withTx((c) => expireConnection(c, { workspaceId: p.workspaceId, connectionId: connId, reason: "token_rejected", onlyIfLoginKey: old }));
      expect(r).toEqual({ flipped: false, paused: 0, loginChanged: true });
      expect(await conn()).toMatchObject({ status: "active" });
      expect((await row(v)).status).toBe("scheduled");
      expect(await connAlerts()).toHaveLength(0);

      const current = await keyOf();
      const r2 = await withTx((c) => expireConnection(c, { workspaceId: p.workspaceId, connectionId: connId, reason: "token_rejected", onlyIfLoginKey: current }));
      expect(r2).toMatchObject({ flipped: true, paused: 1 });
      expect(await conn()).toMatchObject({ status: "expired", status_reason: "token_rejected" });
    });

    it("no login given (the health job, as before): the old behaviour, and 'not flipped because already expired' is NOT reported as a changed login", async () => {
      await withTx((c) => expireConnection(c, { workspaceId: p.workspaceId, connectionId: connId, reason: "token_expired" }));
      const again = await withTx((c) => expireConnection(c, { workspaceId: p.workspaceId, connectionId: connId, reason: "token_expired", onlyIfLoginKey: "whatever" }));
      expect(again).toEqual({ flipped: false, paused: 0 });
    });
  });
});
