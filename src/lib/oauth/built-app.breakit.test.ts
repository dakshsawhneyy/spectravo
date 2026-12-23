// M5a A6, design section 10 rows 14, 15 and 21, through the BUILT APP: the real `next build` output served by `next start` (a separate OS process),
// the real LinkedIn provider (authorize address, code exchange, userinfo self-test) talking to FakeLinkedIn over HTTP, a real Postgres, a real
// session cookie. The existing tests of these rows (src/lib/oauth/callback.int.test.ts, callback-resume.int.test.ts) call the route function in the
// test process with a stand-in provider; none of them sees what the SERVER PROCESS prints, or the real provider's exchange.
//
// Why `next start` and NODE_ENV=test, not the standalone server.js: the standalone server forces NODE_ENV=production on its first line, and in
// production the LinkedIn address cannot be moved (hosts.ts ignores LINKEDIN_BASE_URL unless NODE_ENV=test: nobody can redirect token traffic by
// setting a variable). So the standalone server could only talk to the real linkedin.com. `next start` serves the SAME `.next` build and keeps
// NODE_ENV=test. As a second wall the server is started with src/test-support/loopback-only-sockets.cjs: any socket to a host that is not
// loopback (or the test database) is refused before a name lookup. The first test proves that wall works.
//
// This file is named *.breakit.test.ts on purpose: it needs a build (it makes one when .next is missing, about a minute) and its own process, so it
// runs in `npm run test:breakit`, not in `npm test` (same rule as the Postgres-restart test). Skipped when TEST_DATABASE_URL is not set.
// Nothing reaches LinkedIn. Rows the app cannot produce by itself here (a login that ended, paused posts) are set by SQL: SIMULATED.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { FakeAlertEndpoint } from "@/test-support/fake-alert-endpoint";
import { FakeLinkedIn, type FakeAccount } from "@/test-support/fake-linkedin";

const url = process.env.TEST_DATABASE_URL;
const root = process.cwd();
const guard = path.join(root, "src", "test-support", "loopback-only-sockets.cjs");
const OTHER: FakeAccount = { sub: "OtherMember02", name: "Other Person" };

