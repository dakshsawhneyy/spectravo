// M5a A3 (S-163): the pause / resume / health rules of design 5c, against a REAL Postgres (TEST_DATABASE_URL, already migrated) and
// FakeLinkedIn over HTTP. Test rows of design section 10: 11 (health job), 13 (reconnect, three due times), 46 (paused words + aging), and the
// table rows "While paused", "Paused for a long time", "Retry chain note". The publish-worker half (claim race, 401) is in
// src/worker/jobs/pause-on-expiry.int.test.ts; the reconnect through the real callback is in src/lib/oauth/callback-resume.int.test.ts.
// Skipped when TEST_DATABASE_URL is not set (CI sets it).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { FakeLinkedIn } from "@/test-support/fake-linkedin";
import { ageOutPausedPosts, expireEndedLogins, runHealth, PAUSED_MAX_AGE_DAYS } from "@/worker/jobs/health";
import { enqueueConnectionAlerts } from "@/lib/alerts";
import { expireConnection } from "@/lib/connection-expiry";
import { resumePaused } from "@/lib/connection-resume";
import { cancelVariant } from "@/lib/schedule";
import { settlePaused } from "@/worker/jobs/settle";
import { getProvider } from "@/providers";

const url = process.env.TEST_DATABASE_URL;
const DAY = 86_400_000;

