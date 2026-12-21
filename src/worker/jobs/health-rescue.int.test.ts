// M5a A3, S-165 F3 (Postgres + FakeLinkedIn): the safety net for a pause that lands on a login that is ACTIVE again.
// S-164 R10 (ii): the claim read the login as `expired` (verdict: pause), the person's reconnect committed before the pause was written (its resume
// found nothing: the post was `publishing`), then the pause was written: a paused post on an active login, which nothing healed except a second
// reconnect or 7 days. Now the health job also runs the reconnect's own rule (resumePaused) for paused posts of ACTIVE pausing logins: still
// never late silently (inside the grace of its own time -> back to `scheduled`; later -> Missed + the one alert, with the login as cause).
// Skipped when TEST_DATABASE_URL is not set (CI sets it).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { FakeLinkedIn } from "@/test-support/fake-linkedin";
import { resumeStrandedPaused, runHealth } from "@/worker/jobs/health";
import { resumePaused } from "@/lib/connection-resume";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("S-165 F3: paused posts of an ACTIVE login are given back by the health job (Postgres + FakeLinkedIn)", () => {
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
  async function post(body: string, dueInMs: number, status = "scheduled", connection?: string) {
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
  const jobCount = async (id: string) => (await p.jobs(id)).length;

  /** R10 (ii) for real: the claim reads `expired`, the reconnect commits, THEN the pause is written. Returns the variant id (paused, on an active login). */
  async function strandedPost(body: string, dueInMs = -1000): Promise<string> {
    const id = await post(body, dueInMs);
    await p.pool.query("update connections set status = 'expired', status_reason = 'token_expired' where id = $1", [connId]);
    const real = p.pool.query.bind(p.pool) as (...a: unknown[]) => Promise<unknown>;
    let fired = false;
    const spy = vi.spyOn(p.pool, "query").mockImplementation(((...args: unknown[]) => {
      const first = args[0] as string | { text?: string };
      const text = typeof first === "string" ? first : (first?.text ?? "");
      if (!fired && text.includes("end_date_passed")) {
        fired = true;
        return (async () => { const out = await real(...args); await login(); return out; })();
      }
      return real(...args);
    }) as never);
    try {
      await p.publish.publishVariant(id);
    } finally {
      spy.mockRestore();
    }
    expect(fired).toBe(true);
    return id;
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
    li.postQueue = [];
  });

  it("R10 (ii) is real: the claim saw 'expired', the reconnect committed first, and the post ends PAUSED on an ACTIVE login (the anomaly the net exists for)", async () => {
    const id = await strandedPost("stranded one");
    expect((await conn()).status).toBe("active");
    expect((await row(id)).status).toBe("paused");
    expect(await jobCount(id)).toBe(0);
  });

  it("the health job gives it back: due inside the grace -> scheduled with a job, and it goes out ONCE (never twice); the login is untouched", async () => {
    const id = await strandedPost("stranded, inside the grace", -1000);
    const r = await runHealth();
    expect(r.expired).toBe(0);
    expect(r.rescued).toBeGreaterThanOrEqual(1);
    const v = await row(id);
    expect(v.status).toBe("scheduled");
    expect(v.retry_at).toBeNull();
    expect(await jobCount(id)).toBe(1);
    expect(await conn()).toMatchObject({ status: "active", status_reason: null });

    await p.sweep.sweepDue();
    expect((await row(id)).status).toBe("published");
    expect(li.postsWithText("stranded, inside the grace")).toHaveLength(1);
    // a second and third run find nothing to do
    await runHealth();
    await runHealth();
    expect(li.postsWithText("stranded, inside the grace")).toHaveLength(1);
    expect(await jobCount(id)).toBe(1);
  });

  it("a stranded post due in the future waits for its own time (job with startAfter), a late one becomes Missed with the login as cause and ONE missed alert, never sent", async () => {
    // (the end state of R10 (ii), written directly: a second real reconnect would itself resume the first post)
    const future = await post("stranded, in the future", 2 * 3_600_000, "paused");
    const late = await post("stranded, forty minutes late", -40 * 60_000, "paused");
    expect((await row(future)).status).toBe("paused");
    expect((await row(late)).status).toBe("paused");
    const sent = li.postCount;
    const r = await resumeStrandedPaused();
    expect(r.resumed).toBeGreaterThanOrEqual(1);
    expect(r.missed).toBeGreaterThanOrEqual(1);

    const f = await row(future);
    expect(f.status).toBe("scheduled");
    const jf = await p.jobs(future);
    expect(jf).toHaveLength(1);
    expect(Math.abs(new Date(jf[0].start_after).getTime() - new Date(f.scheduled_at).getTime())).toBeLessThan(1500);

    expect((await row(late)).status).toBe("missed");
    expect(await jobCount(late)).toBe(0);
    const attempts = await p.attempts(late);
    expect(attempts[attempts.length - 1]).toMatchObject({ status: "failed", error_code: "login_ended_missed" }); // the true cause (F1)
    await resumeStrandedPaused();
    await runHealth();
    const missedAlerts = (await p.alertRows(late)).filter((x) => x.kind === "missed");
    expect(missedAlerts).toHaveLength(1); // once
    await p.sweep.sweepDue();
    expect(li.postCount).toBe(sent); // nothing was sent: the future post waits, the late one is never sent
    expect(li.postsWithText("stranded, forty minutes late")).toHaveLength(0);
  });

  it("only ACTIVE logins: a paused post on an EXPIRED login stays paused (it waits for the reconnect), and a login whose end date has passed is expired, not resumed", async () => {
    const id = await post("waiting for a reconnect", -1000, "paused");
    await p.pool.query("update connections set status = 'expired', status_reason = 'token_expired' where id = $1", [connId]);
    await resumeStrandedPaused();
    await runHealth();
    expect((await row(id)).status).toBe("paused");
    expect(await jobCount(id)).toBe(0);

    connId = await login();
    const b = await post("end date passed", -1000, "paused");
    await p.pool.query("update connections set hard_expires_at = now() - interval '1 second' where id = $1", [connId]);
    await runHealth();
    expect(await conn()).toMatchObject({ status: "expired", status_reason: "token_expired" });
    expect((await row(b)).status).toBe("paused");
    expect(await jobCount(b)).toBe(0);
    expect(await connAlerts()).toHaveLength(1);
  });

  it("gated on pausesOnExpiry: a paused Bluesky row on an active login is left alone (contrived: Bluesky never pauses)", async () => {
    const id = await post("a paused bluesky row", -1000, "paused", p.connectionId);
    await resumeStrandedPaused();
    await runHealth();
    expect((await row(id)).status).toBe("paused");
    expect(await jobCount(id)).toBe(0);
  });
});