describe.skipIf(!url)("A6 rows 14, 15, 21: the OAuth callback of the BUILT app, real LinkedIn provider, FakeLinkedIn, Postgres (separate server process)", () => {
  const li = new FakeLinkedIn();
  const alerts = new FakeAlertEndpoint();
  let server: ChildProcess | null = null;
  let log = "";
  let base = "";
  let pool: import("pg").Pool;
  let apps: typeof import("@/lib/platform-apps");
  let start: typeof import("@/lib/oauth/start");
  let conns: typeof import("@/lib/connections");
  const made: string[] = []; // every workspace this file created
  const secrets: string[] = []; // every value that must never be printed or stored in the clear: session tokens, codes, states, the encryption key
  const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

  async function freePort(): Promise<number> {
    return new Promise((resolve, reject) => {
      const s = net.createServer();
      s.listen(0, "127.0.0.1", () => {
        const { port } = s.address() as net.AddressInfo;
        s.close(() => resolve(port));
      });
      s.on("error", reject);
    });
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.ENCRYPTION_KEY ||= randomBytes(32).toString("base64");
    process.env.ENCRYPTION_KEY_VERSION ||= "1";
    secrets.push(process.env.ENCRYPTION_KEY);
    await li.start();
    await alerts.start();
    process.env.LINKEDIN_BASE_URL = li.url;
    process.env.DISCORD_WEBHOOK_URL = alerts.webhookUrl;
    pool = (await import("@/lib/db")).getPool();
    apps = await import("@/lib/platform-apps");
    start = await import("@/lib/oauth/start");
    conns = await import("@/lib/connections");

    if (!existsSync(path.join(root, ".next", "BUILD_ID"))) {
      const npm = process.platform === "win32" ? "npm.cmd" : "npm";
      const b = spawnSync(npm, ["run", "build"], { cwd: root, env: { ...process.env, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1" }, shell: process.platform === "win32", encoding: "utf8", timeout: 600_000 });
      if (b.status !== 0) throw new Error(`npm run build failed:\n${String(b.stdout).slice(-1500)}${String(b.stderr).slice(-1500)}`);
    }
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    const dbHost = new URL(url!).hostname;
    server = spawn(process.execPath, [path.join(root, "node_modules", "next", "dist", "bin", "next"), "start", "-H", "127.0.0.1", "-p", String(port)], {
      cwd: root,
      env: {
        ...process.env,
        NODE_ENV: "test",
        DATABASE_URL: url,
        ENCRYPTION_KEY: process.env.ENCRYPTION_KEY,
        ENCRYPTION_KEY_VERSION: "1",
        APP_BASE_URL: base,
        LINKEDIN_BASE_URL: li.url,
        DISCORD_WEBHOOK_URL: alerts.webhookUrl,
        NTFY_TOPIC: "",
        NEXT_TELEMETRY_DISABLED: "1",
        NODE_OPTIONS: `--require ${guard.replace(/\\/g, "/")}`,
        A6_ALLOW_HOSTS: dbHost,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    server.stdout?.on("data", (d) => (log += String(d)));
    server.stderr?.on("data", (d) => (log += String(d)));
    for (let i = 0; i < 120; i++) {
      try {
        const r = await fetch(`${base}/api/health`);
        if (r.status === 200) break;
      } catch {
        /* not up yet */
      }
      if (server.exitCode !== null) throw new Error(`the built server exited:\n${log}`);
      await new Promise((r) => setTimeout(r, 500));
      if (i === 119) throw new Error(`the built server did not answer /api/health:\n${log}`);
    }
  }, 900_000);

  afterAll(async () => {
    if (server && server.exitCode === null) {
      if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"]);
      else server.kill("SIGKILL");
    }
    if (pool) {
      await pool.query("delete from pgboss.job where name = 'publish-variant' and data->>'variantId' in (select id::text from post_variants where workspace_id = any($1::uuid[]))", [made]);
      await pool.query("delete from workspaces where id = any($1::uuid[])", [made]);
      const { getQueueSender } = await import("@/lib/queue");
      await (await getQueueSender()).stop({ graceful: true }).catch(() => {});
    }
    delete process.env.LINKEDIN_BASE_URL;
    delete process.env.DISCORD_WEBHOOK_URL;
    await li.stop();
    await alerts.stop();
  }, 60_000);

  // ---- the person -------------------------------------------------------------------------------------------------------------------
  type Ctx = { workspaceId: string; userId: string; cookie: string; user2Id: string; cookie2: string };
  async function session(workspaceId: string, userId: string): Promise<string> {
    const token = randomBytes(32).toString("base64url");
    secrets.push(token);
    const now = new Date();
    await pool.query("insert into sessions (workspace_id, user_id, token_hash, expires_at, created_at) values ($1, $2, $3, $4, $5)", [workspaceId, userId, sha256(token), new Date(now.getTime() + 3_600_000), now]);
    return `spectravo_session=${token}`;
  }
  async function newCtx(): Promise<Ctx> {
    const ws = (await pool.query("insert into workspaces (name) values ('a6 built') returning id")).rows[0].id as string;
    made.push(ws);
    const mk = async () => (await pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [ws, `a6-${randomUUID()}@example.test`])).rows[0].id as string;
    const [u1, u2] = [await mk(), await mk()];
    await apps.saveAppKeys({ workspaceId: ws, platform: "linkedin", clientId: li.clientId, clientSecret: li.clientSecret, redirectUri: `${base}/api/oauth/linkedin/callback` });
    return { workspaceId: ws, userId: u1, cookie: await session(ws, u1), user2Id: u2, cookie2: await session(ws, u2) };
  }
  /** Connect pressed: the real start code (same database as the server), then the person allows it on FakeLinkedIn. */
  async function press(c: Ctx, who: "u1" | "u2" = "u1", account: FakeAccount = li.account) {
    const s = await start.startOAuth({ userId: who === "u1" ? c.userId : c.user2Id, workspaceId: c.workspaceId, platform: "linkedin", pageOrigin: base }, { appBaseUrl: base, env: {} });
    if (!s.ok) throw new Error(`start refused: ${s.code}`);
    const g = li.consent(s.url, account);
    secrets.push(g.code, g.state);
    return g;
  }
  /** The browser comes back to the BUILT server. */
  async function comeBack(query: Record<string, string>, cookie?: string): Promise<{ status: number; location: string | null }> {
    const r = await fetch(`${base}/api/oauth/linkedin/callback?${new URLSearchParams(query).toString()}`, { redirect: "manual", headers: cookie ? { cookie } : {} });
    return { status: r.status, location: r.headers.get("location") };
  }
  const tokenCalls = () => li.count("POST", "/oauth/v2/accessToken");
  const connRows = async (c: Ctx) => (await pool.query("select * from connections where workspace_id = $1 and platform = 'linkedin'", [c.workspaceId])).rows;
  const stateRows = async (c: Ctx) => (await pool.query("select id from oauth_states where workspace_id = $1", [c.workspaceId])).rowCount;
  async function connected(c: Ctx) {
    const g = await press(c);
    expect(await comeBack(g, c.cookie)).toEqual({ status: 303, location: "/connect/linkedin?done=1" });
    return { ...g, row: (await connRows(c))[0] };
  }
  async function pausedPost(c: Ctx, connectionId: string, dueInMs: number, body: string, status = "paused") {
    const post = (await pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, gen_random_uuid(), $3) returning id", [c.workspaceId, c.userId, body])).rows[0].id as string;
    return (await pool.query(
      `insert into post_variants (workspace_id, post_id, connection_id, body, status, scheduled_at, scheduled_timezone)
       values ($1, $2, $3, $4, $5, now() + make_interval(secs => $6::double precision), 'UTC') returning id`,
      [c.workspaceId, post, connectionId, body, status, dueInMs / 1000],
    )).rows[0].id as string;
  }
  const variantStatus = async (id: string) => (await pool.query("select status from post_variants where id = $1", [id])).rows[0].status as string;
  const jobs = async (id: string) => (await pool.query("select id from pgboss.job where name = 'publish-variant' and data->>'variantId' = $1", [id])).rowCount;

  it("the wall: the loopback guard refuses a connection to a real host before any lookup (so a failed NODE_ENV switch could not reach linkedin.com), and the built server is up and printing", async () => {
    const child = spawnSync(process.execPath, ["--require", guard, "-e", 'fetch("https://www.linkedin.com/").then(()=>process.stdout.write("REACHED"),(e)=>process.stdout.write("REFUSED:"+(e.cause&&e.cause.code||e.code||e.message)))'], { encoding: "utf8", timeout: 20_000 });
    expect(child.stdout).toContain("REFUSED");
    expect(child.stdout).not.toContain("REACHED");
    expect(child.stderr).toContain("LOOPBACK-GUARD: refused a connection to www.linkedin.com");
    expect(log.length).toBeGreaterThan(0); // the capture of the server's output works (the proof below that nothing leaked is not an empty log)
    expect(log).toMatch(/Ready|Local:|started server/i);
    expect(log).not.toContain("LOOPBACK-GUARD"); // the server itself never tried to leave the machine so far
  });

  // ---------------------------------------------------------------- row 21
  it("row 21: no state, junk, a state never issued, ANOTHER user's state, an expired state, error=access_denied, no session: each is its fixed answer, nothing is saved, the platform is never asked, the pending state is only spent when it should be", async () => {
    const c = await newCtx();
    const g = await press(c);
    const asked = tokenCalls();
    const answer = async (q: Record<string, string>, cookie: string | undefined) => (await comeBack(q, cookie)).location;

    expect(await answer({ code: g.code }, c.cookie)).toBe("/connect/linkedin?e=state"); // no state
    for (const bad of ["short", "x".repeat(200), "../../etc/passwd", randomBytes(32).toString("base64url")]) {
      expect(await answer({ code: g.code, state: bad }, c.cookie), bad).toBe("/connect/linkedin?e=state"); // junk and never issued
    }
    expect(await stateRows(c)).toBe(1); // the real one is untouched by all of that
    expect(await answer(g, c.cookie2)).toBe("/connect/linkedin?e=state"); // another user's session
    expect(await stateRows(c)).toBe(1); // ... and did not delete the owner's pending state
    expect(await answer(g, undefined)).toBe("/connect/linkedin?e=login"); // no session at all
    expect(await answer({ error: "access_denied", state: g.state }, undefined)).toBe("/connect/linkedin?e=login");
    expect(await stateRows(c)).toBe(1); // not consumed: signing in and retrying works
    expect(await connRows(c)).toHaveLength(0);
    expect(tokenCalls()).toBe(asked);

    // expired: ten minutes passed
    await pool.query("update oauth_states set expires_at = now() - interval '1 second' where workspace_id = $1", [c.workspaceId]);
    expect(await answer(g, c.cookie)).toBe("/connect/linkedin?e=state");
    expect(await connRows(c)).toHaveLength(0);
    expect(tokenCalls()).toBe(asked);

    // error=access_denied (the person pressed Cancel at LinkedIn): the state is spent, nothing saved, the platform is not asked
    const g2 = await press(c);
    expect(await answer({ error: "access_denied", state: g2.state }, c.cookie)).toBe("/connect/linkedin?e=denied");
    expect(await stateRows(c)).toBe(0);
    expect(await answer(g2, c.cookie)).toBe("/connect/linkedin?e=state"); // the code that belonged to it is useless now
    expect(await connRows(c)).toHaveLength(0);
    expect(tokenCalls()).toBe(asked);
  }, 120_000);

  it("row 21: the owner finishes (the control: the real provider's exchange, userinfo and save work), then a reused state and a replayed code each change nothing and ask LinkedIn nothing", async () => {
    const c = await newCtx();
    const g = await press(c);
    const other = await press(c, "u2"); // the other user's pending state exists too and is not touched by the owner's callback
    expect(await comeBack(g, c.cookie)).toEqual({ status: 303, location: "/connect/linkedin?done=1" });
    const rows = await connRows(c);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ external_account_id: li.account.sub, status: "active", account_label: li.account.name });
    const creds = conns.credentialsFromRow(rows[0], { refreshTokenOptional: true }); // throws if the ciphertext is not bound to this row's id
    expect(creds.accessToken).toMatch(/^access-/);
    expect(rows[0].access_token_enc).not.toContain(creds.accessToken);
    expect(rows[0].refresh_token_enc).toBeNull();
    // design 8c, the checklist the person sees after Connect: rendered by the BUILT server from what the callback saved. Facts held, no secret shown.
    const page = await fetch(`${base}/connect/linkedin`, { headers: { cookie: c.cookie }, redirect: "manual" });
    const html = await page.text();
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toContain("no-store");
    expect(html).toContain("Permission to post: LinkedIn says the login may post as you.");
    expect(html).toContain(`Account read: ${li.account.name}.`);
    expect(html).toContain("LinkedIn said this login ends on");
    expect(html).toContain("None of this proves a post will work.");
    for (const secret of [li.clientSecret, creds.accessToken, ...secrets]) expect(html, "the connect page").not.toContain(secret);
    expect(await stateRows(c)).toBe(1); // only the other user's remains

    const asked = tokenCalls();
    expect(await comeBack(g, c.cookie)).toEqual({ status: 303, location: "/connect/linkedin?e=state" }); // reused state (the second delivery)
    expect(tokenCalls()).toBe(asked);
    // a replayed code under a NEW state: LinkedIn refuses the used code; nothing is saved or changed
    const again = await press(c);
    const replay = await comeBack({ code: g.code, state: again.state }, c.cookie);
    expect(replay.status).toBe(303);
    expect(replay.location).toBe("/connect/linkedin?e=code_expired"); // LinkedIn said the code is not good (FakeLinkedIn: invalid_request); the page offers Connect again
    expect(tokenCalls()).toBe(asked + 1); // exactly the one question LinkedIn answered "no" to
    const after = await connRows(c);
    expect(after).toHaveLength(1);
    expect(after[0].access_token_enc).toBe(rows[0].access_token_enc); // untouched
    expect(await comeBack({ code: other.code, state: other.state }, c.cookie)).toEqual({ status: 303, location: "/connect/linkedin?e=state" }); // the other user's state is not ours
  }, 120_000);

  // ---------------------------------------------------------------- row 14
  it("row 14: a reconnect as a DIFFERENT account, and a first Connect as a different account while a connection exists (forged state), are refused with wrong_account: one row, ciphertext unchanged, posts stay paused, no job", async () => {
    const c = await newCtx();
    const first = await connected(c);
    const v = await pausedPost(c, first.row.id as string, 3_600_000, "a6 14 paused");
    await pool.query("update connections set status = 'expired', status_reason = 'token_expired' where id = $1", [first.row.id]); // SIMULATED: the login ended
    const before = (await connRows(c))[0];

    const g = await press(c, "u1", OTHER);
    expect(await comeBack(g, c.cookie)).toEqual({ status: 303, location: "/connect/linkedin?e=wrong_account" });
    let rows = await connRows(c);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: before.id, external_account_id: li.account.sub, status: "expired", status_reason: "token_expired", access_token_enc: before.access_token_enc });
    expect(await variantStatus(v)).toBe("paused");
    expect(await jobs(v)).toBe(0);

    // the state row is forged to say "first connect, no expected account": the callback derives it again from the database
    const g2 = await press(c, "u1", OTHER);
    await pool.query("update oauth_states set purpose = 'connect', expected_account_id = null where workspace_id = $1", [c.workspaceId]);
    expect(await comeBack(g2, c.cookie)).toEqual({ status: 303, location: "/connect/linkedin?e=wrong_account" });
    rows = await connRows(c);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: before.id, external_account_id: li.account.sub, access_token_enc: before.access_token_enc });
    expect(await variantStatus(v)).toBe("paused");
    expect(await jobs(v)).toBe(0);
    expect(await stateRows(c)).toBe(0); // both states were spent
    // and the right account still works afterwards (the refusal did not wedge anything)
    const g3 = await press(c);
    expect(await comeBack(g3, c.cookie)).toEqual({ status: 303, location: "/connect/linkedin?done=1" });
    expect(await variantStatus(v)).toBe("scheduled");
    expect(await jobs(v)).toBe(1);
  }, 120_000);

  // ---------------------------------------------------------------- row 15
  it("row 15: two Reconnect clicks (two tabs) arrive at the built server at the same moment, 3 rounds: both go home with done=1, ONE connection row whose ciphertext is bound to its id, each paused post resumed ONCE", async () => {
    for (let round = 0; round < 3; round++) {
      const c = await newCtx();
      const first = await connected(c);
      const future = await pausedPost(c, first.row.id as string, 2 * 3_600_000, `a6 15 future ${round}`);
      const inGrace = await pausedPost(c, first.row.id as string, -5 * 60_000, `a6 15 in grace ${round}`);
      const late = await pausedPost(c, first.row.id as string, -40 * 60_000, `a6 15 late ${round}`);
      await pool.query("update connections set status = 'expired', status_reason = 'token_expired', hard_expires_at = now() - interval '1 day' where id = $1", [first.row.id]); // SIMULATED
      const [t1, t2] = [await press(c), await press(c)];
      const [a, b] = await Promise.all([comeBack(t1, c.cookie), comeBack(t2, c.cookie)]);
      expect([a.location, b.location], `round ${round}`).toEqual(["/connect/linkedin?done=1", "/connect/linkedin?done=1"]);
      const rows = await connRows(c);
      expect(rows, `round ${round}`).toHaveLength(1);
      expect(rows[0].id).toBe(first.row.id);
      expect(rows[0]).toMatchObject({ status: "active", status_reason: null });
      expect(conns.credentialsFromRow(rows[0], { refreshTokenOptional: true }).accessToken).toMatch(/^access-/); // bound to THIS row's id, or it throws
      expect(await variantStatus(future)).toBe("scheduled");
      expect(await variantStatus(inGrace)).toBe("scheduled");
      expect(await variantStatus(late)).toBe("missed");
      expect(await jobs(future), `round ${round}`).toBe(1);
      expect(await jobs(inGrace), `round ${round}`).toBe(1);
      expect(await jobs(late)).toBe(0);
      const missedAlerts = await pool.query("select id from alerts where workspace_id = $1 and post_variant_id = $2 and kind = 'missed'", [c.workspaceId, late]);
      expect(missedAlerts.rowCount, `round ${round}`).toBe(1);
    }
  }, 240_000);

  // ---------------------------------------------------------------- the leak scan, last
  it("rows 21 and 64: after all of the above, no token, code, state, session value, Client Secret or encryption key is in the server's output, the database in the clear, or any request FakeLinkedIn saw in a query string; the server never tried to leave the machine", async () => {
    const needles = [...new Set([...li.issued, ...secrets, li.clientSecret, alerts.secretToken].filter((x) => x.length >= 8))];
    expect(needles.length).toBeGreaterThan(10);
    for (const n of needles) expect(log, "the server's output").not.toContain(n);
    expect(log).not.toContain("LOOPBACK-GUARD");
    // every table that could hold one, as text
    const dump = JSON.stringify(
      await Promise.all(
        ["connections", "oauth_states", "platform_apps", "alerts", "publish_attempts", "post_variants", "sessions"].map(async (t) => (await pool.query(`select * from ${t} where workspace_id = any($1::uuid[])`, [made])).rows),
      ),
    );
    for (const n of needles) expect(dump, `the database, in the clear (${n.slice(0, 6)}...)`).not.toContain(n);
    // the requests FakeLinkedIn saw: no secret in a URL
    for (const r of li.requests) for (const n of [...secrets, li.clientSecret]) expect(r.url, r.url.slice(0, 40)).not.toContain(n);
    // every refusal and every answer was a 303 with a relative Location: the server printed nothing about the callback
    expect(alerts.received.every((m) => !JSON.stringify(m.body).includes("access-"))).toBe(true);
  });
});
