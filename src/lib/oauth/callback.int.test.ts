import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { FakeOAuthPlatform, fakePlatformProvider, type FakeAccount } from "@/test-support/fake-oauth-platform";
import { assertNoSecrets, captureOutput } from "@/test-support/no-secrets";
import type { Provider } from "@/providers/types";

// Slice A1, the whole connect round trip against a REAL Postgres (TEST_DATABASE_URL, already migrated) and a fake platform over real HTTP.
// Covers tests 14, 15, 21, 22, 24, 26, 27, 40, 43, 44 and the OAuth rows of 64 (design section 10). Skipped without TEST_DATABASE_URL.
const url = process.env.TEST_DATABASE_URL;

// test 44: count every time anything asks for the database pool, so "404 before any DB access" is a measured fact
vi.mock("@/lib/db", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/db")>();
  return {
    ...real,
    getPool: () => {
      (globalThis as { __poolCalls?: number }).__poolCalls = ((globalThis as { __poolCalls?: number }).__poolCalls ?? 0) + 1;
      return real.getPool();
    },
  };
});
const poolCalls = () => (globalThis as { __poolCalls?: number }).__poolCalls ?? 0;

const BASE = "http://127.0.0.1:3000";
const ALICE: FakeAccount = { id: "acct-alice-001", label: "alice_handle" };
const BOB: FakeAccount = { id: "acct-bob-002", label: "bob_handle" };

