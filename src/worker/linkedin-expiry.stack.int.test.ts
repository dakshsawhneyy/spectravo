// M5a A6, design section 10 rows 11, 12 and 13, WHOLE STACK: real Postgres, REAL worker processes (their real health job, queue, sweeper, alert loop),
// FakeLinkedIn, the real OAuth callback route for the reconnect, and a fake Discord endpoint the workers deliver to. The existing tests of these rows
// run the health job and the claim in the test process, with hooks around one SQL statement (connection-expiry.int.test.ts, pause-on-expiry.int.test.ts,
// callback-resume.int.test.ts, health-rescue.int.test.ts). Here the processes that race are separate OS processes.
//   row 11  the login's end date passes with 3 posts scheduled: all 3 paused, ZERO requests to LinkedIn, ONE alert, none failed
//   row 12  a due post is claimed (its POST is in flight) and THEN the health job of another worker ends the login: paused, not failed, no retry used
//   row 13  reconnect through the real callback: due in 2 h stays scheduled, 5 min late goes out (sent by the worker), 40 min late is Missed with
//           its alert; nothing is posted late, however many workers start afterwards
// Skipped when TEST_DATABASE_URL is not set (CI sets it). Nothing reaches LinkedIn: FakeLinkedIn is on 127.0.0.1.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setupStack, type Stack } from "@/test-support/linkedin-stack";

const url = process.env.TEST_DATABASE_URL;
const BASE = "http://127.0.0.1:3000";

