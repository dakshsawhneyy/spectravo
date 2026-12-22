import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import type { Pool } from "pg";

// S-139 F1 and S-137 F4/L7, against a REAL Postgres (TEST_DATABASE_URL; skipped without it): the sign-in Server Action, called the way the
// browser calls it, with a fake browser per person (cookie jar + request headers). next/navigation's redirect throws, as Next's does.
//   * the Skeptic's attacker repro A1 (a stranger locks the owner out, at no cost, with no proxy) as an end-to-end flow: the stranger IS locked,
//     the owner's own browser (which signed in before) is NOT, a browser without the cookie is;
//   * L7: the action counts a request against ITS address: two requests from one address share a bucket (a mutation that gives every request a
//     new address, `clientAddress(...) + Math.random()`, survived the old tests, which only searched the source for a string).
const url = process.env.TEST_DATABASE_URL;

const browser = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  requestHeaders: {} as Record<string, string>,
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (browser.jar.has(name) ? { name, value: browser.jar.get(name)! } : undefined),
    set: (name: string, value: string) => void browser.jar.set(name, value),
    delete: (name: string) => void browser.jar.delete(name),
  }),
  headers: async () => ({ get: (n: string) => browser.requestHeaders[n.toLowerCase()] ?? null }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
}));

describe.skipIf(!url)("S-139 loginAction end to end (real Postgres)", () => {
  let pool: Pool;
  let actions: typeof import("@/app/actions");
  let auth: typeof import("@/lib/auth");
  let limit: typeof import("@/lib/login-limit");
  let workspaceId: string;
  const password = `pw-${randomBytes(9).toString("hex")}`;
  const email = `act-${randomUUID()}@example.test`;

  /** Calls loginAction as the person whose cookie jar is `jar`; returns where it redirected. */
  async function login(jar: Map<string, string>, typed: string, pw: string, headers: Record<string, string> = {}): Promise<string> {
    browser.jar = jar;
    browser.requestHeaders = headers;
    const form = new FormData();
    form.set("email", typed);
    form.set("password", pw);
    form.set("code", "");
    try {
      await actions.loginAction(form);
    } catch (e) {
      const m = /^NEXT_REDIRECT (.*)$/.exec((e as Error).message);
      if (m) return m[1];
      throw e;
    }
    throw new Error("loginAction did not redirect");
  }
  const WRONG = "wrong-password-xyz";

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    pool = (await import("@/lib/db")).getPool();
    auth = await import("@/lib/auth");
    limit = await import("@/lib/login-limit");
    actions = await import("@/app/actions");
    workspaceId = (await pool.query("insert into workspaces (name) values ('s139 login action') returning id")).rows[0].id;
    await pool.query("insert into users (workspace_id, email, password_hash) values ($1, $2, $3)", [workspaceId, email, await auth.hashPassword(password)]);
  }, 60_000);

  beforeEach(async () => {
    delete process.env.TRUSTED_PROXY_HOPS;
    browser.jar = new Map();
    browser.requestHeaders = {};
    await pool.query("delete from login_attempts");
  });

  afterEach(() => {
    delete process.env.TRUSTED_PROXY_HOPS;
  });

  afterAll(async () => {
    await pool.query("delete from login_attempts");
    await pool.query("delete from workspaces where id = $1", [workspaceId]); // cascades
  });

  describe("A1 (the Skeptic's attacker repro), no proxy: a stranger cannot keep the owner's own browser out", () => {
    it("the owner signs in once (this browser now holds the known-browser cookie and a session); a stranger then locks the shared buckets; the owner's browser still signs in, a new browser does not", async () => {
      const ownersBrowser = new Map<string, string>();
      expect(await login(ownersBrowser, email, password)).toBe("/");
      expect(ownersBrowser.has(auth.SESSION_COOKIE)).toBe(true);
      expect(ownersBrowser.has("spectravo_known")).toBe(true);
      ownersBrowser.delete(auth.SESSION_COOKIE); // the session ended (expired, or the owner logged out); the known-browser cookie stays

      // the stranger: no cookies, each guess carries a different spoofed X-Forwarded-For (ignored: no proxy declared)
      const stranger = new Map<string, string>();
      const seen: string[] = [];
      for (let i = 0; i < limit.LOGIN_LIMITS.pair + 1; i++) seen.push((await login(stranger, email, WRONG, { "x-forwarded-for": `203.0.113.${i + 1}` })).split("&")[0]);
      expect(seen).toEqual([...Array(limit.LOGIN_LIMITS.pair).fill("/?e=bad_login"), "/?e=locked"]); // the stranger IS locked

      // a browser that never signed in is refused too, even with the right password (the documented limit)
      expect((await login(new Map(), email, password)).split("&")[0]).toBe("/?e=locked");
      // the owner's browser is NOT
      expect(await login(ownersBrowser, email, password)).toBe("/");
      expect(ownersBrowser.has(auth.SESSION_COOKIE)).toBe(true);
    }, 90_000);

    it("30 wrong guesses at made-up emails (credential stuffing) fill the global ip bucket; the owner's known browser still signs in", async () => {
      const ownersBrowser = new Map<string, string>();
      await login(ownersBrowser, email, password);
      ownersBrowser.delete(auth.SESSION_COOKIE);
      const rows = limit.bucketKeys("x@example.test", "unknown").ip;
      for (let i = 0; i < limit.LOGIN_LIMITS.ip; i++) await pool.query("insert into login_attempts (bucket, key_hash) values ('ip', $1)", [rows]);
      expect((await login(new Map(), `nobody-${randomUUID()}@example.test`, WRONG)).split("&")[0]).toBe("/?e=locked");
      expect((await login(new Map(), email, password)).split("&")[0]).toBe("/?e=locked");
      expect(await login(ownersBrowser, email, password)).toBe("/");
    }, 90_000);

    it("a stolen cookie is not a free pass for other emails: the owner's cookie with another email is counted in the shared buckets", async () => {
      const ownersBrowser = new Map<string, string>();
      await login(ownersBrowser, email, password);
      const pairKey = limit.bucketKeys("someone@example.test", "unknown");
      for (let i = 0; i < limit.LOGIN_LIMITS.pair; i++) await pool.query("insert into login_attempts (bucket, key_hash) values ('pair', $1)", [pairKey.pair]);
      expect((await login(ownersBrowser, "someone@example.test", WRONG)).split("&")[0]).toBe("/?e=locked");
    }, 60_000);
  });

  describe("L7: the action counts a request against its client address", () => {
    it("with a proxy (TRUSTED_PROXY_HOPS=1): 5 wrong tries from ONE address are 'bad_login', the 6th is 'locked', and then even the right password is", async () => {
      process.env.TRUSTED_PROXY_HOPS = "1";
      const h = { "x-forwarded-for": "198.51.100.7" };
      const seen: string[] = [];
      for (let i = 0; i < limit.LOGIN_LIMITS.pair + 1; i++) seen.push((await login(new Map(), email, WRONG, h)).split("&")[0]);
      expect(seen).toEqual([...Array(limit.LOGIN_LIMITS.pair).fill("/?e=bad_login"), "/?e=locked"]);
      expect((await login(new Map(), email, password, h)).split("&")[0]).toBe("/?e=locked");
    }, 90_000);

    it("the same tries from DIFFERENT addresses do not share a pair bucket (so the first test above really measures the address) and the owner's own address is not locked by them", async () => {
      process.env.TRUSTED_PROXY_HOPS = "1";
      for (let i = 0; i < limit.LOGIN_LIMITS.pair + 1; i++) expect(await login(new Map(), email, WRONG, { "x-forwarded-for": `198.51.100.${i + 20}` })).toBe("/?e=bad_login");
      expect(await login(new Map(), email, password, { "x-forwarded-for": "198.51.100.200" })).toBe("/");
    }, 90_000);

    it("the address is the one the proxy appended (the LAST entry with 1 hop): a client-written first entry that changes every time buys nothing", async () => {
      process.env.TRUSTED_PROXY_HOPS = "1";
      const seen: string[] = [];
      for (let i = 0; i < limit.LOGIN_LIMITS.pair + 1; i++) seen.push((await login(new Map(), email, WRONG, { "x-forwarded-for": `10.9.8.${i + 1}, 198.51.100.9` })).split("&")[0]);
      expect(seen.at(-1)).toBe("/?e=locked");
    }, 90_000);

    it("with no proxy declared a spoofed X-Forwarded-For is ignored: every request shares one address", async () => {
      const seen: string[] = [];
      for (let i = 0; i < limit.LOGIN_LIMITS.pair + 1; i++) seen.push((await login(new Map(), email, WRONG, { "x-forwarded-for": `198.51.100.${i + 1}` })).split("&")[0]);
      expect(seen.at(-1)).toBe("/?e=locked");
    }, 90_000);
  });
});
