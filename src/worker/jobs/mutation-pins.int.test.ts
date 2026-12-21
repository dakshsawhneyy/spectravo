// M5a A3, S-165 F4 (Postgres + FakeLinkedIn): two Skeptic mutants (S-164 X2, X13) survived the S-163 tests. These tests kill them.
//   X2  health.ts: `onlyIfEndDatePassed: true` -> `false` at the call site (R11). The SQL rule inside expireConnection was pinned (M11), but not
//       that the health job PASSES it: a reconnect that lands between the job's SELECT and its flip would then expire the FRESH login.
//   X13 send-alerts.ts: the `paused_count` loses `and p.status = 'paused'`: the alert then counts every post of the login (cancelled, published ...).
// Skipped when TEST_DATABASE_URL is not set (CI sets it).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { FakeLinkedIn } from "@/test-support/fake-linkedin";
import { expireEndedLogins, runHealth } from "@/worker/jobs/health";
import { resumePaused } from "@/lib/connection-resume";
import { readAlertConfig, type AlertMessage } from "@/lib/alerts";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("S-165 F4: the two surviving mutants are pinned (Postgres + FakeLinkedIn)", () => {
  let p: Pipeline;
  const li = new FakeLinkedIn();
  let connId = "";

  async function login(): Promise<string> {
    const saved = await p.conns.saveOAuthConnection({
      workspaceId: p.workspaceId, userId: p.userId, platform: "linkedin",
      credentials: { accessToken: li.issueToken(), refreshToken: "", accountId: li.account.sub, accountLabel: li.account.name },
      tokenExpiresAt: new Date(Date.now() + 5_184_000_000), hardExpiresAt: new Date(Date.now() + 5_184_000_000), scopes: "openid profile w_member_social", refreshTokenOptional: true,
      afterSave: async (client, id) => {
        await resumePaused(client, { workspaceId: p.workspaceId, connectionId: id, getBoss: () => p.queue.getQueueSender() });
      },
    });
    if (!saved.ok) throw new Error(`login not saved: ${saved.reason}`);
    return saved.connectionId;
  }
  async function post(body: string, dueInMs: number, status: string, connection?: string) {
    const pr = await p.pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, $3, $4) returning id", [p.workspaceId, p.userId, randomUUID(), body]);
    const v = await p.pool.query(
      `insert into post_variants (workspace_id, post_id, connection_id, body, status, scheduled_at, scheduled_timezone, published_at, external_post_id, external_url)
       values ($1, $2, $3, $4, $5, now() + make_interval(secs => $6::double precision), 'UTC',
               case when $5 = 'published' then now() else null end, case when $5 = 'published' then 'urn:li:share:1' else null end, case when $5 = 'published' then 'https://example.test/p/1' else null end)
       returning id`,
      [p.workspaceId, pr.rows[0].id, connection ?? connId, body, status, dueInMs / 1000],
    );
    return v.rows[0].id as string;
  }
  const row = async (id: string) => p.variant(id);
  const conn = async () => (await p.pool.query("select * from connections where id = $1", [connId])).rows[0] as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const connAlerts = async () => (await p.pool.query("select * from alerts where connection_id = $1", [connId])).rows as Array<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** The account alert messages the real dispatcher would send for THIS workspace's login. */
  async function sentAccountAlerts(): Promise<AlertMessage[]> {
    await p.pool.query("update alerts set status = 'sent' where workspace_id <> $1 and status = 'pending'", [p.workspaceId]); // other test files' leftovers (test DB only)
    const got: AlertMessage[] = [];
    let rounds = 0;
    let round;
    do {
      round = await p.dispatch.dispatchAlerts(async (_c, m) => { got.push(m); return { ok: true }; }, readAlertConfig());
      rounds++;
    } while (round.sent > 0 && rounds < 10);
    return got.filter((m) => m.title === "Your LinkedIn login ended");
  }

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
  });

  describe("X2: the health job passes the end-date rule (R11)", () => {
    it("a reconnect lands between the job's SELECT and its flip: the FRESH login stays active, its posts stay scheduled, no alert", async () => {
      const posts = [await post("r11 a", 3_600_000, "scheduled"), await post("r11 b", 3_600_001, "scheduled"), await post("r11 c", 3_600_002, "scheduled")];
      await p.pool.query("update connections set hard_expires_at = now() - interval '1 second' where id = $1", [connId]);
      const real = p.pool.query.bind(p.pool) as (...a: unknown[]) => Promise<unknown>;
      let fired = false;
      vi.spyOn(p.pool, "query").mockImplementation(((...args: unknown[]) => {
        const first = args[0] as string | { text?: string };
        const text = typeof first === "string" ? first : (first?.text ?? "");
        if (!fired && text.includes("order by hard_expires_at limit")) {
          fired = true;
          // the job's SELECT has seen the ended login; the person finishes Reconnect before the job's flip
          return (async () => { const out = await real(...args); await login(); return out; })();
        }
        return real(...args);
      }) as never);
      let r;
      try {
        r = await expireEndedLogins();
      } finally {
        vi.restoreAllMocks();
      }
      expect(fired).toBe(true);
      expect(r).toEqual({ expired: 0, paused: 0 });
      const c = await conn();
      expect(c).toMatchObject({ status: "active", status_reason: null });
      expect(new Date(c.hard_expires_at).getTime()).toBeGreaterThan(Date.now() + 30 * 86_400_000); // the NEW login's own end date, untouched
      for (const id of posts) expect((await row(id)).status).toBe("scheduled");
      expect(await connAlerts()).toHaveLength(0);
    });

    it("the same race through the whole health job (runHealth), and the job still ends a login that really ended", async () => {
      const id = await post("r11 whole job", 3_600_000, "scheduled");
      await p.pool.query("update connections set hard_expires_at = now() - interval '1 second' where id = $1", [connId]);
      const real = p.pool.query.bind(p.pool) as (...a: unknown[]) => Promise<unknown>;
      let fired = false;
      vi.spyOn(p.pool, "query").mockImplementation(((...args: unknown[]) => {
        const first = args[0] as string | { text?: string };
        const text = typeof first === "string" ? first : (first?.text ?? "");
        if (!fired && text.includes("order by hard_expires_at limit")) {
          fired = true;
          return (async () => { const out = await real(...args); await login(); return out; })();
        }
        return real(...args);
      }) as never);
      try {
        await runHealth();
      } finally {
        vi.restoreAllMocks();
      }
      expect(await conn()).toMatchObject({ status: "active" });
      expect((await row(id)).status).toBe("scheduled");
      expect(await connAlerts()).toHaveLength(0);

      // control: no reconnect -> the login really ended -> it IS expired by the same job
      await p.pool.query("update connections set hard_expires_at = now() - interval '1 second' where id = $1", [connId]);
      await runHealth();
      expect(await conn()).toMatchObject({ status: "expired", status_reason: "token_expired" });
      expect((await row(id)).status).toBe("paused");
      expect(await connAlerts()).toHaveLength(1);
    });
  });

  describe("X13: the alert counts only the PAUSED posts of THIS login", () => {
    it("2 paused + a cancelled + a published + a failed + a paused row on another login of the workspace: the alert says 2", async () => {
      await post("paused one", 3_600_000, "scheduled");
      await post("paused two", 7_200_000, "scheduled");
      await post("cancelled", 3_600_000, "cancelled");
      await post("published", -3_600_000, "published");
      await post("failed", -3_600_000, "failed");
      await post("paused on bluesky", 3_600_000, "paused", p.connectionId); // contrived: another connection of the same workspace
      await p.pool.query("update connections set hard_expires_at = now() - interval '1 second' where id = $1", [connId]);
      await runHealth();
      const alerts = await sentAccountAlerts();
      expect(alerts).toHaveLength(1);
      expect(alerts[0].body).toContain("2 posts that were waiting for LinkedIn are paused, not lost. Reconnect to resume them");
      expect(alerts[0].body).not.toMatch(/\b[3-9] posts/);
    });

    it("1 paused among others: 'post that was' (singular); 0 paused among others: 'No posts were waiting'", async () => {
      await post("the only paused one", 3_600_000, "scheduled");
      await post("cancelled", 3_600_000, "cancelled");
      await post("published", -3_600_000, "published");
      await p.pool.query("update connections set hard_expires_at = now() - interval '1 second' where id = $1", [connId]);
      await runHealth();
      const one = await sentAccountAlerts();
      expect(one).toHaveLength(1);
      expect(one[0].body).toContain("1 post that was waiting for LinkedIn is paused, not lost. Reconnect to resume it");

      // a new login, a new ending, with only non-paused posts around
      connId = await login();
      await p.pool.query("update post_variants set status = 'cancelled' where workspace_id = $1 and connection_id = $2 and status not in ('cancelled', 'published', 'failed')", [p.workspaceId, connId]);
      await post("another cancelled", 3_600_000, "cancelled");
      await p.pool.query("update connections set hard_expires_at = now() - interval '2 days' where id = $1", [connId]);
      await runHealth();
      const none = await sentAccountAlerts();
      expect(none).toHaveLength(1);
      expect(none[0].body).toContain("No posts were waiting for LinkedIn.");
    });
  });
});
