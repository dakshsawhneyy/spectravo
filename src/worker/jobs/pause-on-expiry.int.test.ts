// M5a A3 (S-163), the PUBLISH-WORKER half of design 5c, through the real worker code (publishVariant, sweeper, health job) against a real
// Postgres and FakeLinkedIn over HTTP: row "Claim races the health job" (test 12), row "Platform says the token is dead" (LinkedIn 401), the
// retry-chain note, and the proof that Bluesky does none of it (decision D8). Skipped when TEST_DATABASE_URL is not set (CI sets it).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { FakeLinkedIn } from "@/test-support/fake-linkedin";
import { assertNoSecrets } from "@/test-support/no-secrets";
import { runHealth } from "@/worker/jobs/health";
import { resumePaused } from "@/lib/connection-resume";
import { readAlertConfig, type AlertMessage } from "@/lib/alerts";
import { getProvider } from "@/providers";
import type { Provider } from "@/providers/types";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("A3 in the publish worker: claim race, a platform 401, retry chain, Bluesky untouched (Postgres + FakeLinkedIn)", () => {
  let p: Pipeline;
  const li = new FakeLinkedIn();
  let connId = "";
  let token = "";
  const logged: string[] = [];

  async function login(): Promise<string> {
    token = li.issueToken();
    const saved = await p.conns.saveOAuthConnection({
      workspaceId: p.workspaceId,
      userId: p.userId,
      platform: "linkedin",
      credentials: { accessToken: token, refreshToken: "", accountId: li.account.sub, accountLabel: li.account.name },
      tokenExpiresAt: new Date(Date.now() + 5_184_000_000),
      hardExpiresAt: new Date(Date.now() + 5_184_000_000),
      scopes: "openid profile w_member_social",
      refreshTokenOptional: true,
      afterSave: async (client, id) => {
        await resumePaused(client, { workspaceId: p.workspaceId, connectionId: id, getBoss: () => p.queue.getQueueSender() });
      },
    });
    if (!saved.ok) throw new Error(`login not saved: ${saved.reason}`);
    return saved.connectionId;
  }
  /** A LinkedIn variant, scheduled, due `dueInMs` from the DATABASE clock (negative = already due). */
  async function post(body: string, dueInMs = -1000, status = "scheduled", connection?: string) {
    const pr = await p.pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, $3, $4) returning id", [p.workspaceId, p.userId, randomUUID(), body]);
    const v = await p.pool.query(
      `insert into post_variants (workspace_id, post_id, connection_id, body, status, scheduled_at, scheduled_timezone)
       values ($1, $2, $3, $4, $5, now() + make_interval(secs => $6::double precision), 'UTC') returning id`,
      [p.workspaceId, pr.rows[0].id, connection ?? connId, body, status, dueInMs / 1000],
    );
    return v.rows[0].id as string;
  }
  const row = async (id: string) => p.variant(id);
  const conn = async () => (await p.pool.query("select * from connections where id = $1", [connId])).rows[0] as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const connAlerts = async () => (await p.pool.query("select * from alerts where connection_id = $1", [connId])).rows as Array<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const endLogin = () => p.pool.query("update connections set hard_expires_at = now() - interval '1 second' where id = $1", [connId]);
  const lastAttempt = async (id: string) => {
    const a = await p.attempts(id);
    return a[a.length - 1];
  };

  beforeAll(async () => {
    delete process.env.NTFY_TOPIC;
    process.env.DISCORD_WEBHOOK_URL = "http://127.0.0.1:9/api/webhooks/1/x";
    for (const m of ["log", "error", "warn", "info"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(" ")));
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
    for (const m of ["log", "error", "warn", "info"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(" ")));
    await p.pool.query("delete from pgboss.job where name = $1 and data->>'variantId' in (select id::text from post_variants where workspace_id = $2)", [p.queue.PUBLISH_QUEUE, p.workspaceId]);
    await p.pool.query("update post_variants set status = 'cancelled', retry_at = null where workspace_id = $1 and status not in ('draft', 'cancelled')", [p.workspaceId]);
    await p.pool.query("delete from alerts where workspace_id = $1", [p.workspaceId]);
    await p.pool.query("update connections set status = 'active', status_reason = null, hard_expires_at = null where id = $1", [p.connectionId]);
    connId = await login();
    li.postQueue = [];
  });

  /** Run `before`/`after` around the connection read that callProvider does (the first query that selects `end_date_passed`), once. */
  function aroundTheConnectionRead(hooks: { before?: () => Promise<void>; after?: () => Promise<void> }) {
    const real = p.pool.query.bind(p.pool) as (...a: unknown[]) => Promise<unknown>;
    let fired = false;
    vi.spyOn(p.pool, "query").mockImplementation(((...args: unknown[]) => {
      const first = args[0] as string | { text?: string };
      const text = typeof first === "string" ? first : (first?.text ?? "");
      if (!fired && text.includes("end_date_passed")) {
        fired = true;
        return (async () => {
          await hooks.before?.();
          const out = await real(...args);
          await hooks.after?.();
          return out;
        })();
      }
      return real(...args);
    }) as never);
    return () => fired;
  }

  // ---------------------------------------------------------------------------------------------------------------------------------
  describe("claim races the health job (design 5c; test 12)", () => {
    it("test 12, order 1: the post is claimed, THEN the health job ends the login: the post ends paused (not failed), nothing is sent, no retry budget used, no failed alert, ONE account alert", async () => {
      const id = await post("claimed one second before the health job");
      const sibling = await post("a sibling that is still waiting", 3_600_000);
      const sent = li.requests.length;
      const fired = aroundTheConnectionRead({
        before: async () => {
          // the claim is already committed: the variant is `publishing` and an attempt `started` exists
          expect((await row(id)).status).toBe("publishing");
          expect((await lastAttempt(id)).status).toBe("started");
          await endLogin();
          const h = await runHealth();
          expect(h.expired).toBe(1);
          // the health job paused the SIBLING but did not touch the post that is being sent
          expect((await row(id)).status).toBe("publishing");
        },
      });
      expect(await p.publish.publishVariant(id)).toBe("claimed-and-finished");
      expect(fired()).toBe(true);
      vi.restoreAllMocks();

      expect(li.requests.length).toBe(sent); // nothing was sent to LinkedIn
      const v = await row(id);
      expect(v.status).toBe("paused");
      expect(v.retry_at).toBeNull();
      const a = await p.attempts(id);
      expect(a).toHaveLength(1);
      expect(a[0]).toMatchObject({ status: "failed", error_code: "connection_expired" });
      expect(String(a[0].error_message)).toMatch(/paused, not lost/);
      expect((await row(sibling)).status).toBe("paused");
      expect((await p.alertRows(id)).map((x) => x.kind)).not.toContain("failed");
      expect(await connAlerts()).toHaveLength(1);
      expect(await conn()).toMatchObject({ status: "expired", status_reason: "token_expired" });

      // the retry budget was not used: after the reconnect the post is sent as attempt 2 and counts from 1 used attempt
      await login();
      expect((await row(id)).attempts_at_schedule).toBe(1);
      await p.sweep.sweepDue();
      expect((await row(id)).status).toBe("published");
      expect(li.postsWithText("claimed one second before the health job")).toHaveLength(1);
    });

    it("test 12, order 2: the worker read the login as active, THEN it ended (health job) and LinkedIn answers 401: paused, still exactly ONE account alert, the health job's reason is kept", async () => {
      const id = await post("read as active, then it ended");
      const fired = aroundTheConnectionRead({
        after: async () => {
          await endLogin();
          li.revokeToken(token);
          const h = await runHealth();
          expect(h.expired).toBe(1);
        },
      });
      await p.publish.publishVariant(id);
      expect(fired()).toBe(true);
      vi.restoreAllMocks();

      expect(li.postsWithText("read as active, then it ended")).toHaveLength(0);
      expect((await row(id)).status).toBe("paused");
      expect(await lastAttempt(id)).toMatchObject({ status: "failed", error_code: "connection_expired" });
      expect(await connAlerts()).toHaveLength(1); // the 401 road found the login already expired and wrote nothing more
      expect((await conn()).status_reason).toBe("token_expired");
      expect((await p.alertRows(id)).map((x) => x.kind)).not.toContain("failed");
    });

    it("the claim sees an ended login before the health job has run (end date passed, status still active): no request, the post is paused, THIS call expires the login and writes the one alert", async () => {
      const id = await post("the end date passed five minutes ago");
      await endLogin();
      const sent = li.requests.length;
      await p.publish.publishVariant(id);
      expect(li.requests.length).toBe(sent);
      expect((await row(id)).status).toBe("paused");
      expect(await conn()).toMatchObject({ status: "expired", status_reason: "token_expired" });
      expect(await connAlerts()).toHaveLength(1);
      // the health job that comes next finds nothing more to do
      expect(await runHealth()).toEqual({ expired: 0, paused: 0, aged: 0 });
      expect(await connAlerts()).toHaveLength(1);
    });

    it("the connection is already expired when the claim looks: paused with code connection_expired, and NO second account alert", async () => {
      const id = await post("login already expired");
      await p.pool.query("update connections set status = 'expired', status_reason = 'token_expired' where id = $1", [connId]);
      await p.publish.publishVariant(id);
      expect((await row(id)).status).toBe("paused");
      expect(await lastAttempt(id)).toMatchObject({ status: "failed", error_code: "connection_expired" });
      expect(await connAlerts()).toHaveLength(0); // somebody else expired it and wrote its alert; this road writes none
      expect((await p.alertRows(id)).map((x) => x.kind)).not.toContain("failed");
    });

    it("a `revoked` login pauses too (it needs a reconnect just the same)", async () => {
      const id = await post("login revoked");
      await p.pool.query("update connections set status = 'revoked' where id = $1", [connId]);
      await p.publish.publishVariant(id);
      expect((await row(id)).status).toBe("paused");
    });

    it("two deliveries of the same job at the same moment: one claims and pauses, the other skips; one attempt, one pause", async () => {
      const id = await post("two deliveries");
      await p.pool.query("update connections set status = 'expired' where id = $1", [connId]);
      const r = await Promise.all([p.publish.publishVariant(id), p.publish.publishVariant(id)]);
      expect(r.sort()).toEqual(["claimed-and-finished", "skipped"]);
      expect((await p.attempts(id))).toHaveLength(1);
      expect((await row(id)).status).toBe("paused");
    });
  });

  // ---------------------------------------------------------------------------------------------------------------------------------
  describe("the platform says the login is dead (LinkedIn 401, LA-08)", () => {
    it("a revoked token: LinkedIn answers 401, nothing is written, the post is paused, the login is expired (token_rejected), its other posts are paused, ONE alert, no 'failed' alert", async () => {
      const id = await post("the token was revoked");
      const sibling = await post("waiting behind it", 3_600_000);
      const retrying = await post("was in its retry chain", -4 * 60_000);
      await p.pool.query("update post_variants set retry_at = now() + interval '5 minutes' where id = $1", [retrying]);
      li.revokeToken(token);
      const before = li.postCount;
      await p.publish.publishVariant(id);
      expect(li.postCount - before).toBe(1); // the one request LinkedIn refused
      expect(li.postsWithText("the token was revoked")).toHaveLength(0);

      expect((await row(id)).status).toBe("paused");
      expect(await lastAttempt(id)).toMatchObject({ status: "failed", error_code: "connection_expired" });
      expect(await conn()).toMatchObject({ status: "expired", status_reason: "token_rejected" });
      expect((await row(sibling)).status).toBe("paused");
      const r = await row(retrying);
      expect(r.status).toBe("paused");
      expect(r.retry_at).toBeNull();
      expect(await connAlerts()).toHaveLength(1);
      expect((await p.alertRows(id)).map((x) => x.kind)).not.toContain("failed");

      // a second post that is claimed afterwards does not even ask LinkedIn
      const later = await post("claimed after the 401");
      const sent = li.requests.length;
      await p.publish.publishVariant(later);
      expect(li.requests.length).toBe(sent);
      expect((await row(later)).status).toBe("paused");
      expect(await connAlerts()).toHaveLength(1);
    });

    it("a refused post that is not about the login (400 too long, 429 busy) is NOT paused: it fails / retries exactly as in A2", async () => {
      const a = await post("bad request");
      li.postQueue.push({ status: 400 });
      await p.publish.publishVariant(a);
      expect((await row(a)).status).toBe("failed");
      const b = await post("busy");
      li.postQueue.push({ status: 429 });
      await p.publish.publishVariant(b);
      const vb = await row(b);
      expect(vb.status).toBe("scheduled");
      expect(vb.retry_at).not.toBeNull();
      expect((await conn()).status).toBe("active");
      expect(await connAlerts()).toHaveLength(0);
    });
  });

  // ---------------------------------------------------------------------------------------------------------------------------------
  describe("retry chain (design 5c 'Retry chain note'; test 46)", () => {
    it("a post in its retry chain when the login ends is paused with no retry time; after a reconnect INSIDE the grace of its own time it goes out once", async () => {
      const id = await post("retried then paused", -1000);
      li.postQueue.push({ status: 429 });
      await p.publish.publishVariant(id);
      const retried = await row(id);
      expect(retried).toMatchObject({ status: "scheduled" });
      expect(retried.retry_at).not.toBeNull();
      await endLogin();
      await runHealth();
      const paused = await row(id);
      expect(paused.status).toBe("paused");
      expect(paused.retry_at).toBeNull();
      expect(new Date(paused.scheduled_at).getTime()).toBe(new Date(retried.scheduled_at).getTime());

      await login(); // reconnect: resume runs in the same transaction
      expect((await row(id)).status).toBe("scheduled");
      await p.sweep.sweepDue();
      expect((await row(id)).status).toBe("published");
      expect((await p.attempts(id)).map((a) => a.status)).toEqual(["failed", "succeeded"]);
      expect(li.postsWithText("retried then paused")).toHaveLength(1);
    });

    it("... and a reconnect OUTSIDE the grace of its own time makes it Missed: it is never sent late, whatever its retry time had been", async () => {
      const id = await post("retried, paused, too late", -1000);
      li.postQueue.push({ status: 429 });
      await p.publish.publishVariant(id);
      await endLogin();
      await runHealth();
      await p.pool.query("update post_variants set scheduled_at = now() - interval '40 minutes' where id = $1", [id]);
      const sent = li.postCount;
      await login();
      expect((await row(id)).status).toBe("missed");
      await p.sweep.sweepDue();
      await p.sweep.sweepDue();
      expect(li.postCount).toBe(sent);
      expect(li.postsWithText("retried, paused, too late")).toHaveLength(0);
      expect((await p.alertRows(id)).map((x) => x.kind)).toContain("missed");
    });
  });

  // ---------------------------------------------------------------------------------------------------------------------------------
  describe("Bluesky is untouched (decision D8): gated on pausesOnExpiry", () => {
    it("a Bluesky post whose login is not active still FAILS with connection_inactive and a 'failed' alert; nothing is paused, no account alert", async () => {
      const made = await p.scheduled("bluesky, login ended", -1000);
      const bsky = (await p.pool.query("select id from post_variants where workspace_id = $1 and post_id = $2 and connection_id = $3", [p.workspaceId, made.postId, p.connectionId])).rows[0].id as string;
      await p.setDue(bsky, -1000); // p.scheduled() moves only ONE of the post's variants (there is a LinkedIn tab too): pick ours by connection
      const other = await p.scheduled("another bluesky post", 3_600_000);
      await p.pool.query("update connections set status = 'expired' where id = $1", [p.connectionId]);
      try {
        await p.publish.publishVariant(bsky);
        expect((await row(bsky)).status).toBe("failed");
        expect(await lastAttempt(bsky)).toMatchObject({ status: "failed", error_code: "connection_inactive", error_message: "The account needs to be reconnected. Nothing was posted." });
        expect((await p.alertRows(bsky)).map((x) => x.kind)).toContain("failed");
        expect((await p.pool.query("select status from post_variants where post_id = $1 and connection_id is not null", [other.postId])).rows.every((r) => r.status === "scheduled")).toBe(true);
        expect((await p.pool.query("select count(*)::int as n from alerts where connection_id = $1", [p.connectionId])).rows[0].n).toBe(0);
      } finally {
        await p.pool.query("update connections set status = 'active' where id = $1", [p.connectionId]);
      }
    });

    it("a LinkedIn-shaped provider that does NOT ask for pausing is treated like before M5: its 401 fails the post and the login is left alone; an inactive login fails with connection_inactive", async () => {
      const real = getProvider("linkedin")!;
      const noPause: Provider = { ...real, capabilities: { ...real.capabilities, pausesOnExpiry: false } };
      const providerFor = (platform: string) => (platform === "linkedin" ? noPause : getProvider(platform));
      const a = await post("401 without the gate");
      li.revokeToken(token);
      await p.publish.publishVariant(a, providerFor);
      expect((await row(a)).status).toBe("failed");
      expect(await lastAttempt(a)).toMatchObject({ error_code: "connection_expired" });
      expect((await conn()).status).toBe("active");
      expect(await connAlerts()).toHaveLength(0);
      const b = await post("inactive without the gate");
      await p.pool.query("update connections set status = 'expired' where id = $1", [connId]);
      await p.publish.publishVariant(b, providerFor);
      expect((await row(b)).status).toBe("failed");
      expect(await lastAttempt(b)).toMatchObject({ error_code: "connection_inactive" });
      await p.pool.query("update connections set hard_expires_at = now() - interval '1 second', status = 'active' where id = $1", [connId]);
      const c = await post("end date passed without the gate");
      const sent = li.requests.length;
      await p.publish.publishVariant(c, providerFor);
      expect(li.requests.length).toBe(sent + 1); // without the gate the date means nothing: the request is made
      expect((await conn()).status).toBe("active");
    });
  });

  // ---------------------------------------------------------------------------------------------------------------------------------
  describe("what is said, and what is never said", () => {
    it("the account alert says what happened and how many posts are paused, never 'failed', never a token; the same for the stored attempt sentence and the logs", async () => {
      const a = await post("one", 3_600_000);
      const b = await post("two", 3_600_000);
      await endLogin();
      li.revokeToken(token);
      await runHealth();
      // dispatchAlerts reads the WHOLE database: alerts that other test files left pending are not part of this test (test DB only)
      await p.pool.query("update alerts set status = 'sent' where workspace_id <> $1 and status = 'pending'", [p.workspaceId]);
      const sentTo: AlertMessage[] = [];
      let rounds = 0;
      let round;
      do {
        round = await p.dispatch.dispatchAlerts(async (_channel, message) => {
          sentTo.push(message);
          return { ok: true };
        }, readAlertConfig());
        rounds++;
      } while (round.sent > 0 && rounds < 10);
      const mine = sentTo.filter((m) => m.title === "Your LinkedIn login ended");
      expect(mine).toHaveLength(1);
      expect(mine[0].body).toContain("2 posts that were waiting for LinkedIn are paused, not lost. Reconnect to resume them");
      expect(mine[0].body).toContain(`login for ${li.account.name} no longer works`); // a display name: no '@' in front of it
      expect(mine[0].body).not.toContain("@");
      expect(mine[0].link).toMatch(/\/connect\/linkedin$/);
      expect(mine[0].urgent).toBe(true);
      for (const m of sentTo) expect(`${m.title} ${m.body} ${m.link}`).not.toMatch(/did not go out|failed|try again|retry/i);

      const everything = [
        logged.join("\n"),
        JSON.stringify(sentTo),
        JSON.stringify((await p.pool.query("select * from alerts where workspace_id = $1", [p.workspaceId])).rows),
        JSON.stringify((await p.pool.query("select * from connections where id = $1", [connId])).rows.map((r) => ({ ...r, access_token_enc: "[column]" }))),
      ].join("\n");
      assertNoSecrets(everything, Object.fromEntries([["the token", token], ...li.issued.map((v, i) => [`issued ${i}`, v]), ["bluesky password", p.fake.appPassword]]), "alerts, logs, attempts and connection rows");
      expect([a, b].length).toBe(2);
    });
  });
});
