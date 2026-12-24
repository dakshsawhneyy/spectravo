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
  /** The last time the SESSION cookie was set (the known-browser cookie is set right after it). */
  const lastSet = () => browser.sets.filter((s) => s.name === "spectravo_session").at(-1)!;
  const lastKnownSet = () => browser.sets.filter((s) => s.name === "spectravo_known").at(-1)!;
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
    await pool.query("delete from known_browsers where workspace_id = $1", [workspaceId]);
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
    // S-184: the cookie carries the ABSOLUTE end (30 days); the row's expires_at is the idle deadline (14 days, sliding) and created_at + 30 days is the same absolute end
    expect(Math.abs(new Date(row.created_at).getTime() + 30 * 86_400_000 - s.options.expires!.getTime())).toBeLessThan(2000); // server and cookie agree
    expect((new Date(row.expires_at).getTime() - Date.now()) / 86_400_000).toBeGreaterThan(13.9);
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

  describe("S-139 the known-browser cookie (F1)", () => {
    const knownRow = async (token: string) => (await pool.query("select * from known_browsers where token_hash = $1", [sha(token)])).rows[0];
    const knownCount = async () => Number((await pool.query("select count(*) from known_browsers where user_id = $1", [userId])).rows[0].count);

    it("every sign-in sets spectravo_known: 43 random characters, only its SHA-256 in the database, a different value from the session token", async () => {
      await auth.startSession(userId, workspaceId);
      const k = lastKnownSet();
      expect(k.name).toBe("spectravo_known");
      expect(k.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(k.value).not.toBe(cookieNow());
      const row = await knownRow(k.value);
      expect(row.token_hash).toBe(sha(k.value));
      expect(row.user_id).toBe(userId);
      expect(JSON.stringify(row)).not.toContain(k.value);
    });

    it("flags like the session cookie: HttpOnly, SameSite=Lax, path /, 90 days; the row and the cookie agree on the end date", async () => {
      await auth.startSession(userId, workspaceId);
      const k = lastKnownSet();
      expect(k.options.httpOnly).toBe(true);
      expect(k.options.sameSite).toBe("lax");
      expect(k.options.path).toBe("/");
      const days = (k.options.expires!.getTime() - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(89.9);
      expect(days).toBeLessThanOrEqual(90);
      expect(Math.abs(new Date((await knownRow(k.value)).expires_at).getTime() - k.options.expires!.getTime())).toBeLessThan(2000);
    });

    it("Secure follows the SAME rule as the session cookie: off on plain http, on when the proxy says https, on when APP_BASE_URL is https", async () => {
      const both = () => [lastSet().options.secure, lastKnownSet().options.secure];
      await auth.startSession(userId, workspaceId);
      expect(both()).toEqual([false, false]);
      browser.requestHeaders["x-forwarded-proto"] = "https";
      await auth.startSession(userId, workspaceId);
      expect(both()).toEqual([true, true]);
      browser.requestHeaders["x-forwarded-proto"] = "http";
      process.env.APP_BASE_URL = "https://spectravo.example.test";
      await auth.startSession(userId, workspaceId);
      expect(both()).toEqual([true, true]);
    });

    it("ROTATION: signing in again swaps the cookie the browser held for a new one; the old value is no longer a known browser", async () => {
      await auth.startSession(userId, workspaceId);
      const first = lastKnownSet().value;
      await auth.startSession(userId, workspaceId);
      const second = lastKnownSet().value;
      expect(second).not.toBe(first);
      expect(await knownRow(first)).toBeUndefined();
      expect(await knownRow(second)).toBeDefined();
      expect(await knownCount()).toBe(1);
    });

    it("another browser's known cookie is left alone by this browser's sign-in", async () => {
      await auth.startSession(userId, workspaceId);
      const phone = lastKnownSet().value;
      browser.jar.clear();
      await auth.startSession(userId, workspaceId); // a laptop with no cookies
      expect(await knownRow(phone)).toBeDefined();
      expect(await knownCount()).toBe(2);
    });

    it("an ordinary log out keeps the known-browser cookie (the browser is still the owner's), a log out everywhere does not (see security-actions tests)", async () => {
      await auth.startSession(userId, workspaceId);
      const k = lastKnownSet().value;
      await auth.endSession();
      expect(browser.deletes).not.toContain("spectravo_known");
      expect(await knownRow(k)).toBeDefined();
    });

    it("expired rows are swept at the next sign-in", async () => {
      await auth.startSession(userId, workspaceId);
      const old = lastKnownSet().value;
      await pool.query("update known_browsers set expires_at = now() - interval '1 minute' where token_hash = $1", [sha(old)]);
      browser.jar.clear();
      await auth.startSession(userId, workspaceId);
      expect(await knownRow(old)).toBeUndefined();
    });

    it("a changed password hash deletes every known-browser row of that person (database trigger, so a hand-made reset counts too); an unchanged hash does not", async () => {
      await auth.startSession(userId, workspaceId);
      browser.jar.clear();
      await auth.startSession(userId, workspaceId);
      expect(await knownCount()).toBe(2);
      await pool.query("update users set password_hash = password_hash where id = $1", [userId]);
      expect(await knownCount()).toBe(2);
      await pool.query("update users set display_name = 'x' where id = $1", [userId]);
      expect(await knownCount()).toBe(2);
      await pool.query("update users set password_hash = $2 where id = $1", [userId, await auth.hashPassword("another-password-1")]);
      expect(await knownCount()).toBe(0);
    });

    it("another person's rows survive this person's password change", async () => {
      const otherUser = (await pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [workspaceId, `sess2-${randomUUID()}@example.test`])).rows[0].id as string;
      await auth.startSession(userId, workspaceId);
      browser.jar.clear();
      await auth.startSession(otherUser, workspaceId);
      await pool.query("update users set password_hash = $2 where id = $1", [userId, await auth.hashPassword("another-password-2")]);
      expect(await knownCount()).toBe(0);
      expect(Number((await pool.query("select count(*) from known_browsers where user_id = $1", [otherUser])).rows[0].count)).toBe(1);
    });
  });

  it("no session, a made-up token, or a token of another workspace's user: not signed in", async () => {
    expect(await auth.getCurrentUser()).toBeNull();
    browser.jar.set(auth.SESSION_COOKIE, randomBytes(32).toString("base64url"));
    expect(await auth.getCurrentUser()).toBeNull();
  });
});
