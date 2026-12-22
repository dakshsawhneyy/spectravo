import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { FakeOAuthPlatform, fakePlatformProvider, type FakeAccount } from "@/test-support/fake-oauth-platform";
import type { Provider } from "@/providers/types";

// S-135 F3: the WIRING of the connect Server Actions and of the callback's real session. callback.int.test.ts proves the engine with a
// stubbed `getUser` and calls `startOAuth` directly; nothing there goes through src/app/connect/actions.ts or through the real
// `getCurrentUser`. Three one-line mutations passed the whole suite (W1: the action passes APP_BASE_URL as the page's origin, W2: the
// action drops its "no session -> go home" line, R5: the route falls back to "the first user in the table"). These tests close that gap:
//   * `next/headers` is replaced by a tiny cookie jar and header bag (a Server Action needs a request; vitest has none),
//   * `next/navigation`'s redirect() throws a marker carrying the address, so a test can read where the action sent the person,
//   * everything else is real: src/lib/auth.ts (real `startSession`, real `getCurrentUser`, real sessions table), the actions, the
//     route handler's default session lookup, the engine, Postgres, and the fake platform over real HTTP.
// Needs TEST_DATABASE_URL (already migrated). Skipped without it.
const url = process.env.TEST_DATABASE_URL;

const jar = vi.hoisted(() => ({ cookies: new Map<string, string>(), headers: new Headers() }));
const fakeProviders = vi.hoisted(() => ({ byPlatform: {} as Record<string, unknown> }));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.cookies.has(name) ? { name, value: jar.cookies.get(name) } : undefined),
    set: (name: string, value: string) => void jar.cookies.set(name, value),
    delete: (name: string) => void jar.cookies.delete(name),
  }),
  headers: async () => jar.headers,
}));

class Redirected extends Error {
  constructor(readonly to: string) {
    super(`redirect ${to}`);
  }
}
vi.mock("next/navigation", () => ({
  redirect: (to: string): never => {
    throw new Redirected(to);
  },
}));

// The real provider list has no X or LinkedIn yet (A2/B1). The actions and the callback look providers up through "@/providers": give them the fakes.
vi.mock("@/providers", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/providers")>();
  return { ...real, getProvider: (p: string) => (fakeProviders.byPlatform[p] as Provider | undefined) ?? real.getProvider(p) };
});

const PORT_BASE = "http://127.0.0.1:3535";
const ALICE: FakeAccount = { id: "acct-alice-001", label: "alice_handle" };

