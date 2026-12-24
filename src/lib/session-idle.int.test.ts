import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Pool } from "pg";

// S-184 item 3: the idle session timeout (sliding) next to the absolute 30-day limit. Against a REAL Postgres (TEST_DATABASE_URL; skipped
// without it), with a CONTROLLABLE CLOCK: startSession(user, workspace, now) and getCurrentUser(now) take the time as an argument, so a test
// moves "now" by days without waiting and without fake timers (which would also freeze the database driver).
const url = process.env.TEST_DATABASE_URL;

const browser = vi.hoisted(() => ({ jar: new Map<string, string>(), sets: [] as { name: string; value: string; options: { expires?: Date } }[], requestHeaders: {} as Record<string, string> }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (browser.jar.has(name) ? { name, value: browser.jar.get(name)! } : undefined),
    set: (name: string, value: string, options: { expires?: Date }) => {
      browser.sets.push({ name, value, options });
      browser.jar.set(name, value);
    },
    delete: (name: string) => void browser.jar.delete(name),
  }),
  headers: async () => ({ get: (n: string) => browser.requestHeaders[n.toLowerCase()] ?? null }),
}));

const DAY = 86_400_000;
const T0 = new Date("2026-03-01T09:00:00.000Z");
const at = (days: number, extraMs = 0) => new Date(T0.getTime() + days * DAY + extraMs);

describe("S-184 idle timeout: the settings (no database)", () => {
  it("SESSION_IDLE_DAYS: a whole number of days from 1 up; anything else is the default 14", async () => {
    const { sessionIdleMs, DEFAULT_SESSION_IDLE_DAYS } = await import("@/lib/auth");
    expect(DEFAULT_SESSION_IDLE_DAYS).toBe(14);
    expect(sessionIdleMs({})).toBe(14 * DAY);
    expect(sessionIdleMs({ SESSION_IDLE_DAYS: "" })).toBe(14 * DAY);
    expect(sessionIdleMs({ SESSION_IDLE_DAYS: "3" })).toBe(3 * DAY);
    expect(sessionIdleMs({ SESSION_IDLE_DAYS: " 7 " })).toBe(7 * DAY);
    expect(sessionIdleMs({ SESSION_IDLE_DAYS: "1" })).toBe(DAY);
    for (const bad of ["0", "-1", "2.5", "1e1", "abc", "14 days", "0x10", "99999", "+3", "٣"]) expect(sessionIdleMs({ SESSION_IDLE_DAYS: bad }), bad).toBe(14 * DAY);
  });

  it("slideExpiry: now + idle, but never past the start + 30 days", async () => {
    const { slideExpiry } = await import("@/lib/auth");
    expect(slideExpiry(T0, at(0), 14 * DAY)).toEqual(at(14));
    expect(slideExpiry(T0, at(10), 14 * DAY)).toEqual(at(24));
    expect(slideExpiry(T0, at(20), 14 * DAY)).toEqual(at(30)); // capped by the absolute limit
    expect(slideExpiry(T0, at(29), 14 * DAY)).toEqual(at(30));
    expect(slideExpiry(T0, at(5), 40 * DAY)).toEqual(at(30)); // an idle limit longer than 30 days changes nothing
  });

  it("src/proxy.ts never asks who is signed in (so a request it refuses cannot extend a session): it imports no session code and no database", () => {
    const src = readFileSync(path.resolve(__dirname, "../proxy.ts"), "utf8");
    expect(src).not.toMatch(/from "@\/lib\/(auth|db|known-browser|login-limit)"/);
    expect(src).not.toContain("getCurrentUser");
    expect(readFileSync(path.resolve(__dirname, "host-allow.ts"), "utf8")).not.toMatch(/from "@\/lib\/(auth|db)"/);
  });
});

