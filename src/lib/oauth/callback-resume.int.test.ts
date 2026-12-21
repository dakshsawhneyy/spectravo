// M5a A3 (S-163), design 4d step 10 + 5c row "Reconnect succeeds" + tests 13 and 14, through the REAL callback route: the person comes back from
// the platform, the login is saved and the paused posts are judged by their own due time, all in ONE transaction. A fake platform over real
// HTTP, a real Postgres (TEST_DATABASE_URL, already migrated). Skipped when TEST_DATABASE_URL is not set (CI sets it).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { FakeOAuthPlatform, fakePlatformProvider, type FakeAccount } from "@/test-support/fake-oauth-platform";
import type { Provider } from "@/providers/types";

const url = process.env.TEST_DATABASE_URL;
const BASE = "http://127.0.0.1:3000";
const ALICE: FakeAccount = { id: "acct-alice-a3", label: "alice_handle" };
const BOB: FakeAccount = { id: "acct-bob-a3", label: "bob_handle" };

describe.skipIf(!url)("A3: reconnect through the callback resumes the paused posts (Postgres + fake platform)", () => {
  const fakeLi = new FakeOAuthPlatform();
  let providers: Record<string, Provider>;
  const providerFor = (p: string) => providers[p] ?? null;
  let pool: import("pg").Pool;
  let start: typeof import("@/lib/oauth/start");
  let route: typeof import("@/lib/oauth/callback-route");
  let apps: typeof import("@/lib/platform-apps");
  type Ctx = { workspaceId: string; userId: string };
  const made: string[] = []; // every workspace this file created: removed at the end, so no due post or queued job is left for a later test file

  async function newCtx(): Promise<Ctx> {
    const ws = (await pool.query("insert into workspaces (name) values ('a3 resume') returning id")).rows[0].id as string;
    made.push(ws);
    const userId = (await pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [ws, `a3-${randomUUID()}@example.test`])).rows[0].id as string;
    await apps.saveAppKeys({ workspaceId: ws, platform: "linkedin", clientId: fakeLi.clientId, clientSecret: fakeLi.clientSecret, redirectUri: `${BASE}/api/oauth/linkedin/callback` });
    return { workspaceId: ws, userId };
  }
  async function connectAs(c: Ctx, account: FakeAccount) {
    const s = await start.startOAuth({ userId: c.userId, workspaceId: c.workspaceId, platform: "linkedin", pageOrigin: BASE }, { providerFor, appBaseUrl: BASE, env: {} });
    if (!s.ok) throw new Error(`start refused: ${s.code}`);
    const { code, state } = fakeLi.consent(s.url, account);
    const req = new Request(`${BASE}/api/oauth/linkedin/callback?${new URLSearchParams({ code, state }).toString()}`);
    const res = await route.callbackResponse(req, "linkedin", { getUser: async () => ({ userId: c.userId, workspaceId: c.workspaceId }), providerFor });
    return { location: res.headers.get("location"), code, state };
  }
  async function pausedPost(c: Ctx, connectionId: string, dueInMs: number, body: string) {
    const post = (await pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, gen_random_uuid(), $3) returning id", [c.workspaceId, c.userId, body])).rows[0].id as string;
    return (await pool.query(
      `insert into post_variants (workspace_id, post_id, connection_id, body, status, scheduled_at, scheduled_timezone)
       values ($1, $2, $3, $4, 'paused', now() + make_interval(secs => $5::double precision), 'UTC') returning id`,
      [c.workspaceId, post, connectionId, body, dueInMs / 1000],
    )).rows[0].id as string;
  }
  const status = async (id: string) => (await pool.query("select status, retry_at from post_variants where id = $1", [id])).rows[0] as { status: string; retry_at: Date | null };
  const jobsFor = async (id: string) => (await pool.query("select id from pgboss.job where name = 'publish-variant' and data->>'variantId' = $1", [id])).rows.length;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.ENCRYPTION_KEY ||= randomBytes(32).toString("base64");
    process.env.ENCRYPTION_KEY_VERSION ||= "1";
    process.env.DISCORD_WEBHOOK_URL = "http://127.0.0.1:9/api/webhooks/1/x";
    for (const m of ["log", "warn", "info"] as const) vi.spyOn(console, m).mockImplementation(() => {});
    await fakeLi.start();
    fakeLi.givesRefreshToken = false;
    fakeLi.expiresIn = 5_184_000;
    providers = { linkedin: fakePlatformProvider("linkedin", fakeLi, { pkce: false, refresh: "none" }) };
    pool = (await import("@/lib/db")).getPool();
    start = await import("@/lib/oauth/start");
    route = await import("@/lib/oauth/callback-route");
    apps = await import("@/lib/platform-apps");
  }, 60_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    delete process.env.DISCORD_WEBHOOK_URL;
    await pool.query("delete from pgboss.job where name = 'publish-variant' and data->>'variantId' in (select id::text from post_variants where workspace_id = any($1::uuid[]))", [made]);
    await pool.query("delete from workspaces where id = any($1::uuid[])", [made]);
    await fakeLi.stop();
    const { getQueueSender } = await import("@/lib/queue");
    await (await getQueueSender()).stop({ graceful: true }).catch(() => {});
  }, 60_000);

  it("test 13 through the route: the login ends, the person reconnects: due in 2 h -> scheduled + a job; due 5 min ago -> scheduled + a job; due 40 min ago -> missed + the missed alert; the redirect is the usual done=1", async () => {
    const c = await newCtx();
    expect((await connectAs(c, ALICE)).location).toBe("/connect/linkedin?done=1");
    const connId = (await pool.query("select id from connections where workspace_id = $1", [c.workspaceId])).rows[0].id as string;
    const future = await pausedPost(c, connId, 2 * 3_600_000, "future");
    const inGrace = await pausedPost(c, connId, -5 * 60_000, "in grace");
    const late = await pausedPost(c, connId, -40 * 60_000, "late");
    await pool.query("update connections set status = 'expired', status_reason = 'token_expired', hard_expires_at = now() - interval '1 day' where id = $1", [connId]);

    const r = await connectAs(c, ALICE);
    expect(r.location).toBe("/connect/linkedin?done=1");
    const cn = (await pool.query("select status, status_reason, hard_expires_at from connections where id = $1", [connId])).rows[0];
    expect(cn).toMatchObject({ status: "active", status_reason: null });
    expect(new Date(cn.hard_expires_at).getTime()).toBeGreaterThan(Date.now() + 59 * 86_400_000);

    expect((await status(future)).status).toBe("scheduled");
    expect((await status(inGrace)).status).toBe("scheduled");
    expect((await status(late)).status).toBe("missed");
    expect(await jobsFor(future)).toBe(1);
    expect(await jobsFor(inGrace)).toBe(1);
    expect(await jobsFor(late)).toBe(0);
    const alerts = (await pool.query("select kind, post_variant_id from alerts where workspace_id = $1 and post_variant_id is not null", [c.workspaceId])).rows;
    expect(alerts).toEqual([{ kind: "missed", post_variant_id: late }]);
  });

  it("a double reconnect (the person presses Reconnect twice and comes back twice): the second finds nothing paused, no second job, no second alert", async () => {
    const c = await newCtx();
    await connectAs(c, ALICE);
    const connId = (await pool.query("select id from connections where workspace_id = $1", [c.workspaceId])).rows[0].id as string;
    const a = await pausedPost(c, connId, 3_600_000, "a");
    const b = await pausedPost(c, connId, -40 * 60_000, "b");
    await connectAs(c, ALICE);
    await connectAs(c, ALICE);
    expect((await status(a)).status).toBe("scheduled");
    expect(await jobsFor(a)).toBe(1);
    expect((await pool.query("select id from alerts where workspace_id = $1 and post_variant_id = $2", [c.workspaceId, b])).rows).toHaveLength(1);
  });

  it("test 14: a reconnect as a DIFFERENT account is refused: the posts stay paused, no job, one connection row", async () => {
    const c = await newCtx();
    await connectAs(c, ALICE);
    const connId = (await pool.query("select id from connections where workspace_id = $1", [c.workspaceId])).rows[0].id as string;
    const v = await pausedPost(c, connId, 3_600_000, "stay paused");
    await pool.query("update connections set status = 'expired' where id = $1", [connId]);
    expect((await connectAs(c, BOB)).location).toBe("/connect/linkedin?e=wrong_account");
    expect((await status(v)).status).toBe("paused");
    expect(await jobsFor(v)).toBe(0);
    expect((await pool.query("select status from connections where workspace_id = $1", [c.workspaceId])).rows).toEqual([{ status: "expired" }]);
  });

  it("a reconnect whose code is refused (the platform says no) changes nothing: the posts stay paused", async () => {
    const c = await newCtx();
    await connectAs(c, ALICE);
    const connId = (await pool.query("select id from connections where workspace_id = $1", [c.workspaceId])).rows[0].id as string;
    const v = await pausedPost(c, connId, 3_600_000, "still paused");
    await pool.query("update connections set status = 'expired' where id = $1", [connId]);
    const s = await start.startOAuth({ userId: c.userId, workspaceId: c.workspaceId, platform: "linkedin", pageOrigin: BASE }, { providerFor, appBaseUrl: BASE, env: {} });
    if (!s.ok) throw new Error("start refused");
    const { state } = fakeLi.consent(s.url, ALICE);
    const req = new Request(`${BASE}/api/oauth/linkedin/callback?${new URLSearchParams({ code: "not-a-real-code", state }).toString()}`);
    const res = await route.callbackResponse(req, "linkedin", { getUser: async () => ({ userId: c.userId, workspaceId: c.workspaceId }), providerFor });
    expect(res.headers.get("location")).toMatch(/\?e=/);
    expect((await status(v)).status).toBe("paused");
    expect((await pool.query("select status from connections where id = $1", [connId])).rows[0].status).toBe("expired");
  });

  it("another person's workspace is never touched: its paused post stays paused when THIS workspace reconnects", async () => {
    const c = await newCtx();
    const other = await newCtx();
    await connectAs(c, ALICE);
    await connectAs(other, ALICE);
    const cId = (await pool.query("select id from connections where workspace_id = $1", [c.workspaceId])).rows[0].id as string;
    const oId = (await pool.query("select id from connections where workspace_id = $1", [other.workspaceId])).rows[0].id as string;
    const mine = await pausedPost(c, cId, 3_600_000, "mine");
    const theirs = await pausedPost(other, oId, 3_600_000, "theirs");
    await connectAs(c, ALICE);
    expect((await status(mine)).status).toBe("scheduled");
    expect((await status(theirs)).status).toBe("paused");
    expect(await jobsFor(theirs)).toBe(0);
  });
});