describe.skipIf(!url)("connect actions and the callback's real session (wiring, S-135 F3)", () => {
  const fakeX = new FakeOAuthPlatform();
  let pool: import("pg").Pool;
  let actions: typeof import("./actions");
  let route: typeof import("@/lib/oauth/callback-route");
  let auth: typeof import("@/lib/auth");
  let savedBase: string | undefined;

  type Ctx = { workspaceId: string; userId: string; token: string };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.ENCRYPTION_KEY ||= randomBytes(32).toString("base64");
    process.env.ENCRYPTION_KEY_VERSION ||= "1";
    savedBase = process.env.APP_BASE_URL;
    process.env.APP_BASE_URL = PORT_BASE;
    await fakeX.start();
    fakeProviders.byPlatform.x = fakePlatformProvider("x", fakeX, { pkce: true, refresh: "rotating" });
    pool = (await import("@/lib/db")).getPool();
    actions = await import("./actions");
    route = await import("@/lib/oauth/callback-route");
    auth = await import("@/lib/auth");
  }, 60_000);

  afterAll(async () => {
    await fakeX.stop();
    if (savedBase === undefined) delete process.env.APP_BASE_URL;
    else process.env.APP_BASE_URL = savedBase;
  });

  beforeEach(() => {
    jar.cookies.clear();
    jar.headers = new Headers({ origin: PORT_BASE });
  });

  /** A workspace with one user and a REAL login session (auth.startSession writes the sessions row and sets the cookie in the jar). */
  async function newPerson(): Promise<Ctx> {
    const workspaceId = (await pool.query("insert into workspaces (name) values ('m5 wiring') returning id")).rows[0].id as string;
    const userId = (await pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [workspaceId, `w-${randomUUID()}@example.test`])).rows[0].id as string;
    jar.cookies.clear();
    await auth.startSession(userId, workspaceId);
    const token = jar.cookies.get(auth.SESSION_COOKIE) as string;
    expect(token).toBeTruthy();
    jar.cookies.clear();
    return { workspaceId, userId, token };
  }
  const signInAs = (c: Ctx | null) => {
    jar.cookies.clear();
    if (c) jar.cookies.set(auth.SESSION_COOKIE, c.token);
  };

  const form = (fields: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.set(k, v);
    return f;
  };
  /** Runs a Server Action and returns the address it redirected to. An action that returns without redirecting is a failure of the test. */
  async function where(action: (f: FormData) => Promise<void>, f: FormData): Promise<string> {
    try {
      await action(f);
    } catch (e) {
      if (e instanceof Redirected) return e.to;
      throw e;
    }
    throw new Error("the action returned without redirecting");
  }

  const keysForm = (extra: Record<string, string> = {}) => form({ platform: "x", clientId: fakeX.clientId, clientSecret: fakeX.clientSecret, ...extra });
  const appRows = async (workspaceId: string) => (await pool.query("select * from platform_apps where workspace_id = $1", [workspaceId])).rows;
  const states = async (workspaceId: string) => (await pool.query("select * from oauth_states where workspace_id = $1", [workspaceId])).rows;
  const conns = async (workspaceId: string) => (await pool.query("select * from connections where workspace_id = $1", [workspaceId])).rows;
  const callbackRequest = (q: Record<string, string>) => new Request(`${PORT_BASE}/api/oauth/x/callback?${new URLSearchParams(q).toString()}`);

  /** Saves keys through the action and presses Connect through the action. Returns the platform's address the person is sent to. */
  async function connectThroughActions(c: Ctx): Promise<string> {
    signInAs(c);
    expect(await where(actions.saveAppKeysAction, keysForm())).toBe("/connect/x?e=keys_saved");
    const to = await where(actions.startOAuthAction, form({ platform: "x" }));
    expect(to.startsWith(`${fakeX.url}/authorize?`)).toBe(true);
    return to;
  }

  // ------------------------------------------------------------------------------------------------------------------------------
  describe("the Connect button (startOAuthAction)", () => {
    it("W2: with no session it sends the person home and creates nothing (it never reaches the engine)", async () => {
      const c = await newPerson();
      signInAs(c);
      await where(actions.saveAppKeysAction, keysForm());
      signInAs(null);
      expect(await where(actions.startOAuthAction, form({ platform: "x" }))).toBe("/");
      expect(await states(c.workspaceId)).toHaveLength(0);
    });

    it("a cookie that is not a session (garbage, or a session that has run out) counts as no session", async () => {
      const c = await newPerson();
      signInAs(c);
      await where(actions.saveAppKeysAction, keysForm());
      jar.cookies.set(auth.SESSION_COOKIE, "not-a-session-token");
      expect(await where(actions.startOAuthAction, form({ platform: "x" }))).toBe("/");
      await pool.query("update sessions set expires_at = now() - interval '1 minute' where user_id = $1", [c.userId]);
      signInAs(c);
      expect(await where(actions.startOAuthAction, form({ platform: "x" }))).toBe("/");
      expect(await states(c.workspaceId)).toHaveLength(0);
    });

    it("a platform that is not on the closed list sends the person home, with a session", async () => {
      const c = await newPerson();
      signInAs(c);
      expect(await where(actions.startOAuthAction, form({ platform: "mastodon" }))).toBe("/");
      expect(await where(actions.startOAuthAction, form({ platform: "X" }))).toBe("/");
      expect(await states(c.workspaceId)).toHaveLength(0);
    });

    it("W1: the page's Origin is compared with APP_BASE_URL (localhost vs 127.0.0.1): origin_mismatch, nothing created", async () => {
      const c = await newPerson();
      signInAs(c);
      await where(actions.saveAppKeysAction, keysForm());
      jar.headers = new Headers({ origin: "http://localhost:3535" });
      expect(await where(actions.startOAuthAction, form({ platform: "x" }))).toBe("/connect/x?e=origin_mismatch");
      expect(await states(c.workspaceId)).toHaveLength(0);
      // a different port is a different origin too
      jar.headers = new Headers({ origin: "http://127.0.0.1:3536" });
      expect(await where(actions.startOAuthAction, form({ platform: "x" }))).toBe("/connect/x?e=origin_mismatch");
      expect(await states(c.workspaceId)).toHaveLength(0);
    });

    it("control for the two tests above: with a session and the matching Origin it goes on to the platform, and the new state belongs to the SESSION's user and workspace", async () => {
      const c = await newPerson();
      const to = await connectThroughActions(c);
      const rows = await states(c.workspaceId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ user_id: c.userId, workspace_id: c.workspaceId, platform: "x", purpose: "connect" });
      expect(new URL(to).searchParams.get("redirect_uri")).toBe(`${PORT_BASE}/api/oauth/x/callback`);
    });

    it("the workspace and the user come from the session, never from the form: a forged workspaceId or userId field changes nothing", async () => {
      const mine = await newPerson();
      const other = await newPerson();
      signInAs(mine);
      await where(actions.saveAppKeysAction, keysForm({ workspaceId: other.workspaceId, userId: other.userId }));
      expect(await appRows(mine.workspaceId)).toHaveLength(1);
      expect(await appRows(other.workspaceId)).toHaveLength(0);
      await where(actions.startOAuthAction, form({ platform: "x", workspaceId: other.workspaceId, userId: other.userId }));
      expect(await states(mine.workspaceId)).toHaveLength(1);
      expect(await states(other.workspaceId)).toHaveLength(0);
    });
  });

  describe("the keys and callback-address actions", () => {
    it("no session: both go home and write nothing", async () => {
      const c = await newPerson();
      signInAs(null);
      expect(await where(actions.saveAppKeysAction, keysForm())).toBe("/");
      expect(await where(actions.acknowledgeCallbackAction, form({ platform: "x" }))).toBe("/");
      expect(await appRows(c.workspaceId)).toHaveLength(0);
    });

    it("with a session: the keys are saved for the session's workspace, and an unknown platform goes home", async () => {
      const c = await newPerson();
      signInAs(c);
      expect(await where(actions.saveAppKeysAction, keysForm())).toBe("/connect/x?e=keys_saved");
      expect(await appRows(c.workspaceId)).toHaveLength(1);
      expect(await where(actions.saveAppKeysAction, keysForm({ platform: "nope" }))).toBe("/");
      expect(await where(actions.acknowledgeCallbackAction, form({ platform: "nope" }))).toBe("/");
      expect(await where(actions.acknowledgeCallbackAction, form({ platform: "x" }))).toBe("/connect/x?e=callback_acknowledged");
    });
  });

  // ------------------------------------------------------------------------------------------------------------------------------
  describe("the callback route with its REAL session lookup (no getUser stub)", () => {
    it("the whole trip through the actions and the route: done=1, the connection belongs to the session's workspace, the state is spent", async () => {
      const c = await newPerson();
      const to = await connectThroughActions(c);
      const { code, state } = fakeX.consent(to, ALICE);
      signInAs(c);
      const res = await route.callbackResponse(callbackRequest({ code, state }), "x");
      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toBe("/connect/x?done=1");
      const rows = await conns(c.workspaceId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ platform: "x", external_account_id: ALICE.id });
      expect(await states(c.workspaceId)).toHaveLength(0);
    });

    it("R5: with no session cookie it answers login, saves nothing and KEEPS the pending state (users exist in the table: the first of them must not be picked)", async () => {
      const c = await newPerson();
      const to = await connectThroughActions(c);
      const { code, state } = fakeX.consent(to, ALICE);
      signInAs(null);
      const res = await route.callbackResponse(callbackRequest({ code, state }), "x");
      expect(res.headers.get("location")).toBe("/connect/x?e=login");
      expect(await conns(c.workspaceId)).toHaveLength(0);
      expect(await states(c.workspaceId)).toHaveLength(1);
      // and the person can still finish once signed in: the state was kept
      signInAs(c);
      const again = await route.callbackResponse(callbackRequest({ code, state }), "x");
      expect(again.headers.get("location")).toBe("/connect/x?done=1");
    });

    it("garbage and expired session cookies are answered as login too", async () => {
      const c = await newPerson();
      const to = await connectThroughActions(c);
      const { code, state } = fakeX.consent(to, ALICE);
      jar.cookies.set(auth.SESSION_COOKIE, "not-a-session-token");
      expect((await route.callbackResponse(callbackRequest({ code, state }), "x")).headers.get("location")).toBe("/connect/x?e=login");
      await pool.query("update sessions set expires_at = now() - interval '1 minute' where user_id = $1", [c.userId]);
      signInAs(c);
      expect((await route.callbackResponse(callbackRequest({ code, state }), "x")).headers.get("location")).toBe("/connect/x?e=login");
      expect(await conns(c.workspaceId)).toHaveLength(0);
      expect(await states(c.workspaceId)).toHaveLength(1);
    });

    it("a DIFFERENT person's session on this state: state answer, nothing saved for anyone, and the owner's pending state is kept", async () => {
      const owner = await newPerson();
      const stranger = await newPerson();
      const to = await connectThroughActions(owner);
      const { code, state } = fakeX.consent(to, ALICE);
      signInAs(stranger);
      const res = await route.callbackResponse(callbackRequest({ code, state }), "x");
      expect(res.headers.get("location")).toBe("/connect/x?e=state");
      expect(await conns(owner.workspaceId)).toHaveLength(0);
      expect(await conns(stranger.workspaceId)).toHaveLength(0);
      expect(await states(owner.workspaceId)).toHaveLength(1);
      signInAs(owner);
      expect((await route.callbackResponse(callbackRequest({ code, state }), "x")).headers.get("location")).toBe("/connect/x?done=1");
    });
  });
});
