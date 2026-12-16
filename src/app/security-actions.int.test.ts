import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Pool } from "pg";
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
