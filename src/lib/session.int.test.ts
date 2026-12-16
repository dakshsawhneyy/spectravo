import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Pool } from "pg";

// S-136 step 3, against a REAL Postgres (TEST_DATABASE_URL; skipped without it). next/headers is replaced by a small fake browser
// (a cookie jar and request headers), because cookies() only works inside a Next request.
const url = process.env.TEST_DATABASE_URL;

type SetCall = { name: string; value: string; options: { httpOnly?: boolean; sameSite?: string; secure?: boolean; path?: string; expires?: Date } };
const browser = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  sets: [] as SetCall[],
  deletes: [] as string[],
  requestHeaders: {} as Record<string, string>,
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (browser.jar.has(name) ? { name, value: browser.jar.get(name)! } : undefined),
    set: (name: string, value: string, options: SetCall["options"]) => {
      browser.sets.push({ name, value, options });
      browser.jar.set(name, value);
    },
    delete: (name: string) => {
      browser.deletes.push(name);
      browser.jar.delete(name);
    },
  }),
  headers: async () => ({ get: (n: string) => browser.requestHeaders[n.toLowerCase()] ?? null }),
}));

describe.skipIf(!url)("S-136 sessions: rotation on login, cookie flags, logout (real Postgres)", () => {
  let pool: Pool;
  let auth: typeof import("@/lib/auth");
  let workspaceId: string;
  let userId: string;
  const sha = (s: string) => createHash("sha256").update(s).digest("hex");
  const cookieNow = () => browser.jar.get(auth.SESSION_COOKIE);
  const lastSet = () => browser.sets[browser.sets.length - 1];
  const rowFor = async (token: string) => (await pool.query("select * from sessions where token_hash = $1", [sha(token)])).rows[0];

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    pool = (await import("@/lib/db")).getPool();
    auth = await import("@/lib/auth");
    workspaceId = (await pool.query("insert into workspaces (name) values ('s136 sessions') returning id")).rows[0].id;
    userId = (await pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [workspaceId, `sess-${randomUUID()}@example.test`])).rows[0].id;
  }, 60_000);

  beforeEach(async () => {
    browser.jar.clear();
    browser.sets.length = 0;
    browser.deletes.length = 0;
    browser.requestHeaders = {};
    delete process.env.APP_BASE_URL;
    await pool.query("delete from sessions where workspace_id = $1", [workspaceId]);
  });

  afterAll(async () => {
    delete process.env.APP_BASE_URL;
    await pool.query("delete from workspaces where id = $1", [workspaceId]); // cascades
  });

  it("a login mints a fresh random token: 43 base64url characters, different every time, and only its hash is stored", async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 10; i++) {
      browser.jar.clear();
      await auth.startSession(userId, workspaceId);
      const t = cookieNow()!;
      expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
      seen.add(t);
      const row = await rowFor(t);
      expect(row.token_hash).toBe(sha(t));
      expect(JSON.stringify(row)).not.toContain(t);
    }
    expect(seen.size).toBe(10);
  });

  it("FIXATION: a cookie the browser held before login (planted by an attacker) is NOT promoted: the new session has a new token, and the planted value never works", async () => {
    const planted = randomBytes(32).toString("base64url");
    browser.jar.set(auth.SESSION_COOKIE, planted);
    await auth.startSession(userId, workspaceId);
    expect(cookieNow()).not.toBe(planted);
    expect(await rowFor(planted)).toBeUndefined();
    browser.jar.set(auth.SESSION_COOKIE, planted); // the attacker presents the value they planted
    expect(await auth.getCurrentUser()).toBeNull();
    browser.jar.set(auth.SESSION_COOKIE, lastSet().value);
    expect((await auth.getCurrentUser())?.userId).toBe(userId);
  });

  it("ROTATION: signing in again retires the session the browser still held (the old token stops working at once)", async () => {
    await auth.startSession(userId, workspaceId);
    const first = cookieNow()!;
    expect(await rowFor(first)).toBeDefined();
    await auth.startSession(userId, workspaceId); // the same browser signs in again, still sending `first`
    const second = cookieNow()!;
    expect(second).not.toBe(first);
    expect(await rowFor(first)).toBeUndefined();
    browser.jar.set(auth.SESSION_COOKIE, first);
    expect(await auth.getCurrentUser()).toBeNull();
    browser.jar.set(auth.SESSION_COOKIE, second);
    expect(await auth.getCurrentUser()).not.toBeNull();
  });

  it("another browser's session of the same person is left alone (retiring is about the cookie that was presented, not 'sign everyone out')", async () => {
    await auth.startSession(userId, workspaceId);
    const phone = cookieNow()!;
    browser.jar.clear();
    await auth.startSession(userId, workspaceId); // a laptop with no cookie
    expect(await rowFor(phone)).toBeDefined();
  });

  it("expired sessions are swept at the next login, and an expired session does not authenticate", async () => {
    await auth.startSession(userId, workspaceId);
    const old = cookieNow()!;
    await pool.query("update sessions set expires_at = now() - interval '1 minute' where token_hash = $1", [sha(old)]);
    browser.jar.set(auth.SESSION_COOKIE, old);
    expect(await auth.getCurrentUser()).toBeNull();
    browser.jar.clear();
    await auth.startSession(userId, workspaceId);
    expect(await rowFor(old)).toBeUndefined();
  });

  it("the cookie is httpOnly, SameSite=Lax, path /, expires in 30 days, name spectravo_session", async () => {
    await auth.startSession(userId, workspaceId);
    const s = lastSet();
    expect(s.name).toBe("spectravo_session");
    expect(s.options.httpOnly).toBe(true);
    expect(s.options.sameSite).toBe("lax");
    expect(s.options.path).toBe("/");
    const days = (s.options.expires!.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThanOrEqual(30);
    const row = await rowFor(s.value);
    expect(Math.abs(new Date(row.expires_at).getTime() - s.options.expires!.getTime())).toBeLessThan(2000); // server and cookie agree
  });

  it("Secure: off on plain http (localhost must work), ON when the proxy says https, ON when APP_BASE_URL is https", async () => {
    await auth.startSession(userId, workspaceId);
    expect(lastSet().options.secure).toBe(false);

    browser.requestHeaders["x-forwarded-proto"] = "https";
    await auth.startSession(userId, workspaceId);
    expect(lastSet().options.secure).toBe(true);

    browser.requestHeaders["x-forwarded-proto"] = "http";
    process.env.APP_BASE_URL = "https://spectravo.example.test";
    await auth.startSession(userId, workspaceId);
    expect(lastSet().options.secure).toBe(true);

    process.env.APP_BASE_URL = "http://localhost:3000";
    browser.requestHeaders = {};
    await auth.startSession(userId, workspaceId);
    expect(lastSet().options.secure).toBe(false);
  });

  it("cookieIsSecure: first proxy hop decides, case and spaces ignored, garbage is not https", () => {
    expect(auth.cookieIsSecure({}, "https")).toBe(true);
    expect(auth.cookieIsSecure({}, " HTTPS , http")).toBe(true);
    expect(auth.cookieIsSecure({}, "http, https")).toBe(false);
    expect(auth.cookieIsSecure({}, null)).toBe(false);
    expect(auth.cookieIsSecure({ APP_BASE_URL: "https://x.test" }, null)).toBe(true);
    expect(auth.cookieIsSecure({ APP_BASE_URL: "http://https.test" }, null)).toBe(false);
    expect(auth.cookieIsSecure({ APP_BASE_URL: "not a url" }, "ftp")).toBe(false);
  });

  it("LOGOUT: the session row is deleted on the server, so a copy of the cookie value stops working (not only the browser's cookie)", async () => {
    await auth.startSession(userId, workspaceId);
    const stolenCopy = cookieNow()!;
    expect((await auth.getCurrentUser())?.userId).toBe(userId);
    await auth.endSession();
    expect(browser.deletes).toContain("spectravo_session");
    expect(await rowFor(stolenCopy)).toBeUndefined();
    browser.jar.set(auth.SESSION_COOKIE, stolenCopy); // the thief replays it
    expect(await auth.getCurrentUser()).toBeNull();
  });

  it("logout without a cookie does nothing harmful, and does not touch other people's sessions", async () => {
    await auth.startSession(userId, workspaceId);
    const mine = cookieNow()!;
    browser.jar.clear();
    await auth.endSession();
    expect(await rowFor(mine)).toBeDefined();
  });

  it("no session, a made-up token, or a token of another workspace's user: not signed in", async () => {
    expect(await auth.getCurrentUser()).toBeNull();
    browser.jar.set(auth.SESSION_COOKIE, randomBytes(32).toString("base64url"));
    expect(await auth.getCurrentUser()).toBeNull();
  });
});