describe.skipIf(!url)("OAuth connect round trip (Postgres + fake platform)", () => {
  const fakeX = new FakeOAuthPlatform();
  const fakeLi = new FakeOAuthPlatform();
  let providers: Record<string, Provider>;
  const providerFor = (p: string) => providers[p] ?? null;

  let pool: import("pg").Pool;
  let start: typeof import("@/lib/oauth/start");
  let route: typeof import("@/lib/oauth/callback-route");
  let apps: typeof import("@/lib/platform-apps");
  let conns: typeof import("@/lib/connections");
  let stateStore: typeof import("@/lib/oauth/state-store");

  type Ctx = { workspaceId: string; userId: string; user2Id: string };
  const fakeOf = (p: "x" | "linkedin") => (p === "x" ? fakeX : fakeLi);

  async function newCtx(): Promise<Ctx> {
    const ws = (await pool.query("insert into workspaces (name) values ('m5 oauth') returning id")).rows[0].id as string;
    const mk = async (tag: string) =>
      (await pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [ws, `${tag}-${randomUUID()}@example.test`])).rows[0].id as string;
    return { workspaceId: ws, userId: await mk("u1"), user2Id: await mk("u2") };
  }

  async function saveKeys(c: Ctx, platform: "x" | "linkedin", override?: { clientSecret?: string }) {
    await apps.saveAppKeys({
      workspaceId: c.workspaceId,
      platform,
      clientId: fakeOf(platform).clientId,
      clientSecret: override?.clientSecret ?? fakeOf(platform).clientSecret,
      redirectUri: `${BASE}/api/oauth/${platform}/callback`,
    });
  }

  /** Press Connect: the address the browser would be sent to (null + the refusal code if it is refused). */
  async function press(c: Ctx, platform: "x" | "linkedin", who: "u1" | "u2" = "u1", pageOrigin: string | null = BASE) {
    return start.startOAuth(
      { userId: who === "u1" ? c.userId : c.user2Id, workspaceId: c.workspaceId, platform, pageOrigin },
      { providerFor, appBaseUrl: BASE, env: {} },
    );
  }

  /** The browser comes back from the platform with this code and state, in this person's session (or none). */
  async function comeBack(c: Ctx, platform: string, query: Record<string, string | undefined>, who: "u1" | "u2" | null = "u1", extraHeaders: Record<string, string> = {}) {
    const qs = new URLSearchParams(Object.entries(query).filter((e): e is [string, string] => e[1] !== undefined)).toString();
    const req = new Request(`${BASE}/api/oauth/${platform}/callback?${qs}`, { headers: extraHeaders });
    const user = who === null ? null : { userId: who === "u1" ? c.userId : c.user2Id, workspaceId: c.workspaceId };
    return route.callbackResponse(req, platform, { getUser: async () => user, providerFor });
  }

  /** Connect from start to finish as `account`. Returns the Location the callback answered with. */
  async function connectAs(c: Ctx, platform: "x" | "linkedin", account: FakeAccount, who: "u1" | "u2" = "u1") {
    const s = await press(c, platform, who);
    if (!s.ok) throw new Error(`start refused: ${s.code}`);
    const { code, state } = fakeOf(platform).consent(s.url, account);
    const res = await comeBack(c, platform, { code, state }, who);
    return { res, location: res.headers.get("location"), code, state, authorizeUrl: s.url };
  }

  const connRows = async (c: Ctx, platform?: string) =>
    (await pool.query("select * from connections where workspace_id = $1 and ($2::text is null or platform = $2)", [c.workspaceId, platform ?? null])).rows;
  const stateRows = async (c: Ctx) => (await pool.query("select * from oauth_states where workspace_id = $1", [c.workspaceId])).rows;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.ENCRYPTION_KEY ||= randomBytes(32).toString("base64");
    process.env.ENCRYPTION_KEY_VERSION ||= "1";
    await fakeX.start();
    await fakeLi.start();
    fakeLi.givesRefreshToken = false;
    fakeLi.expiresIn = 5_184_000;
    providers = {
      x: fakePlatformProvider("x", fakeX, { pkce: true, refresh: "rotating" }),
      linkedin: fakePlatformProvider("linkedin", fakeLi, { pkce: false, refresh: "none" }),
    };
    pool = (await import("@/lib/db")).getPool();
    start = await import("@/lib/oauth/start");
    route = await import("@/lib/oauth/callback-route");
    apps = await import("@/lib/platform-apps");
    conns = await import("@/lib/connections");
    stateStore = await import("@/lib/oauth/state-store");
  }, 60_000);

  afterAll(async () => {
    await fakeX.stop();
    await fakeLi.stop();
  });

  // ---------------------------------------------------------------------------------------------------------------------------------
  describe("the happy path", () => {
    it("X: PKCE + rotating refresh token. Saved encrypted and bound to its own row; the state row is gone; done=1", async () => {
      const c = await newCtx();
      await saveKeys(c, "x");
      const r = await connectAs(c, "x", ALICE);
      expect(r.res.status).toBe(303);
      expect(r.location).toBe("/connect/x?done=1");
      // the authorize address carried a PKCE challenge and the fake only issued tokens because the verifier matched it
      const q = new URL(r.authorizeUrl).searchParams;
      expect(q.get("code_challenge_method")).toBe("S256");
      expect(q.get("scope")).toBe("fake.read fake.write");
      const rows = await connRows(c, "x");
      expect(rows).toHaveLength(1);
      const row = rows[0];
      expect(row).toMatchObject({ external_account_id: ALICE.id, account_label: ALICE.label, status: "active", scopes: "fake.read fake.write", hard_expires_at: null });
      expect(new Date(row.token_expires_at).getTime() - Date.now()).toBeGreaterThan(7000 * 1000 - 60_000);
      expect(new Date(row.token_expires_at).getTime() - Date.now()).toBeLessThan(7200 * 1000 + 60_000);
      const creds = conns.credentialsFromRow(row);
      expect(creds.accessToken.startsWith("access-")).toBe(true);
      expect(creds.refreshToken.startsWith("refresh-")).toBe(true);
      // ciphertext only, and bound to this row: copying the access column into the refresh column does not decrypt
      expect(row.access_token_enc).not.toContain(creds.accessToken);
      expect(await stateRows(c)).toHaveLength(0);
      // the self-test line is stored, with no secret in it
      expect(row.last_check).toEqual([{ ok: true, text: "The login works." }]);
      expect(row.last_check_at).not.toBeNull();
    });

    it("LinkedIn: no PKCE, no refresh token. refresh_token_enc is NULL and the hard end is the token's end", async () => {
      const c = await newCtx();
      await saveKeys(c, "linkedin");
      const r = await connectAs(c, "linkedin", ALICE);
      expect(r.location).toBe("/connect/linkedin?done=1");
      expect(new URL(r.authorizeUrl).searchParams.has("code_challenge")).toBe(false);
      const row = (await connRows(c, "linkedin"))[0];
      expect(row.refresh_token_enc).toBeNull();
      expect(row.hard_expires_at).not.toBeNull();
      expect(new Date(row.hard_expires_at).getTime()).toBe(new Date(row.token_expires_at).getTime());
      const days = (new Date(row.hard_expires_at).getTime() - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(59.9);
      expect(days).toBeLessThan(60.1);
      // Bluesky's rule is unchanged: a row without a refresh token is damaged and refuses to decrypt...
      expect(() => conns.credentialsFromRow(row)).toThrow(/no saved refresh token/);
      // ...and LinkedIn asks for the option and gets an empty one
      expect(conns.credentialsFromRow(row, { refreshTokenOptional: true })).toMatchObject({ accessToken: expect.stringMatching(/^access-/), refreshToken: "" });
    });

    it("test 27: connecting binds the pending tabs, and text, switches and positions stay exactly as the person left them", async () => {
      const c = await newCtx();
      await saveKeys(c, "x");
      const post = (await pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, gen_random_uuid(), 'main text') returning id", [c.workspaceId, c.userId])).rows[0].id as string;
      const tab = async (platform: string, body: string, extra: { linked: boolean; included: boolean }) =>
        (await pool.query(
          `insert into post_variants (workspace_id, post_id, pending_platform, body, linked, included, thread_position)
           values ($1, $2, $3, $4, $5, $6, 0) returning id`,
          [c.workspaceId, post, platform, body, extra.linked, extra.included],
        )).rows[0].id as string;
      const xEdited = await tab("x", "my own X wording, edited by hand", { linked: false, included: true });
      // a tab of a post that is switched off for X today, on its own post (one pending X tab per post and position)
      const postOff = (await pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, gen_random_uuid(), 'main text') returning id", [c.workspaceId, c.userId])).rows[0].id as string;
      const xOff = (await pool.query(
        "insert into post_variants (workspace_id, post_id, pending_platform, body, linked, included, thread_position) values ($1, $2, 'x', 'main text', true, false, 0) returning id",
        [c.workspaceId, postOff],
      )).rows[0].id as string;
      // a second post's pending X tab (position 0) and a LinkedIn pending tab that must NOT be touched
      const post2 = (await pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, gen_random_uuid(), 'second') returning id", [c.workspaceId, c.userId])).rows[0].id as string;
      const x2 = (await pool.query("insert into post_variants (workspace_id, post_id, pending_platform, body) values ($1, $2, 'x', 'second') returning id", [c.workspaceId, post2])).rows[0].id as string;
      const li = (await pool.query("insert into post_variants (workspace_id, post_id, pending_platform, body) values ($1, $2, 'linkedin', 'main text') returning id", [c.workspaceId, post2])).rows[0].id as string;
      const snap = async (id: string) => (await pool.query("select body, linked, included, thread_position, status, pending_platform, connection_id from post_variants where id = $1", [id])).rows[0];
      const before = { xEdited: await snap(xEdited), xOff: await snap(xOff), x2: await snap(x2), li: await snap(li) };

      const r = await connectAs(c, "x", ALICE);
      expect(r.location).toBe("/connect/x?done=1");
      const connectionId = (await connRows(c, "x"))[0].id as string;
      for (const [id, key] of [[xEdited, "xEdited"], [xOff, "xOff"], [x2, "x2"]] as const) {
        const after = await snap(id);
        expect(after.connection_id, key).toBe(connectionId);
        expect(after.pending_platform, key).toBeNull();
        expect({ ...after, connection_id: null, pending_platform: "x" }, key).toEqual({ ...before[key], connection_id: null });
      }
      expect(await snap(li)).toEqual(before.li); // LinkedIn is still waiting for LinkedIn
    });

    it("a reconnect of the same account updates the same row (same id) and clears the old reason", async () => {
      const c = await newCtx();
      await saveKeys(c, "x");
      await connectAs(c, "x", ALICE);
      const first = (await connRows(c, "x"))[0];
      await pool.query("update connections set status = 'expired', status_reason = 'refresh_rejected' where id = $1", [first.id]);
      const r = await connectAs(c, "x", ALICE);
      expect(r.location).toBe("/connect/x?done=1");
      const rows = await connRows(c, "x");
      expect(rows).toHaveLength(1);
      expect(rows[0].id).toBe(first.id);
      expect(rows[0]).toMatchObject({ status: "active", status_reason: null });
      expect(rows[0].access_token_enc).not.toBe(first.access_token_enc);
      expect(conns.credentialsFromRow(rows[0]).accessToken).toMatch(/^access-/);
    });
  });

  // ---------------------------------------------------------------------------------------------------------------------------------
  describe("test 21: every way the callback can be wrong ends in its own fixed code, and nothing is saved", () => {
    async function armed(platform: "x" | "linkedin" = "x") {
      const c = await newCtx();
      await saveKeys(c, platform);
      const s = await press(c, platform);
      if (!s.ok) throw new Error("start refused");
      const { code, state } = fakeOf(platform).consent(s.url, ALICE);
      return { c, code, state, platform };
    }
    const nothingSaved = async (c: Ctx) => expect(await connRows(c)).toHaveLength(0);

    it("no state at all", async () => {
      const { c, code } = await armed();
      const res = await comeBack(c, "x", { code });
      expect(res.headers.get("location")).toBe("/connect/x?e=state");
      await nothingSaved(c);
    });

    it("a state that is not one of ours (wrong length, junk, a path trick) never reaches the database", async () => {
      const { c, code } = await armed();
      const before = poolCalls();
      for (const bad of ["short", "x".repeat(200), "../../etc/passwd", "a".repeat(43).replace(/a/g, "%")]) {
        const res = await comeBack(c, "x", { code, state: bad }, "u1");
        expect(res.headers.get("location"), bad).toBe("/connect/x?e=state");
      }
      expect(poolCalls()).toBe(before); // getUser is a stub, handleCallback answered before touching the pool
      await nothingSaved(c);
    });

    it("a well-formed state that was never issued", async () => {
      const { c, code } = await armed();
      const res = await comeBack(c, "x", { code, state: randomBytes(32).toString("base64url") });
      expect(res.headers.get("location")).toBe("/connect/x?e=state");
      await nothingSaved(c);
      expect(await stateRows(c)).toHaveLength(1); // the real one is untouched
    });

    it("a state that belongs to ANOTHER user: refused, and it does not delete that user's pending state", async () => {
      const { c, code, state } = await armed();
      const res = await comeBack(c, "x", { code, state }, "u2");
      expect(res.headers.get("location")).toBe("/connect/x?e=state");
      await nothingSaved(c);
      expect(await stateRows(c)).toHaveLength(1); // still there for its owner
      expect(fakeX.requests.filter((r) => r.url.startsWith("/token") && r.body.includes(code))).toHaveLength(0);
      // the owner can still finish
      const ok = await comeBack(c, "x", { code, state }, "u1");
      expect(ok.headers.get("location")).toBe("/connect/x?done=1");
    });

    it("a state made for LinkedIn cannot be spent on X (and is not consumed by trying)", async () => {
      const c = await newCtx();
      await saveKeys(c, "x");
      await saveKeys(c, "linkedin");
      const s = await press(c, "linkedin");
      if (!s.ok) throw new Error("start refused");
      const { code, state } = fakeLi.consent(s.url, ALICE);
      const res = await comeBack(c, "x", { code, state });
      expect(res.headers.get("location")).toBe("/connect/x?e=state");
      await nothingSaved(c);
      expect(await stateRows(c)).toHaveLength(1);
    });

    it("an expired state (older than ten minutes)", async () => {
      const { c, code, state } = await armed();
      await pool.query("update oauth_states set expires_at = now() - interval '1 second' where workspace_id = $1", [c.workspaceId]);
      const res = await comeBack(c, "x", { code, state });
      expect(res.headers.get("location")).toBe("/connect/x?e=state");
      await nothingSaved(c);
    });

    it("a reused state (the callback delivered twice), and the same code replayed: the second one changes nothing and asks the platform nothing", async () => {
      const { c, code, state } = await armed();
      const first = await comeBack(c, "x", { code, state });
      expect(first.headers.get("location")).toBe("/connect/x?done=1");
      const tokenCalls = fakeX.countOf("/token");
      const second = await comeBack(c, "x", { code, state });
      expect(second.headers.get("location")).toBe("/connect/x?e=state");
      expect(fakeX.countOf("/token")).toBe(tokenCalls);
      expect(await connRows(c, "x")).toHaveLength(1);
    });

    it("two deliveries at the same moment: exactly one wins the state", async () => {
      const { c, code, state } = await armed();
      const [a, b] = await Promise.all([comeBack(c, "x", { code, state }), comeBack(c, "x", { code, state })]);
      const locations = [a.headers.get("location"), b.headers.get("location")].sort();
      expect(locations).toEqual(["/connect/x?done=1", "/connect/x?e=state"]);
      expect(await connRows(c, "x")).toHaveLength(1);
    });

    it("error=access_denied: the state is spent, nothing saved, the platform is not asked", async () => {
      const { c, state } = await armed();
      const tokenCalls = fakeX.countOf("/token");
      const res = await comeBack(c, "x", { error: "access_denied", state });
      expect(res.headers.get("location")).toBe("/connect/x?e=denied");
      expect(fakeX.countOf("/token")).toBe(tokenCalls);
      expect(await stateRows(c)).toHaveLength(0);
      await nothingSaved(c);
    });

    it("no session: login first, and the state is NOT consumed (also with error=): signing in and retrying works", async () => {
      const { c, code, state } = await armed();
      for (const q of [{ code, state }, { error: "access_denied", state }]) {
        const res = await comeBack(c, "x", q, null);
        expect(res.headers.get("location")).toBe("/connect/x?e=login");
      }
      expect(await stateRows(c)).toHaveLength(1);
      await nothingSaved(c);
      const ok = await comeBack(c, "x", { code, state }, "u1");
      expect(ok.headers.get("location")).toBe("/connect/x?done=1");
    });

    it("error=access_denied with ANOTHER user's session cannot delete a pending state", async () => {
      const { c, state } = await armed();
      const res = await comeBack(c, "x", { error: "access_denied", state }, "u2");
      expect(res.headers.get("location")).toBe("/connect/x?e=state");
      expect(await stateRows(c)).toHaveLength(1);
    });

    it("a missing or absurd code (after a valid state) is refused and the state is spent", async () => {
      for (const code of [undefined, "", "x".repeat(5000)]) {
        const { c, state } = await armed();
        const res = await comeBack(c, "x", code === undefined ? { state } : { state, code });
        expect(res.headers.get("location")).toBe("/connect/x?e=state");
        await nothingSaved(c);
      }
    });

    it("test 22: the code ran out (the platform rejects it): code_expired, nothing saved, Connect can be pressed again", async () => {
      const { c, code, state } = await armed();
      fakeX.expireCodes();
      const res = await comeBack(c, "x", { code, state });
      expect(res.headers.get("location")).toBe("/connect/x?e=code_expired");
      await nothingSaved(c);
      const again = await connectAs(c, "x", ALICE);
      expect(again.location).toBe("/connect/x?done=1");
    });

    it.each([
      ["invalid_client", "keys"],
      ["server_error", "unreachable"],
      ["drop", "unreachable"],
    ] as const)("the platform answers %s: %s, nothing saved", async (behavior, expected) => {
      const { c, code, state } = await armed();
      fakeX.tokenBehavior = behavior;
      try {
        const res = await comeBack(c, "x", { code, state });
        expect(res.headers.get("location")).toBe(`/connect/x?e=${expected}`);
        await nothingSaved(c);
      } finally {
        fakeX.tokenBehavior = "ok";
      }
    });

    it("keys that were never saved: no_app; keys that cannot be decrypted: keys", async () => {
      const c = await newCtx();
      await saveKeys(c, "x");
      const s = await press(c, "x");
      if (!s.ok) throw new Error("start refused");
      const { code, state } = fakeX.consent(s.url, ALICE);
      await pool.query("delete from platform_apps where workspace_id = $1", [c.workspaceId]);
      expect((await comeBack(c, "x", { code, state })).headers.get("location")).toBe("/connect/x?e=no_app");

      const c2 = await newCtx();
      await saveKeys(c2, "x");
      const s2 = await press(c2, "x");
      if (!s2.ok) throw new Error("start refused");
      const g2 = fakeX.consent(s2.url, ALICE);
      await pool.query("update platform_apps set client_secret_enc = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==' where workspace_id = $1", [c2.workspaceId]);
      expect((await comeBack(c2, "x", g2)).headers.get("location")).toBe("/connect/x?e=keys");
      await nothingSaved(c2);
    });

    it("a platform with no provider built yet: unavailable, state spent, nothing saved", async () => {
      const c = await newCtx();
      await saveKeys(c, "x");
      const s = await press(c, "x");
      if (!s.ok) throw new Error("start refused");
      const g = fakeX.consent(s.url, ALICE);
      const req = new Request(`${BASE}/api/oauth/x/callback?${new URLSearchParams(g)}`);
      const res = await route.callbackResponse(req, "x", { getUser: async () => ({ userId: c.userId, workspaceId: c.workspaceId }), providerFor: () => null });
      expect(res.headers.get("location")).toBe("/connect/x?e=unavailable");
      await nothingSaved(c);
    });
  });

  // ---------------------------------------------------------------------------------------------------------------------------------
  describe("tests 14, 15, 40: one account per platform, on the first connect too", () => {
    it("test 14: reconnecting as a DIFFERENT account is refused; nothing changes, one row, posts stay paused", async () => {
      const c = await newCtx();
      await saveKeys(c, "linkedin");
      await connectAs(c, "linkedin", ALICE);
      const before = (await connRows(c, "linkedin"))[0];
      // a post paused because the login ended
      const post = (await pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, gen_random_uuid(), 'p') returning id", [c.workspaceId, c.userId])).rows[0].id as string;
      const v = (await pool.query(
        "insert into post_variants (workspace_id, post_id, connection_id, body, status, scheduled_at, scheduled_timezone) values ($1, $2, $3, 'p', 'paused', now() + interval '1 hour', 'UTC') returning id",
        [c.workspaceId, post, before.id],
      )).rows[0].id as string;
      await pool.query("update connections set status = 'expired', status_reason = 'token_expired' where id = $1", [before.id]);
      const r = await connectAs(c, "linkedin", BOB);
      expect(r.location).toBe("/connect/linkedin?e=wrong_account");
      const rows = await connRows(c, "linkedin");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: before.id, external_account_id: ALICE.id, status: "expired", status_reason: "token_expired", access_token_enc: before.access_token_enc });
      expect((await pool.query("select status from post_variants where id = $1", [v])).rows[0].status).toBe("paused");
    });

    it("test 14: a first Connect (purpose=connect) as a different account while a connection exists is refused too; a forged state row changes nothing", async () => {
      const c = await newCtx();
      await saveKeys(c, "x");
      await connectAs(c, "x", ALICE);
      const s = await press(c, "x");
      if (!s.ok) throw new Error("start refused");
      // the start action recorded this as a reconnect; forge the state row to say purpose=connect with no expected account
      await pool.query("update oauth_states set purpose = 'connect', expected_account_id = null where workspace_id = $1", [c.workspaceId]);
      const { code, state } = fakeX.consent(s.url, BOB);
      const res = await comeBack(c, "x", { code, state });
      expect(res.headers.get("location")).toBe("/connect/x?e=wrong_account");
      const rows = await connRows(c, "x");
      expect(rows).toHaveLength(1);
      expect(rows[0].external_account_id).toBe(ALICE.id);
    });

    it("the start action decides connect vs reconnect from the database, ignoring anything the caller says", async () => {
      const c = await newCtx();
      await saveKeys(c, "x");
      await press(c, "x");
      expect((await stateRows(c))[0]).toMatchObject({ purpose: "connect", expected_account_id: null });
      await connectAs(c, "x", ALICE);
      await press(c, "x");
      const latest = (await stateRows(c)).find((r) => r.purpose === "reconnect");
      expect(latest).toMatchObject({ purpose: "reconnect", expected_account_id: ALICE.id });
    });

    it("test 15: two Reconnect clicks / two tabs at once: one row, ciphertext bound to that row's id, tokens readable", async () => {
      for (let round = 0; round < 8; round++) {
        const c = await newCtx();
        await saveKeys(c, "x");
        await connectAs(c, "x", ALICE);
        const mk = async () => {
          const s = await press(c, "x");
          if (!s.ok) throw new Error("start refused");
          return fakeX.consent(s.url, ALICE);
        };
        const [g1, g2] = [await mk(), await mk()];
        const [a, b] = await Promise.all([comeBack(c, "x", g1), comeBack(c, "x", g2)]);
        expect([a.headers.get("location"), b.headers.get("location")]).toEqual(["/connect/x?done=1", "/connect/x?done=1"]);
        const rows = await connRows(c, "x");
        expect(rows, `round ${round}`).toHaveLength(1);
        const creds = conns.credentialsFromRow(rows[0]); // throws if the ciphertext is bound to another id
        expect(creds.accessToken).toMatch(/^access-/);
        expect(creds.refreshToken).toMatch(/^refresh-/);
      }
    });

    it("test 40: two tabs press the FIRST Connect for different accounts at the same moment: one row; the other is told, nothing saved", async () => {
      for (let round = 0; round < 8; round++) {
        const c = await newCtx();
        await saveKeys(c, "linkedin");
        const mk = async (acct: FakeAccount) => {
          const s = await press(c, "linkedin");
          if (!s.ok) throw new Error("start refused");
          return fakeLi.consent(s.url, acct);
        };
        const [g1, g2] = [await mk(ALICE), await mk(BOB)];
        const [a, b] = await Promise.all([comeBack(c, "linkedin", g1), comeBack(c, "linkedin", g2)]);
        const locations = [a.headers.get("location"), b.headers.get("location")].sort();
        expect(locations, `round ${round}`).toEqual(["/connect/linkedin?done=1", "/connect/linkedin?e=wrong_account"]);
        expect(await connRows(c, "linkedin"), `round ${round}`).toHaveLength(1);
      }
    });

    it("test 40: the unique index is the last wall: writers that get PAST the lock lose on the index, and it is reported as already_connected", async () => {
      const c = await newCtx();
      const cred = (acct: FakeAccount) => ({ accessToken: "a-token-value", refreshToken: "r-token-value", accountId: acct.id, accountLabel: acct.label });
      // a competing writer holds an uncommitted first connection for the platform
      const rival = await pool.connect();
      try {
        await rival.query("begin");
        await rival.query(
          `insert into connections (workspace_id, user_id, platform, external_account_id, account_label, access_token_enc, key_version)
           values ($1, $2, 'x', 'rival-account', 'rival', 'c', 1)`,
          [c.workspaceId, c.userId],
        );
        // our save sees no committed row, goes on, and waits on the index entry of the rival
        const ours = conns.saveOAuthConnection({ workspaceId: c.workspaceId, userId: c.userId, platform: "x", credentials: cred(ALICE) });
        await new Promise((r) => setTimeout(r, 400));
        await rival.query("commit");
        await expect(ours).resolves.toEqual({ ok: false, reason: "already_connected" });
      } finally {
        rival.release();
      }
      const rows = await connRows(c, "x");
      expect(rows).toHaveLength(1);
      expect(rows[0].external_account_id).toBe("rival-account");
    });

    it("test 40: the plain saveConnection (no platform lock) loses on the index too, and a direct SQL insert of a second row is refused; Bluesky is not limited", async () => {
      const c = await newCtx();
      const cred = (acct: string) => ({ accessToken: "a-token-value", refreshToken: "r-token-value", accountId: acct, accountLabel: acct });
      const results = await Promise.allSettled([
        conns.saveConnection({ workspaceId: c.workspaceId, userId: c.userId, platform: "linkedin", credentials: cred("one") }),
        conns.saveConnection({ workspaceId: c.workspaceId, userId: c.userId, platform: "linkedin", credentials: cred("two") }),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
      expect(lost.reason).toMatchObject({ code: "23505", constraint: "connections_one_per_platform_m5" });
      await expect(
        pool.query(
          `insert into connections (workspace_id, user_id, platform, external_account_id, account_label, access_token_enc, key_version)
           values ($1, $2, 'linkedin', 'direct', 'direct', 'c', 1)`,
          [c.workspaceId, c.userId],
        ),
      ).rejects.toMatchObject({ code: "23505", constraint: "connections_one_per_platform_m5" });
      // the same on another workspace is fine, and Bluesky can still have several in one
      const other = await newCtx();
      await conns.saveConnection({ workspaceId: other.workspaceId, userId: other.userId, platform: "linkedin", credentials: cred("one") });
      for (const acct of ["b1", "b2", "b3"]) await conns.saveConnection({ workspaceId: c.workspaceId, userId: c.userId, platform: "bluesky", credentials: cred(acct) });
      expect(await connRows(c, "bluesky")).toHaveLength(3);
    });
  });

  // ---------------------------------------------------------------------------------------------------------------------------------
  describe("start: the guards in front of the Connect button (tests 23, 24, 43)", () => {
    it("test 24: APP_BASE_URL moved after the keys were saved: Connect is blocked until the person says they updated the platform", async () => {
      const c = await newCtx();
      await saveKeys(c, "x"); // saved with http://127.0.0.1:3000/...
      const moved = await start.startOAuth({ userId: c.userId, workspaceId: c.workspaceId, platform: "x", pageOrigin: "http://127.0.0.1:3100" }, { providerFor, appBaseUrl: "http://127.0.0.1:3100", env: {} });
      expect(moved).toEqual({ ok: false, code: "callback_changed" });
      expect(await stateRows(c)).toHaveLength(0);
      expect(await apps.acknowledgeCallback(c.workspaceId, "x", "http://127.0.0.1:3100/api/oauth/x/callback")).toBe(true);
      const ok = await start.startOAuth({ userId: c.userId, workspaceId: c.workspaceId, platform: "x", pageOrigin: "http://127.0.0.1:3100" }, { providerFor, appBaseUrl: "http://127.0.0.1:3100", env: {} });
      expect(ok.ok).toBe(true);
      if (ok.ok) expect(new URL(ok.url).searchParams.get("redirect_uri")).toBe("http://127.0.0.1:3100/api/oauth/x/callback");
    });

    it("test 23: opened at localhost while the callback is on 127.0.0.1: blocked, no state created", async () => {
      const c = await newCtx();
      await saveKeys(c, "x");
      expect(await press(c, "x", "u1", "http://localhost:3000")).toEqual({ ok: false, code: "origin_mismatch" });
      expect(await press(c, "x", "u1", null)).toEqual({ ok: false, code: "origin_mismatch" });
      expect(await stateRows(c)).toHaveLength(0);
    });

    it("test 43: a public APP_BASE_URL is blocked, unless M5_ALLOW_NON_LOOPBACK=1; loopback hosts are untouched", async () => {
      const c = await newCtx();
      await saveKeys(c, "x");
      for (const appBaseUrl of ["https://spectravo.example.com", "http://203.0.113.5:3000"]) {
        const blocked = await start.startOAuth({ userId: c.userId, workspaceId: c.workspaceId, platform: "x", pageOrigin: appBaseUrl }, { providerFor, appBaseUrl, env: {} });
        expect(blocked, appBaseUrl).toEqual({ ok: false, code: "non_loopback" });
      }
      expect(await stateRows(c)).toHaveLength(0);
      // lifted by the one env line (the keys were saved for the loopback address, so the next guard speaks: the address changed)
      const lifted = await start.startOAuth({ userId: c.userId, workspaceId: c.workspaceId, platform: "x", pageOrigin: "https://spectravo.example.com" }, { providerFor, appBaseUrl: "https://spectravo.example.com", env: { M5_ALLOW_NON_LOOPBACK: "1" } });
      expect(lifted).toEqual({ ok: false, code: "callback_changed" });
    });

    it("unset APP_BASE_URL is not replaced by a default; no keys; a platform with no provider; a platform that is not an OAuth platform", async () => {
      const c = await newCtx();
      expect(await start.startOAuth({ userId: c.userId, workspaceId: c.workspaceId, platform: "x", pageOrigin: BASE }, { providerFor, appBaseUrl: undefined, env: {} })).toEqual({ ok: false, code: "no_base_url" });
      expect(await press(c, "x")).toEqual({ ok: false, code: "no_app" });
      await saveKeys(c, "x");
      expect(await start.startOAuth({ userId: c.userId, workspaceId: c.workspaceId, platform: "x", pageOrigin: BASE }, { providerFor: () => null, appBaseUrl: BASE, env: {} })).toEqual({ ok: false, code: "unavailable" });
      for (const platform of ["bluesky", "evil", "", "__proto__"]) {
        expect(await start.startOAuth({ userId: c.userId, workspaceId: c.workspaceId, platform, pageOrigin: BASE }, { providerFor, appBaseUrl: BASE, env: {} }), platform).toEqual({ ok: false, code: "unavailable" });
      }
    });

    it("pending states are capped per person and platform, and the expired ones are swept", async () => {
      const c = await newCtx();
      await saveKeys(c, "x");
      for (let i = 0; i < stateStore.MAX_PENDING_PER_PLATFORM + 5; i++) await press(c, "x");
      expect((await stateRows(c)).length).toBe(stateStore.MAX_PENDING_PER_PLATFORM);
      await pool.query("update oauth_states set expires_at = now() - interval '1 minute' where workspace_id = $1", [c.workspaceId]);
      expect(await stateStore.sweepExpiredStates(pool)).toBeGreaterThanOrEqual(stateStore.MAX_PENDING_PER_PLATFORM);
      expect(await stateRows(c)).toHaveLength(0);
    });
  });

  // ---------------------------------------------------------------------------------------------------------------------------------
  describe("test 44: the callback route", () => {
    it("/api/oauth/evil/callback is a 404 before ANY database, session or provider code", async () => {
      const getUser = vi.fn(async () => null);
      const handle = vi.fn();
      const before = poolCalls();
      for (const platform of ["evil", "bluesky", "X", "x ", "../x", "__proto__", "constructor", ""]) {
        const res = await route.callbackResponse(new Request(`${BASE}/api/oauth/${platform}/callback?code=c&state=s`), platform, { getUser, handle });
        expect(res.status, platform).toBe(404);
        expect(res.headers.get("location")).toBeNull();
      }
      expect(getUser).not.toHaveBeenCalled();
      expect(handle).not.toHaveBeenCalled();
      expect(poolCalls()).toBe(before);
    });

    it("every answer is a 303 with a RELATIVE Location that ignores Host and X-Forwarded-*, with the safe headers", async () => {
      const c = await newCtx();
      await saveKeys(c, "x");
      const hostile = { host: "evil.example", "x-forwarded-host": "evil.example", "x-forwarded-proto": "https", "x-forwarded-for": "6.6.6.6", origin: "https://evil.example" };
      const cases: Array<[string, Record<string, string>, "u1" | null]> = [
        ["login", { code: "c", state: "s" }, null],
        ["state", { code: "c", state: "s" }, "u1"],
        ["state", {}, "u1"],
      ];
      for (const [expected, q, who] of cases) {
        const res = await comeBack(c, "x", q, who, hostile);
        expect(res.status).toBe(303);
        const loc = res.headers.get("location")!;
        expect(loc).toBe(`/connect/x?e=${expected}`);
        expect(loc.startsWith("/") && !loc.startsWith("//")).toBe(true);
        expect(loc).not.toMatch(/evil|https?:/i);
        expect(res.headers.get("referrer-policy")).toBe("no-referrer");
        expect(res.headers.get("cache-control")).toBe("no-store");
      }
      // and a good flow with the hostile headers lands on the same relative address
      const s = await press(c, "x");
      if (!s.ok) throw new Error("start refused");
      const g = fakeX.consent(s.url, ALICE);
      const ok = await comeBack(c, "x", g, "u1", hostile);
      expect(ok.headers.get("location")).toBe("/connect/x?done=1");
    });

    it("whatever the platform sends in the query (error text, description) never appears in the redirect", async () => {
      const c = await newCtx();
      await saveKeys(c, "x");
      const s = await press(c, "x");
      if (!s.ok) throw new Error("start refused");
      const g = fakeX.consent(s.url, ALICE);
      const res = await comeBack(c, "x", { state: g.state, error: "access_denied", error_description: `<script>alert(1)</script> ${["sk", "live", "1234567890"].join("_")}`, error_uri: "https://evil.example" });
      expect(res.headers.get("location")).toBe("/connect/x?e=denied");
    });

    it("an unexpected failure inside the callback is a fixed code and a fixed log phrase, never the error", async () => {
      const cap = captureOutput();
      let res: Response;
      try {
        res = await route.callbackResponse(new Request(`${BASE}/api/oauth/x/callback?code=SECRETCODE12345&state=${"s".repeat(43)}`), "x", {
          getUser: async () => {
            throw new Error(["boom post", "gres://user:SECRETPASSWORD@db/x?code=SECRETCODE12345"].join(""));
          },
        });
      } finally {
        cap.restore();
      }
      expect(res.headers.get("location")).toBe("/connect/x?e=unreachable");
      assertNoSecrets(cap.text(), { code: "SECRETCODE12345", password: "SECRETPASSWORD" }, "the log");
      expect(cap.text()).toContain("oauth: a callback failed");
    });
  });

  // ---------------------------------------------------------------------------------------------------------------------------------
  describe("tests 26 and 64 (OAuth rows): nothing secret in a log, a URL, the database or a redirect", () => {
    it("runs the whole flow plus every refusal and greps everything", async () => {
      const cap = captureOutput();
      const locations: string[] = [];
      const c = await newCtx();
      let secrets: Record<string, string> = {};
      try {
        await saveKeys(c, "x");
        const ok = await connectAs(c, "x", ALICE);
        locations.push(ok.location!);
        // refusals with real secrets in play
        const s1 = await press(c, "x");
        if (!s1.ok) throw new Error("x");
        const g1 = fakeX.consent(s1.url, BOB);
        locations.push((await comeBack(c, "x", g1)).headers.get("location")!); // wrong_account
        const s2 = await press(c, "x");
        if (!s2.ok) throw new Error("x");
        const g2 = fakeX.consent(s2.url, ALICE);
        fakeX.tokenBehavior = "invalid_client";
        locations.push((await comeBack(c, "x", g2)).headers.get("location")!); // keys
        fakeX.tokenBehavior = "ok";
        const s3 = await press(c, "x");
        if (!s3.ok) throw new Error("x");
        const g3 = fakeX.consent(s3.url, ALICE);
        fakeX.expireCodes();
        locations.push((await comeBack(c, "x", g3)).headers.get("location")!); // code_expired
        locations.push((await comeBack(c, "x", g3)).headers.get("location")!); // replay
        const row = (await connRows(c, "x"))[0];
        const creds = conns.credentialsFromRow(row);
        secrets = { clientSecret: fakeX.clientSecret, accessToken: creds.accessToken, refreshToken: creds.refreshToken };
        // every value the fake ever handed out (tokens, codes, verifiers)
        fakeX.issued.forEach((v, i) => (secrets[`issued-${i}`] = v));
      } finally {
        cap.restore();
      }
      // 1. nothing printed
      assertNoSecrets(cap.text(), secrets, "console and stdout/stderr");
      // 2. no redirect carries any of it, and all are fixed short codes
      for (const l of locations) {
        assertNoSecrets(l, secrets, "a redirect address");
        expect(l).toMatch(/^\/connect\/x\?(done=1|e=[a-z_]+)$/);
      }
      expect(locations).toEqual(["/connect/x?done=1", "/connect/x?e=wrong_account", "/connect/x?e=keys", "/connect/x?e=code_expired", "/connect/x?e=state"]);
      // 3. no request to the platform carried a token, secret, verifier or code in its ADDRESS (they travel in the body or a header)
      for (const r of fakeX.requests) assertNoSecrets(r.url, secrets, `the address of ${r.method} ${r.url.split("?")[0]}`);
      // 4. the database holds the secrets only as ciphertext (platform_apps, connections, oauth_states) and the state only as a hash
      const dump = JSON.stringify([
        (await pool.query("select * from platform_apps where workspace_id = $1", [c.workspaceId])).rows,
        (await pool.query("select * from connections where workspace_id = $1", [c.workspaceId])).rows.map((r) => ({ ...r, last_check: undefined })),
        (await pool.query("select * from oauth_states where workspace_id = $1", [c.workspaceId])).rows,
        (await pool.query("select * from alerts where workspace_id = $1", [c.workspaceId])).rows,
        (await pool.query("select * from settings where workspace_id = $1", [c.workspaceId])).rows,
      ]);
      assertNoSecrets(dump, secrets, "the database");
      // 5. the stored self-test text holds none either
      const last = JSON.stringify((await connRows(c, "x"))[0].last_check);
      assertNoSecrets(last, secrets, "last_check");
      // 6. the saved Client Secret reads back only through getAppCredentials and is write-only everywhere else
      const summary = await apps.getAppSummary(c.workspaceId, "x");
      assertNoSecrets(JSON.stringify(summary), secrets, "the app summary the page gets");
      expect(Object.keys(summary!).sort()).toEqual(["clientId", "redirectUri"]);
      // 7. the authorize address (what leaves for the browser) holds the client id but never the secret or the verifier
      const s = await press(c, "x");
      if (s.ok) assertNoSecrets(s.url, secrets, "the authorize address");
    });

    it("a self-test line that quotes a token, the secret or the code is stored with it cut out; a self-test that throws never undoes the connect", async () => {
      const c = await newCtx();
      await saveKeys(c, "x");
      const original = providers.x;
      providers.x = {
        ...original,
        oauth: {
          ...original.oauth!,
          selfTest: async ({ accessToken, app }) => [
            { ok: true, text: `ok with ${accessToken} and ${app.clientSecret} (${"y".repeat(400)})` },
            { ok: false, text: `Bearer ${accessToken}` },
          ],
        },
      };
      try {
        await connectAs(c, "x", ALICE);
        const row = (await connRows(c, "x"))[0];
        const stored = JSON.stringify(row.last_check);
        const creds = conns.credentialsFromRow(row);
        expect(stored).not.toContain(creds.accessToken);
        expect(stored).not.toContain(fakeX.clientSecret);
        expect(stored).toContain("[hidden]");
        expect((row.last_check as Array<{ text: string }>)[0].text.length).toBeLessThanOrEqual(300);
        // a self-test that blows up: the connection stays
        providers.x = { ...original, oauth: { ...original.oauth!, selfTest: async () => { throw new Error("boom"); } } };
        const c2 = await newCtx();
        await saveKeys(c2, "x");
        const r = await connectAs(c2, "x", BOB);
        expect(r.location).toBe("/connect/x?done=1");
        expect(await connRows(c2, "x")).toHaveLength(1);
      } finally {
        providers.x = original;
      }
    });

    it("saved Client Secret: AES-256-GCM ciphertext bound to workspace and platform (test 61e, platform half)", async () => {
      const a = await newCtx();
      const b = await newCtx();
      await saveKeys(a, "x");
      await saveKeys(b, "x");
      const ra = (await pool.query("select client_secret_enc from platform_apps where workspace_id = $1", [a.workspaceId])).rows[0].client_secret_enc as string;
      expect(ra).not.toContain(fakeX.clientSecret);
      // B's row now holds A's ciphertext: it does not decrypt for B
      await pool.query("update platform_apps set client_secret_enc = $2 where workspace_id = $1", [b.workspaceId, ra]);
      await expect(apps.getAppCredentials(b.workspaceId, "x")).rejects.toThrow(/Could not decrypt/);
      // and A's row copied under another platform name does not decrypt either
      await pool.query("insert into platform_apps (workspace_id, platform, client_id, client_secret_enc, key_version, redirect_uri) select workspace_id, 'linkedin', client_id, client_secret_enc, key_version, redirect_uri from platform_apps where workspace_id = $1 and platform = 'x'", [a.workspaceId]);
      await expect(apps.getAppCredentials(a.workspaceId, "linkedin")).rejects.toThrow(/Could not decrypt/);
      // A's own still works
      expect((await apps.getAppCredentials(a.workspaceId, "x"))?.clientSecret).toBe(fakeX.clientSecret);
      // an error message never includes the secret
      try {
        await apps.getAppCredentials(b.workspaceId, "x");
      } catch (err) {
        expect((err as Error).message).not.toContain(fakeX.clientSecret);
      }
    });
  });
});
