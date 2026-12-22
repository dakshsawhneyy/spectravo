// S-168 G2 (Skeptic S-166): the Missed-because-the-login-ended sentence says "Reconnect LinkedIn" only while the login is STILL ended.
// Postgres + FakeLinkedIn, the REAL post-page loader + the page's own reading of a tab (shownOfTab) and the REAL alert dispatcher.
// The commonest road to this Missed is a reconnect that came too late: the person has just reconnected, so "Reconnect LinkedIn" would suggest it failed.
// Skipped when TEST_DATABASE_URL is not set (CI sets it).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { FakeLinkedIn } from "@/test-support/fake-linkedin";
import { runHealth } from "@/worker/jobs/health";
import { readAlertConfig, type AlertMessage } from "@/lib/alerts";
import { resumePaused } from "@/lib/connection-resume";
import { loadPostView } from "@/lib/post-view";
import { shownOfTab } from "@/lib/tab-shown";

const url = process.env.TEST_DATABASE_URL;
const DAY = 86_400_000;

describe.skipIf(!url)("S-168 G2: 'Reconnect LinkedIn' only while the login is still ended (Postgres + FakeLinkedIn)", () => {
  let p: Pipeline;
  const li = new FakeLinkedIn();
  let connId = "";

  async function login(): Promise<string> {
    const saved = await p.conns.saveOAuthConnection({
      workspaceId: p.workspaceId, userId: p.userId, platform: "linkedin",
      credentials: { accessToken: li.issueToken(), refreshToken: "", accountId: li.account.sub, accountLabel: li.account.name },
      tokenExpiresAt: new Date(Date.now() + 60 * DAY), hardExpiresAt: new Date(Date.now() + 60 * DAY), scopes: "openid profile w_member_social", refreshTokenOptional: true,
      afterSave: async (client, id) => {
        await resumePaused(client, { workspaceId: p.workspaceId, connectionId: id, getBoss: () => p.queue.getQueueSender() });
      },
    });
    if (!saved.ok) throw new Error(`login not saved: ${saved.reason}`);
    return saved.connectionId;
  }
  async function post(status: string, dueInMs: number, body: string) {
    const pr = await p.pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, $3, $4) returning id", [p.workspaceId, p.userId, randomUUID(), body]);
    const v = await p.pool.query(
      `insert into post_variants (workspace_id, post_id, connection_id, body, status, scheduled_at, scheduled_timezone)
       values ($1, $2, $3, $4, $5, now() + make_interval(secs => $6::double precision), 'UTC') returning id`,
      [p.workspaceId, pr.rows[0].id, connId, body, status, dueInMs / 1000],
    );
    return { id: v.rows[0].id as string, postId: pr.rows[0].id as string, body };
  }
  async function pageWords(v: { id: string; postId: string }) {
    const view = await loadPostView(p.workspaceId, v.postId);
    return shownOfTab(view!.tabs.find((t) => t.variantId === v.id)!, 15).detail;
  }
  async function alertFor(v: { body: string }): Promise<AlertMessage> {
    await p.pool.query("update alerts set status = 'sent' where workspace_id <> $1 and status = 'pending'", [p.workspaceId]);
    const got: AlertMessage[] = [];
    let rounds = 0;
    let round;
    do {
      round = await p.dispatch.dispatchAlerts(async (_c, m) => { got.push(m); return { ok: true }; }, readAlertConfig());
      rounds++;
    } while (round.sent > 0 && rounds < 10);
    const mine = got.filter((m) => m.title.includes("NOT posted") && m.body.includes(v.body.slice(0, 20)));
    expect(mine, "exactly one missed alert for this post").toHaveLength(1);
    return mine[0];
  }

  beforeAll(async () => {
    delete process.env.NTFY_TOPIC;
    process.env.DISCORD_WEBHOOK_URL = "http://127.0.0.1:9/api/webhooks/1/x";
    for (const m of ["log", "warn", "info", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {});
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
    await p.pool.query("delete from pgboss.job where name = $1 and data->>'variantId' in (select id::text from post_variants where workspace_id = $2)", [p.queue.PUBLISH_QUEUE, p.workspaceId]);
    await p.pool.query("update post_variants set status = 'cancelled', retry_at = null where workspace_id = $1 and status not in ('draft', 'cancelled')", [p.workspaceId]);
    await p.pool.query("delete from alerts where workspace_id = $1", [p.workspaceId]);
    await p.pool.query("update connections set status = 'active', status_reason = null, hard_expires_at = null where workspace_id = $1", [p.workspaceId]);
    connId = await login();
  });

  it("the reconnect came too late: the login works again, so the page and the alert say LinkedIn is connected again, never 'Reconnect LinkedIn'", async () => {
    const v = await post("paused", -40 * 60_000, "G2 reconnect came too late");
    await p.pool.query("update connections set status = 'expired', status_reason = 'token_expired' where id = $1", [connId]);
    await login(); // the reconnect: it writes the Missed post and its alert
    expect((await p.variant(v.id)).status).toBe("missed");
    expect((await p.pool.query("select status from connections where id = $1", [connId])).rows[0].status).toBe("active");

    const words = await pageWords(v);
    expect(words).toContain("LinkedIn login had ended and was not reconnected within 15 minutes");
    expect(words).toContain("LinkedIn is connected again, so you can post it now or pick a new time.");
    expect(words).not.toContain("Reconnect LinkedIn");
    const alert = await alertFor(v);
    expect(alert.body).toContain("your LinkedIn login had ended");
    expect(alert.body).toContain("LinkedIn is connected again, so you can post it now or pick a new time: ");
    expect(alert.body).not.toContain("Reconnect LinkedIn");
  });

  it("7-day aging on a login that is STILL ended: 'Reconnect LinkedIn' is right, and is said", async () => {
    const v = await post("paused", -8 * DAY, "G2 paused eight days");
    await p.pool.query("update connections set status = 'expired', status_reason = 'token_expired' where id = $1", [connId]);
    const r = await runHealth();
    expect(r.aged).toBeGreaterThanOrEqual(1);
    expect((await p.variant(v.id)).status).toBe("missed");

    const words = await pageWords(v);
    expect(words).toContain("Reconnect LinkedIn, then post it now or pick a new time.");
    expect(words).not.toContain("connected again");
    const alert = await alertFor(v);
    expect(alert.body).toContain("Reconnect LinkedIn, then post it now or pick a new time: ");
    expect(alert.body).not.toContain("connected again");
  });

  it("the words follow the login as it is NOW: aged while ended, then the person reconnects before the alert is sent: the alert and the page say it is connected again", async () => {
    const v = await post("paused", -8 * DAY, "G2 reconnected before the alert");
    await p.pool.query("update connections set status = 'expired', status_reason = 'token_expired' where id = $1", [connId]);
    await runHealth();
    expect((await p.variant(v.id)).status).toBe("missed");
    expect(await pageWords(v)).toContain("Reconnect LinkedIn, then");
    await login();
    expect(await pageWords(v)).toContain("LinkedIn is connected again");
    const alert = await alertFor(v);
    expect(alert.body).toContain("LinkedIn is connected again, so you can post it now or pick a new time: ");
  });

  it("a Missed post whose cause is the worker is untouched by this: no 'connected again', no 'Reconnect'", async () => {
    const v = await post("scheduled", -40 * 60_000, "G2 the worker was down");
    await p.sweep.sweepDue();
    expect((await p.variant(v.id)).status).toBe("missed");
    const words = await pageWords(v);
    expect(words).toContain("the worker was probably not running");
    expect(words).not.toMatch(/connected again|Reconnect/);
    const alert = await alertFor(v);
    expect(alert.body).not.toMatch(/connected again|Reconnect/);
  });
});