describe.skipIf(!url)("A3: a login that ends pauses its posts, a reconnect gives them back (Postgres + FakeLinkedIn)", () => {
  let p: Pipeline;
  const li = new FakeLinkedIn();
  let connId = "";

  async function login(endsInMs = 60 * DAY): Promise<string> {
    const saved = await p.conns.saveOAuthConnection({
      workspaceId: p.workspaceId,
      userId: p.userId,
      platform: "linkedin",
      credentials: { accessToken: li.issueToken(), refreshToken: "", accountId: li.account.sub, accountLabel: li.account.name },
      tokenExpiresAt: new Date(Date.now() + endsInMs),
      hardExpiresAt: new Date(Date.now() + endsInMs),
      scopes: "openid profile w_member_social",
      refreshTokenOptional: true,
    });
    if (!saved.ok) throw new Error(`login not saved: ${saved.reason}`);
    return saved.connectionId;
  }
  const boss = () => p.queue.getQueueSender();
  /** The reconnect, the way the callback does it: save + resume in ONE transaction. */
  async function reconnect(endsInMs = 60 * DAY) {
    let result: Awaited<ReturnType<typeof resumePaused>> | null = null;
    const saved = await p.conns.saveOAuthConnection({
      workspaceId: p.workspaceId,
      userId: p.userId,
      platform: "linkedin",
      credentials: { accessToken: li.issueToken(), refreshToken: "", accountId: li.account.sub, accountLabel: li.account.name },
      tokenExpiresAt: new Date(Date.now() + endsInMs),
      hardExpiresAt: new Date(Date.now() + endsInMs),
      scopes: "openid profile w_member_social",
      refreshTokenOptional: true,
      afterSave: async (client, id) => {
        result = await resumePaused(client, { workspaceId: p.workspaceId, connectionId: id, getBoss: boss });
      },
    });
    if (!saved.ok) throw new Error(`reconnect refused: ${saved.reason}`);
    return result as unknown as Awaited<ReturnType<typeof resumePaused>>;
  }
  /** One post, one variant on the LinkedIn login, written straight into the table. `dueInMs` is relative to the DATABASE clock. */
  async function post(status: string, dueInMs: number, o: { retryInMs?: number; attempts?: number; body?: string; connection?: string } = {}) {
    const body = o.body ?? `A3 post ${randomUUID().slice(0, 8)}`;
    const pr = await p.pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, $3, $4) returning id", [p.workspaceId, p.userId, randomUUID(), body]);
    const v = await p.pool.query(
      `insert into post_variants (workspace_id, post_id, connection_id, body, status, scheduled_at, scheduled_timezone, retry_at)
       values ($1, $2, $3, $4, $5, now() + make_interval(secs => $6::double precision), 'UTC',
               case when $7::double precision is null then null else now() + make_interval(secs => $7::double precision) end) returning id`,
      [p.workspaceId, pr.rows[0].id, o.connection ?? connId, body, status, dueInMs / 1000, o.retryInMs === undefined ? null : o.retryInMs / 1000],
    );
    const id = v.rows[0].id as string;
    for (let n = 1; n <= (o.attempts ?? 0); n++) {
      await p.pool.query(
        "insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, error_code, error_message, finished_at) values ($1, $2, $3, $4, 'failed', 'rate_limited', 'LinkedIn is limiting. Nothing was posted.', now())",
        [p.workspaceId, id, n, `${id}:${n}`],
      );
    }
    return { id, body };
  }
  const row = async (id: string) => (await p.pool.query("select * from post_variants where id = $1", [id])).rows[0] as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const conn = async () => (await p.pool.query("select * from connections where id = $1", [connId])).rows[0] as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const connAlerts = async () => (await p.pool.query("select * from alerts where connection_id = $1 order by created_at", [connId])).rows as Array<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const postAlerts = async (kind: string) => (await p.pool.query("select * from alerts where workspace_id = $1 and post_variant_id is not null and kind = $2", [p.workspaceId, kind])).rows as Array<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** The login's end date passes (`ago` apart so that two endings in one test are two different dates, as two real logins would be). */
  const endLogin = (ago = "1 second") => p.pool.query("update connections set hard_expires_at = now() - $2::interval where id = $1", [connId, ago]);
  const sendJobs = async (id: string) => (await p.jobs(id)).length;

  beforeAll(async () => {
    delete process.env.NTFY_TOPIC;
    process.env.DISCORD_WEBHOOK_URL = "http://127.0.0.1:9/api/webhooks/1/x"; // a channel must exist for an alert row to be written; nothing is dispatched here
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
    // every test starts from: an active LinkedIn login that ends in 60 days, no LinkedIn post, no alert, no job
    await p.pool.query("delete from pgboss.job where name = $1 and data->>'variantId' in (select id::text from post_variants where workspace_id = $2)", [p.queue.PUBLISH_QUEUE, p.workspaceId]);
    await p.pool.query("update post_variants set status = 'cancelled', retry_at = null where workspace_id = $1 and status not in ('draft', 'cancelled')", [p.workspaceId]);
    await p.pool.query("delete from alerts where workspace_id = $1", [p.workspaceId]);
    connId = await login();
    li.postQueue = [];
  });

  // ---------------------------------------------------------------------------------------------------------------------------------
  describe("health job (design 5c row 'Health job'; test 11)", () => {
    it("test 11: the end date passes with 3 posts scheduled: all 3 paused (time kept), the login is expired/token_expired, ONE alert, no failed alert, ZERO requests to LinkedIn", async () => {
      const a = await post("scheduled", 3_600_000);
      const b = await post("scheduled", 2 * 3_600_000);
      const c = await post("scheduled", -60_000); // due a minute ago and not yet sent
      const before = await Promise.all([a, b, c].map((x) => row(x.id)));
      const requests = li.requests.length;
      await endLogin();

      const r = await runHealth();
      expect(r).toEqual({ expired: 1, paused: 3, aged: 0 });
      expect(li.requests.length).toBe(requests); // nothing was asked of LinkedIn

      const cn = await conn();
      expect(cn).toMatchObject({ status: "expired", status_reason: "token_expired" });
      for (const [i, x] of [a, b, c].entries()) {
        const now = await row(x.id);
        expect(now.status).toBe("paused");
        expect(now.retry_at).toBeNull();
        expect(new Date(now.scheduled_at).getTime()).toBe(new Date(before[i].scheduled_at).getTime()); // the person's time is untouched
        expect(now.body).toBe(before[i].body);
      }
      const alerts = await connAlerts();
      expect(alerts).toHaveLength(1); // one channel configured -> one row
      expect(alerts[0]).toMatchObject({ kind: "connection_expired", post_variant_id: null, channel: "discord" });
      expect(await postAlerts("failed")).toHaveLength(0);
    });

    it("alert deduped: the job runs every 5 minutes for ever, but ONE expiry is ONE alert (10 runs, 1 row)", async () => {
      await post("scheduled", 3_600_000);
      await endLogin();
      for (let i = 0; i < 10; i++) await runHealth();
      expect(await connAlerts()).toHaveLength(1);
      expect((await conn()).status).toBe("expired");
    });

    it("alert deduped across the two roads in: expireConnection called a second time (claim race / 401 / health, whoever is second) flips nothing and writes nothing", async () => {
      const a = await post("scheduled", 3_600_000);
      const client = await p.pool.connect();
      try {
        await client.query("begin");
        const first = await expireConnection(client, { workspaceId: p.workspaceId, connectionId: connId, reason: "token_rejected" });
        const second = await expireConnection(client, { workspaceId: p.workspaceId, connectionId: connId, reason: "token_expired" });
        await client.query("commit");
        expect(first).toEqual({ flipped: true, paused: 1 });
        expect(second).toEqual({ flipped: false, paused: 0 });
      } finally {
        client.release();
      }
      expect(await connAlerts()).toHaveLength(1);
      expect((await conn()).status_reason).toBe("token_rejected"); // the first one's reason stays
      expect((await row(a.id)).status).toBe("paused");
    });

    it("the key of the alert is one expiry (the login's end date), not one call: a second ending after a reconnect is a NEW alert", async () => {
      await post("scheduled", 3_600_000);
      await endLogin("1 day");
      await runHealth();
      expect(await connAlerts()).toHaveLength(1);
      await reconnect();
      await post("scheduled", 3_600_000);
      await endLogin("2 days");
      await runHealth();
      expect(await connAlerts()).toHaveLength(2);
    });

    it("one login episode = one alert key: if the same login is flipped twice (status reset by hand), the second flip writes no second alert; and the same key written twice is one row", async () => {
      await post("scheduled", 3_600_000);
      await endLogin("1 day");
      await runHealth();
      expect(await connAlerts()).toHaveLength(1);
      await p.pool.query("update connections set status = 'active', status_reason = null where id = $1", [connId]); // an operator undoes it; the end date is the same
      await runHealth();
      expect((await conn()).status).toBe("expired");
      expect(await connAlerts()).toHaveLength(1);
      // and at the alert writer itself: the same key is one row, however many times it is written
      const client = await p.pool.connect();
      try {
        for (let i = 0; i < 3; i++) await enqueueConnectionAlerts(client, { workspaceId: p.workspaceId, connectionId: connId, kind: "connection_expired", discriminator: "same-key" });
      } finally {
        client.release();
      }
      expect((await connAlerts()).filter((a) => String(a.dedupe_key).includes("same-key"))).toHaveLength(1);
    });

    it("the health job's own rule is inside the flip: a login that was reconnected a moment ago (end date in the future) is NOT expired by a stale health round", async () => {
      await post("scheduled", 3_600_000);
      const client = await p.pool.connect();
      try {
        await client.query("begin");
        const r = await expireConnection(client, { workspaceId: p.workspaceId, connectionId: connId, reason: "token_expired", onlyIfEndDatePassed: true });
        await client.query("commit");
        expect(r).toEqual({ flipped: false, paused: 0 });
      } finally {
        client.release();
      }
      expect((await conn()).status).toBe("active");
      expect(await connAlerts()).toHaveLength(0);
    });

    it("a login that ends later, or has no end date, is left alone; so is a post that is already being sent", async () => {
      const a = await post("scheduled", 3_600_000);
      const sending = await post("publishing", -1000);
      expect(await runHealth()).toEqual({ expired: 0, paused: 0, aged: 0 });
      await p.pool.query("update connections set hard_expires_at = null where id = $1", [connId]);
      expect(await runHealth()).toEqual({ expired: 0, paused: 0, aged: 0 });
      expect((await row(a.id)).status).toBe("scheduled");
      await endLogin();
      await runHealth();
      expect((await row(sending.id)).status).toBe("publishing"); // the publish worker settles it, not the health job
      expect((await row(a.id)).status).toBe("paused");
    });

    it("a post inside its 1 / 5 / 15 minute retry chain is paused too: retry_at is cleared, scheduled_at stays", async () => {
      const r = await post("scheduled", -3 * 60_000, { retryInMs: 2 * 60_000, attempts: 1 });
      const was = await row(r.id);
      expect(was.retry_at).not.toBeNull();
      await endLogin();
      await runHealth();
      const now = await row(r.id);
      expect(now.status).toBe("paused");
      expect(now.retry_at).toBeNull();
      expect(new Date(now.scheduled_at).getTime()).toBe(new Date(was.scheduled_at).getTime());
    });

    it("only THIS login's posts are paused: another platform's scheduled post in the same workspace stays scheduled", async () => {
      const li1 = await post("scheduled", 3_600_000);
      const bsky = await post("scheduled", 3_600_000, { connection: p.connectionId });
      await endLogin();
      await runHealth();
      expect((await row(li1.id)).status).toBe("paused");
      expect((await row(bsky.id)).status).toBe("scheduled");
    });

    it("BLUESKY IS UNTOUCHED (D8): a Bluesky login whose end date is in the past is not expired and its posts are not paused", async () => {
      const bsky = await post("scheduled", 3_600_000, { connection: p.connectionId });
      await p.pool.query("update connections set hard_expires_at = now() - interval '1 day' where id = $1", [p.connectionId]);
      try {
        expect(await runHealth()).toEqual({ expired: 0, paused: 0, aged: 0 });
        expect((await p.pool.query("select status from connections where id = $1", [p.connectionId])).rows[0].status).toBe("active");
        expect((await row(bsky.id)).status).toBe("scheduled");
        // the gate is the provider's `pausesOnExpiry`, so a provider that does not ask for it is never touched, whatever its platform name
        const noPause = (platform: string) => (platform === "linkedin" ? { ...getProvider("linkedin")!, capabilities: { ...getProvider("linkedin")!.capabilities, pausesOnExpiry: false } } : getProvider(platform));
        await endLogin();
        expect(await expireEndedLogins(noPause)).toEqual({ expired: 0, paused: 0 });
        expect((await conn()).status).toBe("active");
      } finally {
        await p.pool.query("update connections set hard_expires_at = null where id = $1", [p.connectionId]);
      }
    });
  });

  // ---------------------------------------------------------------------------------------------------------------------------------
  describe("reconnect (design 5c row 'Reconnect succeeds'; test 13)", () => {
    it("test 13: due in 2 h -> scheduled with a job that waits for its time; due 5 min ago -> scheduled and goes out; due 40 min ago -> missed + the missed alert; NOTHING is posted late", async () => {
      const future = await post("paused", 2 * 3_600_000);
      const inGrace = await post("paused", -5 * 60_000, { body: "inside the grace window" });
      const tooLate = await post("paused", -40 * 60_000, { body: "forty minutes late" });
      const sent = li.postCount;

      const r = await reconnect();
      expect(r).toEqual({ resumed: 2, missed: 1 });
      expect(await conn()).toMatchObject({ status: "active", status_reason: null });

      expect((await row(future.id)).status).toBe("scheduled");
      expect((await row(inGrace.id)).status).toBe("scheduled");
      const late = await row(tooLate.id);
      expect(late.status).toBe("missed");
      expect(late.retry_at).toBeNull();

      // a fresh queue job each; the future one waits for its time, the in-grace one runs now
      const jf = await p.jobs(future.id);
      const jg = await p.jobs(inGrace.id);
      expect(jf).toHaveLength(1);
      expect(jg).toHaveLength(1);
      expect(Math.abs(new Date(jf[0].start_after).getTime() - new Date((await row(future.id)).scheduled_at).getTime())).toBeLessThan(1500);
      expect(new Date(jg[0].start_after).getTime()).toBeLessThanOrEqual(Date.now() + 1000);
      expect(await sendJobs(tooLate.id)).toBe(0);

      // the missed alert is the existing one (kind 'missed', about the post), written once
      const missed = await postAlerts("missed");
      expect(missed).toHaveLength(1);
      expect(missed[0].post_variant_id).toBe(tooLate.id);

      // the worker (sweeper) sends the in-grace post only; the late one is never sent, the future one waits
      await p.sweep.sweepDue();
      expect((await row(inGrace.id)).status).toBe("published");
      expect(li.postCount - sent).toBe(1);
      expect(li.postsWithText("inside the grace window")).toHaveLength(1);
      expect(li.postsWithText("forty minutes late")).toHaveLength(0);
      expect((await row(tooLate.id)).status).toBe("missed");
      expect((await row(future.id)).status).toBe("scheduled");
    });

    it("the grace edge is the sweeper's own: 14:59 late is sent, 15:01 late is Missed", async () => {
      const inside = await post("paused", -(15 * 60_000 - 1000));
      const outside = await post("paused", -(15 * 60_000 + 1000));
      await reconnect();
      expect((await row(inside.id)).status).toBe("scheduled");
      expect((await row(outside.id)).status).toBe("missed");
    });

    it("the grace is MISSED_GRACE_MINUTES, not a fixed 15 (30 minutes late is sent with a 60-minute grace)", async () => {
      const old = process.env.MISSED_GRACE_MINUTES;
      process.env.MISSED_GRACE_MINUTES = "60";
      try {
        const a = await post("paused", -30 * 60_000);
        const b = await post("paused", -90 * 60_000);
        await reconnect();
        expect((await row(a.id)).status).toBe("scheduled");
        expect((await row(b.id)).status).toBe("missed");
      } finally {
        if (old === undefined) delete process.env.MISSED_GRACE_MINUTES;
        else process.env.MISSED_GRACE_MINUTES = old;
      }
    });

    it("retry chain note: a post that was retrying when the login ended is judged by scheduled_at, not by its old retry time", async () => {
      // due 20 min ago, retry had been planned for 5 minutes ago: by its retry time it would still be 'in grace'; by its own time it is not
      const r = await post("scheduled", -20 * 60_000, { retryInMs: -5 * 60_000, attempts: 1 });
      await endLogin();
      await runHealth();
      expect((await row(r.id)).status).toBe("paused");
      await reconnect();
      expect((await row(r.id)).status).toBe("missed");
      // and one that is still inside the grace by its own time goes out
      const ok = await post("scheduled", -4 * 60_000, { retryInMs: 3 * 60_000, attempts: 1 });
      await endLogin();
      await runHealth();
      await reconnect();
      expect((await row(ok.id)).status).toBe("scheduled");
      expect((await row(ok.id)).retry_at).toBeNull();
    });

    it("the retry budget starts again: attempts_at_schedule = the attempts so far", async () => {
      const r = await post("paused", 3_600_000, { attempts: 2 });
      await reconnect();
      expect((await row(r.id)).attempts_at_schedule).toBe(2);
    });

    it("a double reconnect is idempotent: the second finds nothing paused, no second job, no second alert (also when both run at the same moment)", async () => {
      const a = await post("paused", 3_600_000);
      const b = await post("paused", -40 * 60_000);
      const first = await reconnect();
      expect(first).toEqual({ resumed: 1, missed: 1 });
      const second = await reconnect();
      expect(second).toEqual({ resumed: 0, missed: 0 });
      expect(await sendJobs(a.id)).toBe(1);
      expect((await postAlerts("missed")).filter((x) => x.post_variant_id === b.id)).toHaveLength(1);

      // at the same moment: two transactions race for the same paused rows; the compare-and-set lets one win
      const c = await post("paused", 3_600_000);
      const both = await Promise.all([reconnect(), reconnect()]);
      expect(both.map((x) => x.resumed).sort()).toEqual([0, 1]);
      expect(await sendJobs(c.id)).toBe(1);
      expect((await row(c.id)).status).toBe("scheduled");
    });

    it("a reconnect that rolls back changes nothing: the posts stay paused, no job, the login stays expired", async () => {
      const a = await post("paused", 3_600_000);
      await p.pool.query("update connections set status = 'expired' where id = $1", [connId]);
      const client = await p.pool.connect();
      try {
        await client.query("begin");
        await resumePaused(client, { workspaceId: p.workspaceId, connectionId: connId, getBoss: boss });
        await client.query("rollback");
      } finally {
        client.release();
      }
      expect((await row(a.id)).status).toBe("paused");
      expect(await sendJobs(a.id)).toBe(0);
    });

    it("if the queue cannot be reached the posts are still scheduled (the sweeper finds them) and the reconnect succeeds", async () => {
      const a = await post("paused", -2 * 60_000);
      const client = await p.pool.connect();
      try {
        await client.query("begin");
        const r = await resumePaused(client, { workspaceId: p.workspaceId, connectionId: connId, getBoss: async () => { throw new Error("queue down"); } });
        await client.query("commit");
        expect(r).toEqual({ resumed: 1, missed: 0 });
      } finally {
        client.release();
      }
      expect(await sendJobs(a.id)).toBe(0);
      await p.sweep.sweepDue();
      expect((await row(a.id)).status).toBe("published");
    });

    it("only this login's posts come back, and only `paused` ones: scheduled, cancelled, failed and another login's posts are not touched", async () => {
      const paused = await post("paused", 3_600_000);
      const sched = await post("scheduled", 3_600_000);
      const failed = await post("failed", -3_600_000);
      const cancelled = await post("cancelled", 3_600_000);
      const otherPaused = await post("paused", 3_600_000, { connection: p.connectionId }); // contrived: a Bluesky post can never be paused
      await reconnect();
      expect((await row(paused.id)).status).toBe("scheduled");
      expect(await sendJobs(sched.id)).toBe(0);
      expect((await row(failed.id)).status).toBe("failed");
      expect((await row(cancelled.id)).status).toBe("cancelled");
      expect((await row(otherPaused.id)).status).toBe("paused");
    });

    it("test 11 + 13 end to end through the worker: expire, reconnect inside the grace, the sweeper posts it once", async () => {
      const a = await post("scheduled", -2 * 60_000, { body: "the whole round trip" });
      await endLogin();
      await runHealth();
      await p.sweep.sweepDue(); // paused: the sweeper must not send it
      expect(li.postsWithText("the whole round trip")).toHaveLength(0);
      expect((await row(a.id)).status).toBe("paused");
      await reconnect();
      await p.sweep.sweepDue();
      await p.sweep.sweepDue();
      expect(li.postsWithText("the whole round trip")).toHaveLength(1);
      expect((await row(a.id)).status).toBe("published");
    });
  });

  // ---------------------------------------------------------------------------------------------------------------------------------
  describe("while paused (design 5c rows 'While paused', 'Paused for a long time'; test 46)", () => {
    it("the sweeper neither sends a paused post nor turns it Missed by itself", async () => {
      const due = await post("paused", -1000, { body: "paused and due" });
      const old = await post("paused", -3 * 3_600_000, { body: "paused and old" });
      const sent = li.postCount;
      const s = await p.sweep.sweepDue();
      expect(s).toMatchObject({ missed: 0, due: 0 });
      expect((await row(due.id)).status).toBe("paused");
      expect((await row(old.id)).status).toBe("paused");
      expect(li.postCount).toBe(sent);
    });

    it("a paused post cancelled by the user: it is cancelled (not paused, no retry time); a later reconnect leaves it alone and makes no job", async () => {
      const a = await post("paused", 3_600_000);
      expect(await cancelVariant({ workspaceId: p.workspaceId, variantId: a.id })).toMatchObject({ ok: true });
      const now = await row(a.id);
      expect(now.status).toBe("cancelled");
      expect(now.retry_at).toBeNull();
      expect(await cancelVariant({ workspaceId: p.workspaceId, variantId: a.id })).toMatchObject({ ok: true, alreadyDone: true });
      await reconnect();
      expect((await row(a.id)).status).toBe("cancelled");
      expect(await sendJobs(a.id)).toBe(0);
    });

    it("cancel and reconnect at the same moment: whoever is first, the post ends cancelled and is never sent (a queued job finds it cancelled and does nothing)", async () => {
      const sent = li.postCount;
      for (let i = 0; i < 6; i++) {
        const a = await post("paused", -60_000);
        const [c] = await Promise.all([cancelVariant({ workspaceId: p.workspaceId, variantId: a.id }), reconnect()]);
        expect(c.ok).toBe(true);
        expect((await row(a.id)).status).toBe("cancelled");
        expect(await p.publish.publishVariant(a.id)).toBe("skipped");
      }
      expect(li.postCount).toBe(sent);
    });

    it("paused aging, EXACTLY 7 days: still paused; one second more: Missed with ONE missed alert; a second run adds nothing", async () => {
      const T = new Date("2026-12-01T09:00:00Z");
      const a = await post("paused", 3_600_000);
      await p.pool.query("update post_variants set scheduled_at = $2 where id = $1", [a.id, T]);
      // (the job looks at the whole database, so a foreign paused row from another test file may be aged too: this test judges ITS row, not the count)
      await ageOutPausedPosts({ at: new Date(T.getTime() + PAUSED_MAX_AGE_DAYS * DAY) });
      expect((await row(a.id)).status).toBe("paused"); // exactly 7 days is not "more than 7 days"
      await ageOutPausedPosts({ at: new Date(T.getTime() + PAUSED_MAX_AGE_DAYS * DAY - 1000) });
      expect((await row(a.id)).status).toBe("paused");
      await ageOutPausedPosts({ at: new Date(T.getTime() + PAUSED_MAX_AGE_DAYS * DAY + 1000) });
      const now = await row(a.id);
      expect(now.status).toBe("missed");
      expect(now.retry_at).toBeNull();
      await ageOutPausedPosts({ at: new Date(T.getTime() + 30 * DAY) });
      await ageOutPausedPosts();
      expect((await postAlerts("missed")).filter((x) => x.post_variant_id === a.id)).toHaveLength(1);
    });

    it("paused aging by the real clock (no `at`): 6 days 23 h stays paused, 7 days 1 h becomes Missed; the health job does it", async () => {
      // (the realistic state: the login ended and is not reconnected, so the posts are paused on an EXPIRED login; the rescue ignores those)
      await p.pool.query("update connections set status = 'expired', status_reason = 'token_expired' where id = $1", [connId]);
      const young = await post("paused", -(6 * DAY + 23 * 3_600_000));
      const old = await post("paused", -(7 * DAY + 3_600_000));
      const r = await runHealth();
      expect(r.aged).toBeGreaterThanOrEqual(1);
      expect((await row(young.id)).status).toBe("paused");
      expect((await row(old.id)).status).toBe("missed");
    });

    it("aging only touches `paused` posts of a login that pauses: an old scheduled/failed post and an old paused Bluesky row are left alone", async () => {
      const sched = await post("scheduled", -(8 * DAY));
      const failed = await post("failed", -(8 * DAY));
      const bsky = await post("paused", -(8 * DAY), { connection: p.connectionId }); // contrived
      await ageOutPausedPosts();
      expect((await row(sched.id)).status).toBe("scheduled");
      expect((await row(failed.id)).status).toBe("failed");
      expect((await row(bsky.id)).status).toBe("paused");
    });
  });

  // ---------------------------------------------------------------------------------------------------------------------------------
  describe("settlePaused (the compare-and-set on `publishing`)", () => {
    it("moves publishing -> paused, clears the retry time, keeps the time; any other state is left exactly as it is", async () => {
      const pub = await post("publishing", -1000);
      const client = await p.pool.connect();
      try {
        expect(await settlePaused(client, { workspaceId: p.workspaceId, variantId: pub.id })).toBe("applied");
        expect((await row(pub.id)).status).toBe("paused");
        for (const status of ["published", "failed", "cancelled", "scheduled", "missed", "paused"]) {
          const v = await post(status, -1000);
          expect(await settlePaused(client, { workspaceId: p.workspaceId, variantId: v.id }), status).toBe("ignored");
          expect((await row(v.id)).status, status).toBe(status);
        }
        // another workspace's id is never matched
        const again = await post("publishing", -1000);
        expect(await settlePaused(client, { workspaceId: randomUUID(), variantId: again.id })).toBe("ignored");
        expect((await row(again.id)).status).toBe("publishing");
      } finally {
        client.release();
      }
    });
  });
});
