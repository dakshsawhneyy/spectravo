// M5a A3, S-165 F1 (Postgres): a paused post that ends Missed records its TRUE cause (the login ended), and every screen reads it:
// the post page loader, the /week loader and the urgent alert. Both A3 roads to Missed are covered: the reconnect that comes too late
// and the 7-day aging. A post that is Missed for another reason (the worker was down) keeps the old cause, also after a re-schedule.
// Skipped when TEST_DATABASE_URL is not set (CI sets it).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { FakeLinkedIn } from "@/test-support/fake-linkedin";
import { runHealth } from "@/worker/jobs/health";
import { readAlertConfig, type AlertMessage } from "@/lib/alerts";
import { resumePaused } from "@/lib/connection-resume";
import { loadPostView } from "@/lib/post-view";
import { loadWeek } from "@/lib/week-load";
import { describeVariant } from "@/lib/status";
import { toWeekRow } from "@/lib/week-view";
import { LOGIN_ENDED_MISSED_CODE } from "@/lib/missed-cause";

const url = process.env.TEST_DATABASE_URL;
const DAY = 86_400_000;
const WRONG_CAUSE = /worker|not running|probably/i;

describe.skipIf(!url)("S-165 F1: Missed after a pause says the login ended (Postgres + FakeLinkedIn)", () => {
  let p: Pipeline;
  const li = new FakeLinkedIn();
  let connId = "";

  async function login(): Promise<string> {
    const saved = await p.conns.saveOAuthConnection({
      workspaceId: p.workspaceId, userId: p.userId, platform: "linkedin",
      credentials: { accessToken: li.issueToken(), refreshToken: "", accountId: li.account.sub, accountLabel: li.account.name },
      tokenExpiresAt: new Date(Date.now() + 60 * DAY), hardExpiresAt: new Date(Date.now() + 60 * DAY), scopes: "openid profile w_member_social", refreshTokenOptional: true,
    });
    if (!saved.ok) throw new Error(`login not saved: ${saved.reason}`);
    return saved.connectionId;
  }
  async function reconnect() {
    let result: Awaited<ReturnType<typeof resumePaused>> | null = null;
    const saved = await p.conns.saveOAuthConnection({
      workspaceId: p.workspaceId, userId: p.userId, platform: "linkedin",
      credentials: { accessToken: li.issueToken(), refreshToken: "", accountId: li.account.sub, accountLabel: li.account.name },
      tokenExpiresAt: new Date(Date.now() + 60 * DAY), hardExpiresAt: new Date(Date.now() + 60 * DAY), scopes: "openid profile w_member_social", refreshTokenOptional: true,
      afterSave: async (client, id) => {
        result = await resumePaused(client, { workspaceId: p.workspaceId, connectionId: id, getBoss: () => p.queue.getQueueSender() });
      },
    });
    if (!saved.ok) throw new Error(`reconnect refused: ${saved.reason}`);
    return result as unknown as Awaited<ReturnType<typeof resumePaused>>;
  }
  async function post(status: string, dueInMs: number, body = `S165 post ${randomUUID().slice(0, 8)}`) {
    const pr = await p.pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, $3, $4) returning id", [p.workspaceId, p.userId, randomUUID(), body]);
    const v = await p.pool.query(
      `insert into post_variants (workspace_id, post_id, connection_id, body, status, scheduled_at, scheduled_timezone)
       values ($1, $2, $3, $4, $5, now() + make_interval(secs => $6::double precision), 'UTC') returning id`,
      [p.workspaceId, pr.rows[0].id, connId, body, status, dueInMs / 1000],
    );
    return { id: v.rows[0].id as string, postId: pr.rows[0].id as string, body };
  }
  const row = async (id: string) => (await p.pool.query("select * from post_variants where id = $1", [id])).rows[0] as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const attempts = async (id: string) => (await p.pool.query("select * from publish_attempts where post_variant_id = $1 order by attempt_number", [id])).rows as Array<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any

  /** What the post page and /week show for this variant, from the REAL loaders and the REAL describers. */
  async function screens(v: { id: string; postId: string }) {
    const view = await loadPostView(p.workspaceId, v.postId);
    const tab = view!.tabs.find((t) => t.variantId === v.id)!;
    const page = describeVariant({
      status: tab.status, externalUrl: tab.externalUrl, attempt: tab.attemptStatus ? { status: tab.attemptStatus, errorMessage: tab.attemptError } : null,
      scheduledAt: tab.scheduledAt, scheduledTimezone: tab.scheduledTimezone, retryAt: tab.retryAt, attemptCount: tab.attemptNumber ?? 0, maxAttempts: 4, graceMinutes: 15,
      platform: tab.platform ?? undefined, missedLoginEnded: tab.missedLoginEnded,
    });
    const now = new Date();
    const wk = await loadWeek(p.workspaceId, { start: new Date(now.getTime() - 30 * DAY), end: new Date(now.getTime() + 30 * DAY), isCurrent: true });
    const wrow = wk.rows.find((r) => r.variantId === v.id)!;
    const week = toWeekRow(wrow, { timeZone: "UTC", now, graceMinutes: 15, maxAttempts: 4 });
    return { tab, page, wrow, week };
  }
  /** The urgent alert for this post, built and "sent" by the real dispatcher. */
  async function alertFor(v: { id: string }): Promise<AlertMessage> {
    await p.pool.query("update alerts set status = 'sent' where workspace_id <> $1 and status = 'pending'", [p.workspaceId]); // other test files' leftovers are not part of this test (test DB only)
    const body = (await p.pool.query("select body from post_variants where id = $1", [v.id])).rows[0].body as string;
    const got: AlertMessage[] = [];
    let rounds = 0;
    let round;
    do {
      round = await p.dispatch.dispatchAlerts(async (_c, m) => { got.push(m); return { ok: true }; }, readAlertConfig());
      rounds++;
    } while (round.sent > 0 && rounds < 10);
    const mine = got.filter((m) => m.title.includes("NOT posted") && m.body.includes(body.slice(0, 20)));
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
    connId = await login();
  });

  it("reconnect too late: Missed, with the cause recorded; the post page, /week and the alert all say the login ended, never 'the worker'", async () => {
    const v = await post("paused", -40 * 60_000, "S165 reconnect came too late");
    const r = await reconnect();
    expect(r).toEqual({ resumed: 0, missed: 1 });
    expect((await row(v.id)).status).toBe("missed");

    const a = await attempts(v.id);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ status: "failed", error_code: LOGIN_ENDED_MISSED_CODE, attempt_number: 1, external_post_id: null });
    expect(a[0].error_message).toContain("LinkedIn login had ended");

    const s = await screens(v);
    expect(s.tab.missedLoginEnded).toBe(true);
    expect(s.wrow.missedLoginEnded).toBe(true);
    for (const detail of [s.page.detail, s.week.detail ?? ""]) {
      expect(detail).toContain("LinkedIn login had ended");
      expect(detail).not.toMatch(WRONG_CAUSE);
    }
    const alert = await alertFor(v);
    expect(alert.body).toContain("your LinkedIn login had ended");
    expect(alert.body).not.toMatch(WRONG_CAUSE);
    expect(alert.body).not.toContain("@");
    expect(alert.body).toContain(`(to ${li.account.name})`);
    expect(alert.urgent).toBe(true);
  });

  it("paused for more than 7 days: the health job makes it Missed with the same recorded cause, on all three screens", async () => {
    const v = await post("paused", -(8 * DAY), "S165 paused eight days");
    // the realistic state: the login ended and was never reconnected, so the post is paused on an EXPIRED login (on an active one the S-165 F3 net would judge it)
    await p.pool.query("update connections set status = 'expired', status_reason = 'token_expired' where id = $1", [connId]);
    const r = await runHealth();
    expect(r.aged).toBeGreaterThanOrEqual(1); // it is the 7-day AGING that made it Missed, not the safety net
    expect((await row(v.id)).status).toBe("missed");
    const a = await attempts(v.id);
    expect(a.map((x) => [x.status, x.error_code])).toEqual([["failed", LOGIN_ENDED_MISSED_CODE]]);

    const s = await screens(v);
    expect(s.tab.missedLoginEnded).toBe(true);
    expect(s.page.detail).toContain("LinkedIn login had ended");
    expect(s.page.detail).not.toMatch(WRONG_CAUSE);
    expect(s.week.detail).toContain("LinkedIn login had ended");
    expect(s.week.detail).not.toMatch(WRONG_CAUSE);
    const alert = await alertFor(v);
    expect(alert.body).toContain("your LinkedIn login had ended");
    expect(alert.body).not.toMatch(WRONG_CAUSE);
  });

  it("a post that was paused by a refused attempt (claim-side pause) gets the same cause when it ends Missed: the marker is the newest attempt, after the earlier one", async () => {
    const v = await post("paused", -40 * 60_000, "S165 had an earlier failed attempt");
    await p.pool.query(
      "insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, error_code, error_message, finished_at) values ($1, $2, 1, $3, 'failed', 'connection_expired', 'Your LinkedIn login ended before this was sent. Nothing was posted.', now())",
      [p.workspaceId, v.id, `${v.id}:1`],
    );
    await reconnect();
    const a = await attempts(v.id);
    expect(a.map((x) => [x.attempt_number, x.error_code])).toEqual([[1, "connection_expired"], [2, LOGIN_ENDED_MISSED_CODE]]);
    expect((await screens(v)).page.detail).toContain("LinkedIn login had ended and was not reconnected");
  });

  it("a Missed post whose cause is the worker (never paused) keeps the old words on the page and /week, and no marker is written", async () => {
    const v = await post("scheduled", -40 * 60_000, "S165 the worker was down");
    await p.sweep.sweepDue();
    expect((await row(v.id)).status).toBe("missed");
    expect(await attempts(v.id)).toHaveLength(0);
    const s = await screens(v);
    expect(s.tab.missedLoginEnded).toBe(false);
    expect(s.page.detail).toContain("(the worker was probably not running)");
    expect(s.week.detail).toContain("(it was probably not running)");
    const alert = await alertFor(v);
    expect(alert.body).toContain("(the worker was probably not running)");
    expect(alert.body).not.toContain("@"); // still a display name, so still no "@"
    expect(alert.body).not.toContain("had ended");
  });

  it("re-scheduled after the login cause and missed again because the worker was down: the OLD cause is not shown (the marker belongs to the earlier schedule)", async () => {
    const v = await post("paused", -40 * 60_000, "S165 missed twice");
    await reconnect();
    expect((await screens(v)).page.detail).toContain("LinkedIn login had ended");
    // "Post it now" on the Missed tab, through the real moveToScheduled; then the clock moves on and the sweeper misses it for the worker's sake
    const moved = await p.reschedule({ workspaceId: p.workspaceId, variantId: v.id, at: { kind: "now" } });
    expect(moved.ok).toBe(true);
    await p.pool.query("delete from pgboss.job where name = $1 and data->>'variantId' = $2", [p.queue.PUBLISH_QUEUE, v.id]); // no worker is running in this test
    await p.setDue(v.id, -40 * 60_000);
    await p.sweep.sweepDue();
    expect((await row(v.id)).status).toBe("missed");
    const s = await screens(v);
    expect(s.tab.missedLoginEnded).toBe(false);
    expect(s.page.detail).toContain("(the worker was probably not running)");
    expect(s.week.detail).toContain("(it was probably not running)");
  });

  it("the marker is written once: a second reconnect and a second health run add nothing", async () => {
    const v = await post("paused", -40 * 60_000, "S165 once only");
    await reconnect();
    await reconnect();
    await runHealth();
    expect((await attempts(v.id)).filter((x) => x.error_code === LOGIN_ENDED_MISSED_CODE)).toHaveLength(1);
  });

  it("Bluesky is untouched: its failed attempt and its Missed words do not change", async () => {
    // a Bluesky post missed by the sweeper (worker down) has no marker and the old sentence
    const pr = await p.pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, $3, 'S165 bluesky') returning id", [p.workspaceId, p.userId, randomUUID()]);
    const bv = await p.pool.query(
      "insert into post_variants (workspace_id, post_id, connection_id, body, status, scheduled_at, scheduled_timezone) values ($1, $2, $3, 'S165 bluesky', 'scheduled', now() - interval '40 minutes', 'UTC') returning id",
      [p.workspaceId, pr.rows[0].id, p.connectionId],
    );
    await p.sweep.sweepDue();
    const s = await screens({ id: bv.rows[0].id, postId: pr.rows[0].id });
    expect(s.page.detail).toContain("(the worker was probably not running)");
    expect(s.tab.missedLoginEnded).toBe(false);
    expect(await attempts(bv.rows[0].id)).toHaveLength(0);
  });
});