describe.skipIf(!url)("A6 rows 11, 12, 13: the login ends and comes back, through real worker processes (Postgres + pg-boss + FakeLinkedIn)", () => {
  let s: Stack;
  let p: Stack["p"];
  beforeAll(async () => {
    s = await setupStack();
    p = s.p;
    // the reconnect goes through the real start action and the real callback route; the keys are the fake app's
    const apps = await import("@/lib/platform-apps");
    await apps.saveAppKeys({ workspaceId: p.workspaceId, platform: "linkedin", clientId: s.li.clientId, clientSecret: s.li.clientSecret, redirectUri: `${BASE}/api/oauth/linkedin/callback` });
  }, 120_000);
  afterAll(async () => {
    await s?.cleanup();
  }, 90_000);
  beforeEach(async () => {
    await s.reset();
  }, 60_000);

  /** The person presses Reconnect and comes back from LinkedIn: the real start, FakeLinkedIn's consent, the real callback route. */
  async function reconnect(): Promise<string | null> {
    const start = await import("@/lib/oauth/start");
    const route = await import("@/lib/oauth/callback-route");
    const st = await start.startOAuth({ userId: p.userId, workspaceId: p.workspaceId, platform: "linkedin", pageOrigin: BASE }, { appBaseUrl: BASE, env: {} });
    if (!st.ok) throw new Error(`start refused: ${st.code}`);
    const { code, state } = s.li.consent(st.url);
    const res = await route.callbackResponse(new Request(`${BASE}/api/oauth/linkedin/callback?${new URLSearchParams({ code, state }).toString()}`), "linkedin", {
      getUser: async () => ({ userId: p.userId, workspaceId: p.workspaceId }),
    });
    return res.headers.get("location");
  }
  const endLogin = () => p.pool.query("update connections set hard_expires_at = now() - interval '1 minute' where id = $1", [s.liConnection]);
  const conn = async () => (await p.pool.query("select status, status_reason from connections where id = $1", [s.liConnection])).rows[0] as { status: string; status_reason: string | null };
  const connAlerts = async () => (await p.pool.query("select kind, status from alerts where connection_id = $1", [s.liConnection])).rows as Array<{ kind: string; status: string }>;
  const status = async (id: string) => (await p.variant(id)).status as string;
  const loginEndedMessages = () => s.alerts.received.filter((m) => JSON.stringify(m.body).includes("login ended"));
  // "delivered" = the worker's fake endpoint got it AND the worker wrote `sent` (a kill -9 between the two would, by design, deliver it again: at-least-once)
  const loginEndedSent = async () => {
    const rows = await connAlerts();
    return loginEndedMessages().length >= 1 && rows.length >= 1 && rows.every((a) => a.status === "sent");
  };
  const missedSent = async (variantId: string, text: string) => {
    const rows = (await p.pool.query("select status from alerts where post_variant_id = $1 and kind = 'missed'", [variantId])).rows as Array<{ status: string }>;
    return s.delivered(text).length >= 1 && rows.length >= 1 && rows.every((a) => a.status === "sent");
  };
  const failedAlerts = async (ids: string[]) => (await p.pool.query("select id from alerts where post_variant_id = any($1::uuid[]) and kind = 'failed'", [ids])).rowCount;

  it("row 11: the end date passes with 3 posts scheduled: the worker's health job pauses all 3 with ZERO requests to LinkedIn, ONE alert is delivered, none is failed, and more workers change nothing", async () => {
    const posts = [await s.postDue(`A6 row 11 a ${s.tag()}`, 3_600_000), await s.postDue(`A6 row 11 b ${s.tag()}`, 2 * 3_600_000), await s.postDue(`A6 row 11 c ${s.tag()}`, 3 * 3_600_000)];
    const ids = posts.map((x) => x.variantId);
    for (const id of ids) expect(await status(id)).toBe("scheduled");
    await endLogin();

    const w1 = s.worker();
    await w1.waitFor(/worker: started/);
    await s.until("all 3 are paused", async () => (await Promise.all(ids.map(status))).every((x) => x === "paused"));
    await s.until("the alert is delivered", loginEndedSent, 60_000);
    expect(s.li.requests.length).toBe(0); // not one request of any kind to LinkedIn
    expect(await conn()).toMatchObject({ status: "expired", status_reason: "token_expired" });
    for (const id of ids) {
      expect(await p.attempts(id)).toHaveLength(0); // nothing was tried: nothing failed
      expect((await p.variant(id)).retry_at).toBeNull();
    }
    expect(await failedAlerts(ids)).toBe(0);

    // the health job runs again and again (new workers start, each runs it at once): still one alert, still nothing sent
    await s.killWorkers();
    const [w2, w3] = [s.worker(), s.worker()];
    await Promise.all([w2.waitFor(/worker: started/), w3.waitFor(/worker: started/)]);
    await s.sleep(5000);
    await s.killWorkers();
    expect(s.li.requests.length).toBe(0);
    expect(await connAlerts()).toEqual([{ kind: "connection_expired", status: "sent" }]);
    expect(loginEndedMessages()).toHaveLength(1);
    expect(await Promise.all(ids.map(status))).toEqual(["paused", "paused", "paused"]);
    expect(await failedAlerts(ids)).toBe(0);
  }, 180_000);

  it("row 12: a due post is claimed and its POST is in flight, THEN another worker's health job ends the login: the post ends paused (not failed), the sibling is paused, ONE alert, and after the reconnect the post goes out once", async () => {
    const text = `A6 row 12 held ${s.tag()}`;
    const sibling = await s.postDue(`A6 row 12 sibling ${s.tag()}`, 3 * 3_600_000);
    const { variantId } = await s.postNow(text);
    // LinkedIn answers the first POST 401 after 7 s (the login ended while the call was in flight)
    s.li.hook = (_n, req) =>
      req.method === "POST" && req.url.split("?")[0] === "/rest/posts" ? { status: 401, body: { status: 401, code: "EMPTY_ACCESS_TOKEN", message: "synthetic: Invalid access token" }, delayMs: 7000 } : undefined;

    const w1 = s.worker();
    await w1.waitFor(/worker: started/);
    await s.until("the request is in flight at LinkedIn", () => s.li.postCount === 1);
    expect(await status(variantId)).toBe("publishing");
    expect((await p.attempts(variantId)).at(-1)?.status).toBe("started");

    await endLogin();
    const w2 = s.worker(); // its health job runs at start
    await w2.waitFor(/worker: started/);
    await s.until("the health job ended the login", async () => (await conn()).status === "expired");
    expect(await status(sibling.variantId)).toBe("paused"); // the sibling was waiting: paused at once
    expect(await status(variantId)).toBe("publishing"); // the post being sent is not the health job's to touch

    await s.until("the post is paused", async () => (await status(variantId)) === "paused", 60_000);
    expect(s.li.postCount).toBe(1); // exactly the one call that was already in flight
    expect(s.posts(text)).toBe(0); // LinkedIn refused it: nothing was created
    const v = await p.variant(variantId);
    expect(v.retry_at).toBeNull();
    expect(await p.attempts(variantId)).toHaveLength(1);
    expect((await p.attempts(variantId))[0]).toMatchObject({ status: "failed", error_code: "connection_expired" });
    expect(await failedAlerts([variantId, sibling.variantId])).toBe(0);
    await s.until("the alert is delivered", loginEndedSent, 60_000);
    expect(await connAlerts()).toEqual([{ kind: "connection_expired", status: "sent" }]); // the 401 road found the login already expired and wrote nothing more
    expect(loginEndedMessages()).toHaveLength(1);

    // no retry budget was spent: the reconnect gives the post back, and it goes out ONCE (by the real worker)
    s.li.hook = null;
    expect(await reconnect()).toBe("/connect/linkedin?done=1");
    expect((await p.variant(variantId)).attempts_at_schedule).toBe(1);
    await s.until("the worker sent it", async () => (await status(variantId)) === "published", 60_000);
    await s.sleep(4000);
    expect(s.posts(text)).toBe(1);
    expect(s.sentFor(text)).toBe(2); // the refused call and the real one
    expect((await p.attempts(variantId)).map((a) => a.status)).toEqual(["failed", "succeeded"]);
  }, 240_000);

  it("row 12: the end date has passed and a post is due with its job queued: one new worker's claim and health job race inside one process, 3 rounds: always paused, never failed, ZERO requests, ONE alert", async () => {
    for (let round = 1; round <= 3; round++) {
      await s.reset();
      const text = `A6 row 12 race ${round} ${s.tag()}`;
      const { variantId } = await s.postNow(text);
      const sibling = await s.postDue(`A6 row 12 race sibling ${round} ${s.tag()}`, 3_600_000);
      await endLogin();
      const w = s.worker();
      await w.waitFor(/worker: started/);
      await s.until(`round ${round}: both are paused`, async () => (await status(variantId)) === "paused" && (await status(sibling.variantId)) === "paused", 60_000);
      await s.until(`round ${round}: the alert is delivered`, loginEndedSent, 60_000);
      await s.sleep(2000);
      await s.killWorkers();
      expect(s.li.requests.length, `round ${round}`).toBe(0);
      expect(await failedAlerts([variantId, sibling.variantId])).toBe(0);
      expect((await p.variant(variantId)).retry_at).toBeNull();
      expect(await connAlerts()).toEqual([{ kind: "connection_expired", status: "sent" }]);
      expect(loginEndedMessages(), `round ${round}`).toHaveLength(1);
      for (const a of await p.attempts(variantId)) expect(a.status).toBe("failed"); // at most the one `connection_expired` evidence row, never a retry
      expect((await p.attempts(variantId)).length).toBeLessThanOrEqual(1);
    }
  }, 240_000);

  it("row 13: reconnect through the real callback: due in 2 h stays scheduled with its job two hours away; 5 min late is sent by the real worker; 40 min late is Missed with its alert; NOTHING is posted late, however many workers start afterwards", async () => {
    const future = await s.postDue(`A6 row 13 in two hours ${s.tag()}`, 2 * 3_600_000);
    const inGrace = await s.postDue(`A6 row 13 five minutes late ${s.tag()}`, 20 * 60_000);
    const late = await s.postDue(`A6 row 13 forty minutes late ${s.tag()}`, 30 * 60_000);
    const text = async (x: { variantId: string }) => (await p.variant(x.variantId)).body as string;
    const [tFuture, tIn, tLate] = [await text(future), await text(inGrace), await text(late)];

    // the login ends: the real health job pauses all three
    await endLogin();
    const w1 = s.worker();
    await w1.waitFor(/worker: started/);
    await s.until("all three are paused", async () => (await Promise.all([future, inGrace, late].map((x) => status(x.variantId)))).every((x) => x === "paused"));
    await s.until("the login-ended alert is delivered", loginEndedSent, 60_000);
    expect(s.li.requests.length).toBe(0);
    // time passes while the person is away: one post is now 5 minutes late, one 40 minutes late (the clock is moved by editing the due times)
    await p.setDue(inGrace.variantId, -5 * 60_000);
    await p.setDue(late.variantId, -40 * 60_000);
    await s.sleep(3000);
    expect(await Promise.all([future, inGrace, late].map((x) => status(x.variantId)))).toEqual(["paused", "paused", "paused"]); // the worker neither sends nor misses a paused post

    expect(await reconnect()).toBe("/connect/linkedin?done=1");
    expect(await conn()).toMatchObject({ status: "active", status_reason: null });
    expect(await status(late.variantId)).toBe("missed"); // decided by the reconnect itself, in the same transaction
    await s.until("the 5-minutes-late post was sent by the worker", async () => (await status(inGrace.variantId)) === "published", 60_000);
    expect(await status(future.variantId)).toBe("scheduled");
    const job = await p.pool.query("select start_after from pgboss.job where name = 'publish-variant' and data->>'variantId' = $1 order by created_on desc limit 1", [future.variantId]);
    expect(job.rowCount).toBe(1); // whatever state it is in by now (a worker may have looked at it already): it was QUEUED for the post's own time
    expect(new Date(job.rows[0].start_after).getTime()).toBeGreaterThan(Date.now() + 90 * 60_000);

    // the Missed alert is delivered once, and says it was NOT posted late
    await s.until("the missed alert is delivered", () => missedSent(late.variantId, tLate), 60_000);
    // more workers, more rounds: nothing is posted late, nothing twice
    await s.killWorkers();
    const [w2, w3] = [s.worker(), s.worker()];
    await Promise.all([w2.waitFor(/worker: started/), w3.waitFor(/worker: started/)]);
    await s.sleep(6000);
    await s.killWorkers();
    expect(s.sentFor(tIn)).toBe(1);
    expect(s.sentFor(tLate)).toBe(0);
    expect(s.sentFor(tFuture)).toBe(0);
    expect(s.li.postCount).toBe(1);
    expect([...s.li.posts.values()].filter((x) => x.commentary.includes("A6 row 13"))).toHaveLength(1);
    expect(await status(late.variantId)).toBe("missed");
    expect(await status(future.variantId)).toBe("scheduled");
    expect(s.delivered(tLate)).toHaveLength(1);
    expect(JSON.stringify(s.delivered(tLate)[0].body)).toContain("NOT posted late");
    expect(await s.alertKinds(late.variantId)).toEqual(["missed"]);
    expect(await failedAlerts([future.variantId, inGrace.variantId, late.variantId])).toBe(0);
  }, 240_000);
});