describe.skipIf(!url)("S-184 idle timeout (real Postgres, controllable clock)", () => {
  let pool: Pool;
  let auth: typeof import("@/lib/auth");
  let workspaceId: string;
  let userId: string;
  const sha = (s: string) => createHash("sha256").update(s).digest("hex");
  const token = () => browser.jar.get(auth.SESSION_COOKIE)!;
  const row = async () => (await pool.query("select expires_at, created_at from sessions where token_hash = $1", [sha(token())])).rows[0] as { expires_at: Date; created_at: Date } | undefined;
  const signIn = async (now: Date) => {
    browser.jar.clear();
    await auth.startSession(userId, workspaceId, now);
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    pool = (await import("@/lib/db")).getPool();
    auth = await import("@/lib/auth");
    workspaceId = (await pool.query("insert into workspaces (name) values ('s184 idle') returning id")).rows[0].id;
    userId = (await pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [workspaceId, `idle-${randomUUID()}@example.test`])).rows[0].id;
  }, 60_000);

  beforeEach(async () => {
    browser.jar.clear();
    browser.sets.length = 0;
    browser.requestHeaders = {};
    delete process.env.SESSION_IDLE_DAYS;
    delete process.env.APP_BASE_URL;
    await pool.query("delete from sessions where workspace_id = $1", [workspaceId]);
    await pool.query("delete from known_browsers where workspace_id = $1", [workspaceId]);
  });

  afterAll(async () => {
    delete process.env.SESSION_IDLE_DAYS;
    await pool.query("delete from workspaces where id = $1", [workspaceId]); // cascades
  });

  it("a new session: the row starts at the clock's time, its idle deadline is 14 days later, and the COOKIE carries the 30-day absolute end", async () => {
    await signIn(at(0));
    const r = (await row())!;
    expect(r.created_at).toEqual(at(0));
    expect(r.expires_at).toEqual(at(14));
    const cookie = browser.sets.filter((s) => s.name === auth.SESSION_COOKIE).at(-1)!;
    expect(cookie.options.expires).toEqual(at(30));
  });

  it("not used for 14 days: it ends, to the millisecond (valid 1 ms before, refused at the deadline and after)", async () => {
    await signIn(at(0));
    expect(await auth.getCurrentUser(at(14, -1))).not.toBeNull();
    await signIn(at(0)); // the use above moved the deadline; start again for the edge itself
    expect(await auth.getCurrentUser(at(14))).toBeNull();
    await signIn(at(0));
    expect(await auth.getCurrentUser(at(14, 1))).toBeNull();
    await signIn(at(0));
    expect(await auth.getCurrentUser(at(20))).toBeNull();
  });

  it("an ended session stays ended: a later look does not bring it back and does not move its deadline", async () => {
    await signIn(at(0));
    expect(await auth.getCurrentUser(at(15))).toBeNull();
    expect((await row())!.expires_at).toEqual(at(14));
    expect(await auth.getCurrentUser(at(15, 1000))).toBeNull();
  });

  it("sliding: every use moves the deadline to now + 14 days, so a session used every 10 days lives until the 30-day end", async () => {
    await signIn(at(0));
    expect(await auth.getCurrentUser(at(10))).not.toBeNull();
    expect((await row())!.expires_at).toEqual(at(24));
    expect(await auth.getCurrentUser(at(20))).not.toBeNull();
    expect((await row())!.expires_at).toEqual(at(30)); // 20 + 14 = 34, capped at the absolute end
    expect(await auth.getCurrentUser(at(29, 3_600_000))).not.toBeNull();
  });

  it("the absolute limit stays as today: 30 days after sign-in it ends however busy it was (valid 1 ms before, refused at day 30)", async () => {
    await signIn(at(0));
    for (const d of [7, 14, 21, 28]) expect(await auth.getCurrentUser(at(d)), `day ${d}`).not.toBeNull();
    expect((await row())!.expires_at).toEqual(at(30));
    expect(await auth.getCurrentUser(at(30, -1))).not.toBeNull();
    expect(await auth.getCurrentUser(at(30))).toBeNull();
    expect(await auth.getCurrentUser(at(30, 1))).toBeNull();
    expect(await auth.getCurrentUser(at(31))).toBeNull();
  });

  it("the absolute limit holds even if a row's idle deadline was written far in the future (the check does not trust expires_at alone)", async () => {
    await signIn(at(0));
    await pool.query("update sessions set expires_at = $2 where token_hash = $1", [sha(token()), at(400)]);
    expect(await auth.getCurrentUser(at(31))).toBeNull(); // first look is after day 30: refused by created_at + 30 d, whatever expires_at says
    expect((await row())!.expires_at).toEqual(at(400)); // and a refused look moves nothing
    await signIn(at(0));
    await pool.query("update sessions set expires_at = $2 where token_hash = $1", [sha(token()), at(400)]);
    expect(await auth.getCurrentUser(at(29))).not.toBeNull();
    expect((await row())!.expires_at).toEqual(at(30)); // a use pulls a too-far deadline back to the absolute end
    expect(await auth.getCurrentUser(at(30))).toBeNull();
  });

  it("SESSION_IDLE_DAYS is honoured: 3 days idle ends it at day 3, 1 day at day 1; a bad value means 14", async () => {
    process.env.SESSION_IDLE_DAYS = "3";
    await signIn(at(0));
    expect((await row())!.expires_at).toEqual(at(3));
    expect(await auth.getCurrentUser(at(3, -1))).not.toBeNull();
    await signIn(at(0));
    expect(await auth.getCurrentUser(at(3))).toBeNull();
    process.env.SESSION_IDLE_DAYS = "1";
    await signIn(at(0));
    expect(await auth.getCurrentUser(at(1))).toBeNull();
    process.env.SESSION_IDLE_DAYS = "nonsense";
    await signIn(at(0));
    expect((await row())!.expires_at).toEqual(at(14));
  });

  it("nothing is extended by a request that has no valid session: no cookie, an unknown cookie, an ended session", async () => {
    await signIn(at(0));
    const real = token();
    const before = (await pool.query("select token_hash, expires_at from sessions where workspace_id = $1 order by token_hash", [workspaceId])).rows;
    browser.jar.clear();
    expect(await auth.getCurrentUser(at(1))).toBeNull(); // no cookie
    browser.jar.set(auth.SESSION_COOKIE, "x".repeat(43));
    expect(await auth.getCurrentUser(at(1))).toBeNull(); // unknown cookie
    browser.jar.set(auth.SESSION_COOKIE, real);
    expect(await auth.getCurrentUser(at(15))).toBeNull(); // ended
    const after = (await pool.query("select token_hash, expires_at from sessions where workspace_id = $1 order by token_hash", [workspaceId])).rows;
    expect(after).toEqual(before);
  });

  it("using one session does not touch another session of the same person", async () => {
    await signIn(at(0));
    const first = token();
    browser.jar.clear(); // a second browser has its own cookie jar (a sign-in with the first cookie in hand would retire that session: fixation rule)
    await auth.startSession(userId, workspaceId, at(1));
    browser.jar.set(auth.SESSION_COOKIE, first);
    const secondExpiry = async () => (await pool.query("select expires_at from sessions where token_hash <> $1 and workspace_id = $2", [sha(first), workspaceId])).rows[0].expires_at;
    const before = await secondExpiry();
    expect(await auth.getCurrentUser(at(5))).not.toBeNull();
    expect(await secondExpiry()).toEqual(before);
  });

  it("a session from before this change (idle deadline = 30 days after sign-in) gets the idle rule at its next use, never a longer life", async () => {
    await signIn(at(0));
    await pool.query("update sessions set expires_at = $2 where token_hash = $1", [sha(token()), at(30)]);
    expect(await auth.getCurrentUser(at(20))).not.toBeNull();
    expect((await row())!.expires_at).toEqual(at(30));
    await signIn(at(0));
    await pool.query("update sessions set expires_at = $2 where token_hash = $1", [sha(token()), at(30)]);
    expect(await auth.getCurrentUser(at(2))).not.toBeNull();
    expect((await row())!.expires_at).toEqual(at(16)); // 2 + 14: shortened from 30 to the idle rule
    expect(await auth.getCurrentUser(at(16))).toBeNull();
  });

  it("signing in sweeps the sessions that have ended (by the clock it was given), and keeps the ones that have not", async () => {
    await signIn(at(0));
    const old = token();
    await signIn(at(20)); // the old one's deadline (day 14) has passed by day 20
    expect((await pool.query("select 1 from sessions where token_hash = $1", [sha(old)])).rowCount).toBe(0);
    const young = token();
    await signIn(at(25));
    expect((await pool.query("select 1 from sessions where token_hash = $1", [sha(young)])).rowCount).toBe(1);
  });

  it("the real clock still works with no argument (the app's own calls): a fresh session is valid now and slides to about 14 days from now", async () => {
    await auth.startSession(userId, workspaceId);
    expect(await auth.getCurrentUser()).not.toBeNull();
    const days = ((await row())!.expires_at.getTime() - Date.now()) / DAY;
    expect(days).toBeGreaterThan(13.99);
    expect(days).toBeLessThanOrEqual(14);
  });

  it("logout and 'sign out everywhere' still end the session at once", async () => {
    await signIn(at(0));
    await auth.endSession();
    expect((await pool.query("select 1 from sessions where workspace_id = $1", [workspaceId])).rowCount).toBe(0);
    await signIn(at(0));
    await auth.signOutEverywhere({ userId, workspaceId });
    browser.jar.set(auth.SESSION_COOKIE, "y".repeat(43));
    expect(await auth.getCurrentUser(at(1))).toBeNull();
  });
});
