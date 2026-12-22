import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { readFileSync } from "node:fs";
import { totp } from "@/lib/totp";

// S-137 (F3, F4/T3), against a REAL Postgres (TEST_DATABASE_URL; skipped without it): the Server Actions behind /security, called the way the
// browser calls them. next/headers is a small fake browser (cookie jar + request headers), next/navigation's redirect throws like Next's does.
const url = process.env.TEST_DATABASE_URL;

type SetCall = { name: string; value: string; options: { httpOnly?: boolean; sameSite?: string; secure?: boolean; path?: string; expires?: Date; maxAge?: number } };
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
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
}));

describe.skipIf(!url)("S-137 the /security actions (real Postgres)", () => {
  let pool: Pool;
  let auth: typeof import("@/lib/auth");
  let tf: typeof import("@/lib/two-factor");
  let act: typeof import("@/app/security-actions");
  let messages: typeof import("@/lib/security-panel");
  let workspaceId: string;
  let userId: string;
  const email = `sec-${randomUUID()}@example.test`;
  const password = `pw-${randomBytes(9).toString("hex")}`;
  const sha = (s: string) => createHash("sha256").update(s).digest("hex");
  const now = () => Date.now() / 1000;
  const form = (o: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(o)) f.set(k, v);
    return f;
  };
  const alive = async (tokens: string[]) => {
    const out: string[] = [];
    for (const t of tokens) if ((await pool.query("select 1 from sessions where token_hash = $1", [sha(t)])).rowCount === 1) out.push(t);
    return out;
  };
  /** Another browser that is signed in: a session row nobody holds in this fake browser's jar. */
  async function otherBrowser() {
    const t = randomBytes(32).toString("base64url");
    await pool.query("insert into sessions (workspace_id, user_id, token_hash, expires_at) values ($1, $2, $3, now() + interval '30 days')", [workspaceId, userId, sha(t)]);
    return t;
  }
  /** This browser signs in for real (startSession sets the cookie in the fake jar). Returns its token. */
  async function signedIn() {
    browser.jar.clear();
    await auth.startSession(userId, workspaceId);
    return browser.jar.get(auth.SESSION_COOKIE)!;
  }
  async function reset() {
    browser.jar.clear();
    browser.sets.length = 0;
    browser.deletes.length = 0;
    browser.requestHeaders = {};
    await pool.query("delete from login_attempts");
    await pool.query("delete from sessions where workspace_id = $1", [workspaceId]);
    await pool.query("delete from known_browsers where workspace_id = $1", [workspaceId]);
    await tf.cancelSetup({ userId, workspaceId });
    if ((await tf.twoFactorState(userId, workspaceId)) === "on") await tf.turnOff({ userId, workspaceId }, null);
  }
  /** Switches 2FA on through the real actions; returns the secret and the recovery codes. */
  async function turnOn(): Promise<{ secret: string; recoveryCodes: string[] }> {
    if (!browser.jar.has(auth.SESSION_COOKIE)) await signedIn();
    const started = await act.startTwoFactorAction();
    const done = await act.confirmTwoFactorAction({ state: "pending" }, form({ password, code: totp(started.secret!, now()) }));
    if (!done.recoveryCodes) throw new Error(`2FA did not go on: ${done.message}`);
    return { secret: started.secret!, recoveryCodes: done.recoveryCodes };
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.ENCRYPTION_KEY ||= randomBytes(32).toString("base64");
    process.env.ENCRYPTION_KEY_VERSION ||= "1";
    pool = (await import("@/lib/db")).getPool();
    auth = await import("@/lib/auth");
    tf = await import("@/lib/two-factor");
    act = await import("@/app/security-actions");
    messages = await import("@/lib/security-panel");
    workspaceId = (await pool.query("insert into workspaces (name) values ('s139 security actions') returning id")).rows[0].id;
    userId = (await pool.query("insert into users (workspace_id, email, password_hash) values ($1, $2, $3) returning id", [workspaceId, email, await auth.hashPassword(password)])).rows[0].id;
  }, 60_000);

  beforeEach(reset);

  afterAll(async () => {
    await pool.query("delete from login_attempts");
    await pool.query("delete from workspaces where id = $1", [workspaceId]); // cascades
  });

  describe("F3: turning 2FA on or off signs out every other browser (and only the other ones)", () => {
    it("ON: the browser that does it stays signed in, every other session of the person is gone", async () => {
      const mine = await signedIn();
      const elsewhere = [await otherBrowser(), await otherBrowser()];
      expect(await alive([mine, ...elsewhere])).toHaveLength(3);
      await turnOn();
      expect(await tf.twoFactorState(userId, workspaceId)).toBe("on");
      expect(await alive([mine, ...elsewhere])).toEqual([mine]);
      expect(await auth.getCurrentUser()).not.toBeNull(); // this browser still works
    });

    it("ON with a wrong password or a wrong code: nobody is signed out", async () => {
      const mine = await signedIn();
      const elsewhere = await otherBrowser();
      const started = await act.startTwoFactorAction();
      const badPassword = await act.confirmTwoFactorAction({ state: "pending" }, form({ password: "not-the-password", code: totp(started.secret!, now()) }));
      expect(badPassword.message).toBe(messages.PANEL_MESSAGES.wrong_password);
      const badCode = await act.confirmTwoFactorAction({ state: "pending" }, form({ password, code: "000000" === totp(started.secret!, now()) ? "111111" : "000000" }));
      expect(badCode.message).toBe(messages.PANEL_MESSAGES.bad_code);
      expect(await alive([mine, elsewhere])).toEqual([mine, elsewhere]);
    });

    it("OFF: the browser that does it stays signed in, every other session of the person is gone", async () => {
      const { secret } = await turnOn();
      const mine = await signedIn();
      const elsewhere = await otherBrowser();
      const off = await act.disableTwoFactorAction({ state: "on" }, form({ password, code: totp(secret, now() + 30) }));
      expect(off).toMatchObject({ state: "off", ok: true });
      expect(await alive([mine, elsewhere])).toEqual([mine]);
    });

    it("cancelling an unfinished setup signs nobody out", async () => {
      const mine = await signedIn();
      const elsewhere = await otherBrowser();
      await act.startTwoFactorAction();
      expect(await act.cancelTwoFactorSetupAction()).toMatchObject({ state: "off", ok: true });
      expect(await alive([mine, elsewhere])).toEqual([mine, elsewhere]);
    });
  });

  describe("F3: 'Sign out everywhere'", () => {
    const knownRows = async () => Number((await pool.query("select count(*) from known_browsers where user_id = $1", [userId])).rows[0].count);
    async function redirectOf(fn: () => Promise<unknown>): Promise<string> {
      try {
        await fn();
      } catch (e) {
        const m = /^NEXT_REDIRECT (.*)$/.exec((e as Error).message);
        if (m) return m[1];
        throw e;
      }
      throw new Error("no redirect");
    }

    it("ends every session of the person (this browser's too), every known-browser cookie, and removes both cookies from this browser; then goes to the sign-in screen", async () => {
      const mine = await signedIn(); // also gives this browser a known-browser cookie
      const elsewhere = [await otherBrowser(), await otherBrowser()];
      await pool.query("insert into known_browsers (workspace_id, user_id, token_hash, expires_at) values ($1, $2, $3, now() + interval '1 day')", [workspaceId, userId, sha(randomUUID())]);
      expect(await knownRows()).toBe(2);
      expect(await redirectOf(() => act.signOutEverywhereAction())).toBe("/");
      expect(await alive([mine, ...elsewhere])).toEqual([]);
      expect(await knownRows()).toBe(0);
      expect(browser.jar.has(auth.SESSION_COOKIE)).toBe(false);
      expect(browser.jar.has("spectravo_known")).toBe(false);
      expect(browser.deletes).toEqual(expect.arrayContaining([auth.SESSION_COOKIE, "spectravo_known"]));
      expect(await auth.getCurrentUser()).toBeNull();
    });

    it("another person's sessions and known browsers are left alone", async () => {
      const otherUser = (await pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [workspaceId, `sec2-${randomUUID()}@example.test`])).rows[0].id as string;
      const theirs = randomBytes(32).toString("base64url");
      await pool.query("insert into sessions (workspace_id, user_id, token_hash, expires_at) values ($1, $2, $3, now() + interval '30 days')", [workspaceId, otherUser, sha(theirs)]);
      await pool.query("insert into known_browsers (workspace_id, user_id, token_hash, expires_at) values ($1, $2, $3, now() + interval '1 day')", [workspaceId, otherUser, sha(randomUUID())]);
      await signedIn();
      await redirectOf(() => act.signOutEverywhereAction());
      expect(await alive([theirs])).toEqual([theirs]);
      expect(Number((await pool.query("select count(*) from known_browsers where user_id = $1", [otherUser])).rows[0].count)).toBe(1);
    });

    it("without a session it does nothing at all (a stranger cannot sign the owner out by calling the action)", async () => {
      const elsewhere = await otherBrowser();
      await pool.query("insert into known_browsers (workspace_id, user_id, token_hash, expires_at) values ($1, $2, $3, now() + interval '1 day')", [workspaceId, userId, sha(randomUUID())]);
      browser.jar.clear();
      expect(await redirectOf(() => act.signOutEverywhereAction())).toBe("/");
      expect(await alive([elsewhere])).toEqual([elsewhere]);
      expect(await knownRows()).toBe(1);
      // a made-up session cookie is no session either
      browser.jar.set(auth.SESSION_COOKIE, randomBytes(32).toString("base64url"));
      await redirectOf(() => act.signOutEverywhereAction());
      expect(await alive([elsewhere])).toEqual([elsewhere]);
    });

    it("afterwards a browser that was 'known' has lost its exemption: with the shared buckets full, its right password is refused", async () => {
      const oldCookie = (await (async () => { await signedIn(); return browser.jar.get("spectravo_known")!; })());
      const limit = await import("@/lib/login-limit");
      for (let i = 0; i < limit.LOGIN_LIMITS.pair; i++) await pool.query("insert into login_attempts (bucket, key_hash) values ('pair', $1)", [limit.bucketKeys(email, "unknown").pair]);
      expect((await auth.signIn(email, password, "unknown", "", oldCookie)).kind).toBe("ok"); // known: not refused by the full pair bucket
      for (let i = 0; i < limit.LOGIN_LIMITS.pair; i++) await pool.query("insert into login_attempts (bucket, key_hash) values ('pair', $1)", [limit.bucketKeys(email, "unknown").pair]);
      await redirectOf(() => act.signOutEverywhereAction());
      expect((await auth.signIn(email, password, "unknown", "", oldCookie)).kind).toBe("locked"); // revoked: counted in the shared buckets again
    }, 60_000);

    it("the page's button posts this very action (a form whose action is signOutEverywhereAction) and says what it does", () => {
      const page = readFileSync("src/app/security/page.tsx", "utf8");
      expect(page).toMatch(/<form action=\{signOutEverywhereAction\}>\s*<button type="submit"[^>]*>Sign out everywhere<\/button>/);
      expect(page).toContain('from "@/app/security-actions"');
    });
  });

  describe("S-141 R2: the known-browser rule also holds for the password check on /security (switching 2FA on or off)", () => {
    const BUCKETS = ["pair", "account", "ip"] as const;
    /** Strangers have filled one shared bucket (as if they sent that many wrong guesses): a browser WITHOUT the known cookie is refused now. */
    async function strangersFill(bucket: (typeof BUCKETS)[number]) {
      const limit = await import("@/lib/login-limit");
      const key = limit.bucketKeys(email, "unknown")[bucket];
      for (let i = 0; i < limit.LOGIN_LIMITS[bucket]; i++) await pool.query("insert into login_attempts (bucket, key_hash) values ($1, $2)", [bucket, key]);
    }

    for (const bucket of BUCKETS) {
      it(`switch ON, ${bucket} bucket full: refused 'Too many attempts' without the known cookie, and it works WITH it (2FA is then really on)`, async () => {
        await signedIn(); // a real sign-in: session + known-browser cookie in this browser's jar
        const cookie = browser.jar.get("spectravo_known")!;
        expect(cookie).toBeTruthy();
        const started = await act.startTwoFactorAction();
        await strangersFill(bucket);

        browser.jar.delete("spectravo_known"); // the same session, but a browser the server has no 'known' record for
        const refused = await act.confirmTwoFactorAction({ state: "pending" }, form({ password, code: totp(started.secret!, now()) }));
        expect(refused.message).toBe(messages.PANEL_MESSAGES.locked);
        expect(await tf.twoFactorState(userId, workspaceId)).toBe("pending"); // nothing was switched on

        browser.jar.set("spectravo_known", cookie);
        const done = await act.confirmTwoFactorAction({ state: "pending" }, form({ password, code: totp(started.secret!, now()) }));
        expect(done).toMatchObject({ state: "on", ok: true });
        expect(await tf.twoFactorState(userId, workspaceId)).toBe("on");
      }, 60_000);

      it(`switch OFF, ${bucket} bucket full: refused 'Too many attempts' without the known cookie, and it works WITH it (2FA is then really off)`, async () => {
        const { secret } = await turnOn();
        await signedIn();
        const cookie = browser.jar.get("spectravo_known")!;
        await strangersFill(bucket);

        browser.jar.delete("spectravo_known");
        const refused = await act.disableTwoFactorAction({ state: "on" }, form({ password, code: totp(secret, now() + 30) }));
        expect(refused).toMatchObject({ state: "on", message: messages.PANEL_MESSAGES.locked });
        expect(await tf.twoFactorState(userId, workspaceId)).toBe("on");

        browser.jar.set("spectravo_known", cookie);
        const done = await act.disableTwoFactorAction({ state: "on" }, form({ password, code: totp(secret, now() + 30) }));
        expect(done).toMatchObject({ state: "off", ok: true });
        expect(await tf.twoFactorState(userId, workspaceId)).toBe("off");
      }, 60_000);
    }

    it("the exemption does not skip the password: a known browser with the WRONG password gets 'wrong password' (counted in its own bucket, 10 tries, then locked), shared buckets full or not", async () => {
      await signedIn();
      await act.startTwoFactorAction();
      await strangersFill("pair");
      const limit = await import("@/lib/login-limit");
      for (let i = 0; i < limit.LOGIN_LIMITS.known; i++) {
        const r = await act.confirmTwoFactorAction({ state: "pending" }, form({ password: "not-the-password", code: "000000" }));
        expect(r.message, `try ${i + 1}`).toBe(messages.PANEL_MESSAGES.wrong_password);
      }
      const eleventh = await act.confirmTwoFactorAction({ state: "pending" }, form({ password: "not-the-password", code: "000000" }));
      expect(eleventh.message).toBe(messages.PANEL_MESSAGES.locked);
    }, 120_000);

    it("a known-browser cookie that was made for ANOTHER email does not lift the lock on this person's password check", async () => {
      await signedIn();
      const other = (await pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [workspaceId, `sec3-${randomUUID()}@example.test`])).rows[0].id as string;
      const foreign = randomBytes(32).toString("base64url");
      await pool.query("insert into known_browsers (workspace_id, user_id, token_hash, expires_at) values ($1, $2, $3, now() + interval '1 day')", [workspaceId, other, sha(foreign)]);
      const started = await act.startTwoFactorAction();
      await strangersFill("pair");
      browser.jar.set("spectravo_known", foreign);
      const r = await act.confirmTwoFactorAction({ state: "pending" }, form({ password, code: totp(started.secret!, now()) }));
      expect(r.message).toBe(messages.PANEL_MESSAGES.locked);
    });
  });

  describe("F4 / T3: switching 2FA off needs a CODE, not only the password", () => {
    it("the right password with an EMPTY code (the `required` attribute removed in the browser) is refused, 2FA stays on, nobody is signed out", async () => {
      const { secret } = await turnOn();
      const mine = await signedIn();
      const elsewhere = await otherBrowser();
      for (const code of ["", "   "]) {
        const r = await act.disableTwoFactorAction({ state: "on" }, form({ password, code }));
        expect(r.state, JSON.stringify(code)).toBe("on");
        expect(r.message).toBe(messages.PANEL_MESSAGES.bad_code);
      }
      expect(await tf.twoFactorState(userId, workspaceId)).toBe("on");
      expect(await alive([mine, elsewhere])).toEqual([mine, elsewhere]);
      // the same form with the right code does switch it off (so the refusal above was about the code, nothing else)
      expect((await act.disableTwoFactorAction({ state: "on" }, form({ password, code: totp(secret, now() + 30) }))).state).toBe("off");
    });

    it("a code field that is missing from the form altogether is refused the same way", async () => {
      await turnOn();
      await signedIn();
      const r = await act.disableTwoFactorAction({ state: "on" }, form({ password }));
      expect(r).toMatchObject({ state: "on", message: messages.PANEL_MESSAGES.bad_code });
      expect(await tf.twoFactorState(userId, workspaceId)).toBe("on");
    });

    it("an empty code is refused at the library door too (confirmPassword with code '' is not 'no code asked')", async () => {
      await turnOn();
      expect(await auth.confirmPassword(email, password, "unknown", "")).toEqual({ ok: false, why: "bad_code" });
      expect(await auth.confirmPassword(email, password, "unknown", undefined)).toEqual({ ok: true }); // only the sign-IN-less call (setup) asks for no code
    });

    it("the wrong password with a valid code is refused (and the code is not burnt by it)", async () => {
      const { secret } = await turnOn();
      await signedIn();
      const code = totp(secret, now() + 30);
      expect((await act.disableTwoFactorAction({ state: "on" }, form({ password: "nope", code }))).message).toBe(messages.PANEL_MESSAGES.wrong_password);
      expect((await act.disableTwoFactorAction({ state: "on" }, form({ password, code }))).state).toBe("off");
    });
  });
});
