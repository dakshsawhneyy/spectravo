import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { assertNoSecrets, captureOutput } from "@/test-support/no-secrets";
import { base32Decode, hashRecoveryCode, normalizeRecoveryCode, totp } from "@/lib/totp";

// S-136 step 7, against a REAL Postgres (TEST_DATABASE_URL; skipped without it): optional TOTP 2FA on the Spectravo login.
// The rules: off by default; a half-finished setup does not change login; once on, a password alone is not enough; a code works once;
// ten recovery codes work once each; the secret is encrypted bound to its row and column; nothing secret is logged or left in plain text.
const url = process.env.TEST_DATABASE_URL;

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }),
  headers: async () => ({ get: () => null }),
}));

describe.skipIf(!url)("S-136 two-factor sign-in (real Postgres)", () => {
  let pool: Pool;
  let auth: typeof import("@/lib/auth");
  let tf: typeof import("@/lib/two-factor");
  let crypto: typeof import("@/lib/crypto");
  let workspaceId: string;
  const password = `pw-${randomBytes(9).toString("hex")}`;
  let n = 0;
  const addr = () => `203.0.113.${(++n % 250) + 1}-${randomBytes(3).toString("hex")}`;
  const now = () => Date.now() / 1000;
  const notThisCode = (secret: string) => (totp(secret, now()) === "000000" ? "111111" : "000000");

  async function newUser() {
    const email = `tfa-${randomUUID()}@example.test`;
    const hash = await auth.hashPassword(password);
    const userId = (await pool.query("insert into users (workspace_id, email, password_hash) values ($1, $2, $3) returning id", [workspaceId, email, hash])).rows[0].id as string;
    return { userId, workspaceId, email };
  }
  /** Sets 2FA up the way the screen does; returns what a person would hold (secret and recovery codes). */
  async function enable(who: { userId: string; workspaceId: string; email: string }) {
    const began = await tf.beginSetup(who);
    if (!began.ok) throw new Error("begin refused");
    const done = await tf.confirmSetup(who, totp(began.secret, now()), null);
    if (!done.ok) throw new Error("confirm refused");
    return { secret: began.secret, recoveryCodes: done.recoveryCodes };
  }
  const row = async (userId: string) => (await pool.query("select * from users where id = $1", [userId])).rows[0];

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.ENCRYPTION_KEY ||= randomBytes(32).toString("base64");
    process.env.ENCRYPTION_KEY_VERSION ||= "1";
    pool = (await import("@/lib/db")).getPool();
    auth = await import("@/lib/auth");
    tf = await import("@/lib/two-factor");
    crypto = await import("@/lib/crypto");
    workspaceId = (await pool.query("insert into workspaces (name) values ('s136 2fa') returning id")).rows[0].id;
  }, 60_000);

  beforeEach(async () => {
    await pool.query("delete from login_attempts");
  });

  afterAll(async () => {
    await pool.query("delete from login_attempts");
    await pool.query("delete from workspaces where id = $1", [workspaceId]); // cascades to users and recovery codes
  });

  it("OFF by default: a new account has no 2FA columns set, and sign-in needs only the password", async () => {
    const who = await newUser();
    const r = await row(who.userId);
    expect([r.totp_secret_enc, r.totp_key_version, r.totp_enabled_at, r.totp_last_step]).toEqual([null, null, null, null]);
    expect(await tf.twoFactorState(who.userId, workspaceId)).toBe("off");
    expect((await auth.signIn(who.email, password, addr())).kind).toBe("ok");
  });

  it("a half-finished setup (secret shown, no code confirmed) changes nothing at sign-in; cancelling forgets the secret", async () => {
    const who = await newUser();
    const began = await tf.beginSetup(who);
    expect(began.ok).toBe(true);
    expect(await tf.twoFactorState(who.userId, workspaceId)).toBe("pending");
    expect((await auth.signIn(who.email, password, addr())).kind).toBe("ok");
    const shown = await tf.pendingSetup(who);
    expect(shown?.secret).toBe(began.ok ? began.secret : "");
    await tf.cancelSetup(who);
    expect(await tf.twoFactorState(who.userId, workspaceId)).toBe("off");
    expect(await tf.pendingSetup(who)).toBeNull();
  });

  it("starting setup again replaces the pending secret (the old one no longer confirms)", async () => {
    const who = await newUser();
    const a = await tf.beginSetup(who);
    const b = await tf.beginSetup(who);
    if (!a.ok || !b.ok) throw new Error("begin refused");
    expect(a.secret).not.toBe(b.secret);
    expect((await tf.confirmSetup(who, totp(a.secret, now()), null)).ok).toBe(false);
    expect((await tf.confirmSetup(who, totp(b.secret, now()), null)).ok).toBe(true);
  });

  it("confirming needs a RIGHT code: a wrong one leaves it pending; the right one switches it on and returns 10 recovery codes once", async () => {
    const who = await newUser();
    const began = await tf.beginSetup(who);
    if (!began.ok) throw new Error("begin refused");
    expect(await tf.confirmSetup(who, notThisCode(began.secret), null)).toEqual({ ok: false, reason: "bad_code" });
    expect(await tf.twoFactorState(who.userId, workspaceId)).toBe("pending");
    const done = await tf.confirmSetup(who, totp(began.secret, now()), null);
    expect(done.ok).toBe(true);
    if (!done.ok) return;
    expect(done.recoveryCodes).toHaveLength(10);
    expect(new Set(done.recoveryCodes).size).toBe(10);
    expect(await tf.twoFactorState(who.userId, workspaceId)).toBe("on");
    expect(await tf.unusedRecoveryCodes(who.userId, workspaceId)).toBe(10);
    // confirming a second time is refused (nothing pending), and the secret cannot be fetched again
    expect(await tf.confirmSetup(who, totp(began.secret, now()), null)).toEqual({ ok: false, reason: "no_pending" });
    expect(await tf.pendingSetup(who)).toBeNull();
  });

  it("with 2FA on: password alone -> need_code; wrong code -> bad_code; right code -> ok; wrong password still -> the ordinary bad", async () => {
    const who = await newUser();
    const { secret } = await enable(who);
    expect((await auth.signIn(who.email, password, addr())).kind).toBe("need_code");
    expect((await auth.signIn(who.email, password, addr(), "123456")).kind).toBe("bad_code");
    expect((await auth.signIn(who.email, "not-the-password", addr(), totp(secret, now() + 30))).kind).toBe("bad");
    expect((await auth.signIn(who.email, password, addr(), totp(secret, now() + 30))).kind).toBe("ok");
  });

  it("a code works ONCE: the code that signed in, and the code used to confirm setup, are both dead afterwards", async () => {
    const who = await newUser();
    const began = await tf.beginSetup(who);
    if (!began.ok) throw new Error("begin refused");
    const confirmCode = totp(began.secret, now());
    await tf.confirmSetup(who, confirmCode, null);
    expect((await auth.signIn(who.email, password, addr(), confirmCode)).kind).toBe("bad_code"); // the confirm code, replayed
    const next = totp(began.secret, now() + 30);
    expect((await auth.signIn(who.email, password, addr(), next)).kind).toBe("ok");
    expect((await auth.signIn(who.email, password, addr(), next)).kind).toBe("bad_code"); // the same code, replayed
  });

  it("the time window: the next step's code is accepted, two steps ahead is not", async () => {
    const who = await newUser();
    const { secret } = await enable(who);
    expect(await tf.verifySecondFactor(who.userId, workspaceId, totp(secret, now() + 90))).toBe(false);
    expect(await tf.verifySecondFactor(who.userId, workspaceId, totp(secret, now() + 60))).toBe(false); // two steps ahead
    expect(await tf.verifySecondFactor(who.userId, workspaceId, totp(secret, now() + 30))).toBe(true);
  });

  it("two sign-ins with the same fresh code at the same instant: exactly one wins", async () => {
    const who = await newUser();
    const { secret } = await enable(who);
    const code = totp(secret, now() + 30);
    const results = await Promise.all(Array.from({ length: 10 }, () => tf.verifySecondFactor(who.userId, workspaceId, code)));
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("recovery codes: each works once (any case, with or without dashes), the used one is counted, a well-formed stranger's code and a 6-digit input are refused", async () => {
    const who = await newUser();
    const { recoveryCodes } = await enable(who);
    const [first, second] = recoveryCodes;
    expect((await auth.signIn(who.email, password, addr(), first.toLowerCase().replace(/-/g, " "))).kind).toBe("ok");
    expect((await auth.signIn(who.email, password, addr(), first)).kind).toBe("bad_code"); // used up
    expect(await tf.unusedRecoveryCodes(who.userId, workspaceId)).toBe(9);
    expect((await auth.signIn(who.email, password, addr(), second)).kind).toBe("ok");
    expect(await tf.unusedRecoveryCodes(who.userId, workspaceId)).toBe(8);
    expect((await auth.signIn(who.email, password, addr(), "ABCD-EFGH-JKLM-NPQR")).kind).toBe("bad_code");
    // another person's recovery code does not work for me
    const other = await newUser();
    const theirs = await enable(other);
    expect((await auth.signIn(who.email, password, addr(), theirs.recoveryCodes[0])).kind).toBe("bad_code");
    expect((await auth.signIn(other.email, password, addr(), theirs.recoveryCodes[0])).kind).toBe("ok");
  });

  it("recovery codes are stored as hashes only: the table holds neither the code nor its dash-less form", async () => {
    const who = await newUser();
    const { recoveryCodes } = await enable(who);
    const rows = (await pool.query("select * from recovery_codes where user_id = $1", [who.userId])).rows;
    expect(rows).toHaveLength(10);
    const dump = JSON.stringify(rows);
    for (const c of recoveryCodes) {
      expect(dump).not.toContain(c);
      expect(dump).not.toContain(normalizeRecoveryCode(c)!);
      expect(rows.some((r) => r.code_hash === hashRecoveryCode(normalizeRecoveryCode(c)!))).toBe(true);
    }
  });

  it("the secret is encrypted at rest and bound to its own row AND column; moved anywhere else it does not decrypt (and sign-in refuses, it does not let the person in)", async () => {
    const a = await newUser();
    const b = await newUser();
    const sa = await enable(a);
    await enable(b);
    const ra = await row(a.userId);
    const rb = await row(b.userId);
    expect(ra.totp_secret_enc).not.toContain(sa.secret);
    expect(Buffer.from(ra.totp_secret_enc, "base64").toString("latin1")).not.toContain(sa.secret);
    expect(crypto.decrypt(ra.totp_secret_enc, ra.totp_key_version, `user:${a.userId}:totp_secret`)).toBe(sa.secret);
    for (const ctx of [`user:${b.userId}:totp_secret`, `user:${a.userId}:totp_last`, `user:${a.userId}`, undefined]) {
      expect(() => crypto.decrypt(ra.totp_secret_enc, ra.totp_key_version, ctx), String(ctx)).toThrow(/Could not decrypt/);
    }
    // an attacker with database write access swaps the two secrets: neither person's codes work, nobody gets in
    const cap = captureOutput();
    try {
      await pool.query("update users set totp_secret_enc = case id when $1 then $4 when $2 then $3 end where id in ($1, $2)", [a.userId, b.userId, ra.totp_secret_enc, rb.totp_secret_enc]);
      expect(await tf.verifySecondFactor(a.userId, workspaceId, totp(sa.secret, now() + 30))).toBe(false);
      expect((await auth.signIn(a.email, password, addr(), totp(sa.secret, now() + 30))).kind).toBe("bad_code");
    } finally {
      cap.restore();
      await pool.query("update users set totp_secret_enc = case id when $1 then $3 when $2 then $4 end where id in ($1, $2)", [a.userId, b.userId, ra.totp_secret_enc, rb.totp_secret_enc]);
    }
    assertNoSecrets(cap.text(), { secret: sa.secret }, "the log of the failed sign-in");
    expect(cap.text()).toContain("cannot be decrypted"); // it said so, in a fixed sentence
    expect(await tf.verifySecondFactor(a.userId, workspaceId, totp(sa.secret, now() + 30))).toBe(true); // restored
  });

  it("failed codes are counted like failed passwords: after 5 wrong codes from one address the next attempt is locked, even with the right code", async () => {
    const who = await newUser();
    const { secret } = await enable(who);
    const a = addr();
    for (let i = 0; i < 5; i++) expect((await auth.signIn(who.email, password, a, notThisCode(secret))).kind).toBe("bad_code");
    expect((await auth.signIn(who.email, password, a, totp(secret, now() + 30))).kind).toBe("locked");
  });

  it("a missing code (need_code) also counts as an attempt, so a stolen password cannot probe for free", async () => {
    const who = await newUser();
    await enable(who);
    const a = addr();
    for (let i = 0; i < 5; i++) expect((await auth.signIn(who.email, password, a)).kind).toBe("need_code");
    expect((await auth.signIn(who.email, password, a)).kind).toBe("locked");
  });

  it("an account that does not exist behaves exactly as before: 'bad', never 'need_code' (no way to ask 'does this email use 2FA')", async () => {
    expect((await auth.signIn(`ghost-${randomUUID()}@example.test`, password, addr(), "123456")).kind).toBe("bad");
  });

  it("switching 2FA off needs the password AND a code: wrong password, wrong code, then both right (a recovery code counts); afterwards the password alone signs in", async () => {
    const who = await newUser();
    const { secret, recoveryCodes } = await enable(who);
    const a = addr();
    expect(await auth.confirmPassword(who.email, "nope", a, totp(secret, now() + 30))).toEqual({ ok: false, why: "wrong_password" });
    expect(await auth.confirmPassword(who.email, password, a, "123456")).toEqual({ ok: false, why: "bad_code" });
    expect(await auth.confirmPassword(who.email, password, a, recoveryCodes[0])).toEqual({ ok: true });
    await tf.turnOff(who, null);
    const r = await row(who.userId);
    expect([r.totp_secret_enc, r.totp_enabled_at, r.totp_last_step]).toEqual([null, null, null]);
    expect(await tf.unusedRecoveryCodes(who.userId, workspaceId)).toBe(0);
    expect((await auth.signIn(who.email, password, addr())).kind).toBe("ok");
  });

  it("guessing codes through the switch-off form is limited too (5 wrong codes with the right password, then locked)", async () => {
    const who = await newUser();
    await enable(who);
    const a = addr();
    for (let i = 0; i < 5; i++) expect(await auth.confirmPassword(who.email, password, a, "123456")).toEqual({ ok: false, why: "bad_code" });
    expect(await auth.confirmPassword(who.email, password, a, "123456")).toEqual({ ok: false, why: "locked" });
  });

  it("setup cannot be restarted while 2FA is on (a second tab cannot swap the secret under a working account)", async () => {
    const who = await newUser();
    const { secret } = await enable(who);
    expect(await tf.beginSetup(who)).toEqual({ ok: false, reason: "already_on" });
    expect(await tf.verifySecondFactor(who.userId, workspaceId, totp(secret, now() + 30))).toBe(true); // the old secret still works
  });

  it("another workspace's id does not reach this user's 2FA state (tenancy)", async () => {
    const who = await newUser();
    await enable(who);
    const otherWs = (await pool.query("insert into workspaces (name) values ('s136 2fa other') returning id")).rows[0].id as string;
    try {
      expect(await tf.twoFactorState(who.userId, otherWs)).toBe("off");
      expect(await tf.verifySecondFactor(who.userId, otherWs, "123456")).toBe(false);
    } finally {
      await pool.query("delete from workspaces where id = $1", [otherWs]);
    }
  });

  // S-137 F3: turning 2FA on (or off) ends every OTHER session, in the same transaction.
  describe("S-137 F3: switching 2FA on or off signs out every other session", () => {
    const sha = (s: string) => createHash("sha256").update(s).digest("hex");
    async function sessionsOf(who: { userId: string }, tokens: string[]) {
      const out: string[] = [];
      for (const t of tokens) if ((await pool.query("select 1 from sessions where token_hash = $1 and user_id = $2", [sha(t), who.userId])).rowCount === 1) out.push(t);
      return out;
    }
    async function giveSessions(who: { userId: string; workspaceId: string }, count: number) {
      const tokens = Array.from({ length: count }, () => randomBytes(32).toString("base64url"));
      for (const t of tokens) await pool.query("insert into sessions (workspace_id, user_id, token_hash, expires_at) values ($1, $2, $3, now() + interval '30 days')", [who.workspaceId, who.userId, sha(t)]);
      return tokens;
    }

    it("confirming setup ends all other sessions of this person, keeps the one that did it, and leaves another person's sessions alone", async () => {
      const who = await newUser();
      const other = await newUser();
      const [mine, stolen1, stolen2] = await giveSessions(who, 3);
      const [theirs] = await giveSessions(other, 1);
      const began = await tf.beginSetup(who);
      if (!began.ok) throw new Error("begin refused");
      expect((await tf.confirmSetup(who, totp(began.secret, now()), sha(mine))).ok).toBe(true);
      expect(await sessionsOf(who, [mine, stolen1, stolen2])).toEqual([mine]);
      expect(await sessionsOf(other, [theirs])).toEqual([theirs]);
    });

    it("a wrong code changes nothing: nobody is signed out when 2FA did not go on", async () => {
      const who = await newUser();
      const tokens = await giveSessions(who, 3);
      const began = await tf.beginSetup(who);
      if (!began.ok) throw new Error("begin refused");
      expect((await tf.confirmSetup(who, notThisCode(began.secret), sha(tokens[0]))).ok).toBe(false);
      expect(await sessionsOf(who, tokens)).toEqual(tokens);
    });

    it("switching 2FA off ends all other sessions too, and keeps the one that did it", async () => {
      const who = await newUser();
      await enable(who);
      const [mine, stolen] = await giveSessions(who, 2);
      await tf.turnOff(who, sha(mine));
      expect(await sessionsOf(who, [mine, stolen])).toEqual([mine]);
    });

    it("with no session to keep (null) every session of the person ends", async () => {
      const who = await newUser();
      await enable(who);
      const tokens = await giveSessions(who, 2);
      await tf.turnOff(who, null);
      expect(await sessionsOf(who, tokens)).toEqual([]);
    });

    it("abandoning a setup that was never confirmed signs nobody out (nothing was switched on) and does not touch a working 2FA", async () => {
      const who = await newUser();
      const tokens = await giveSessions(who, 2);
      expect((await tf.beginSetup(who)).ok).toBe(true);
      await tf.cancelSetup(who);
      expect(await tf.twoFactorState(who.userId, workspaceId)).toBe("off");
      expect(await sessionsOf(who, tokens)).toEqual(tokens);
      await enable(who);
      await tf.cancelSetup(who); // 2FA is ON: this must not switch it off
      expect(await tf.twoFactorState(who.userId, workspaceId)).toBe("on");
    });
  });

  it("NEVER LOGGED, never in plain text: a whole set-up and sign-in with the output captured, then the whole database searched", async () => {
    const who = await newUser();
    const cap = captureOutput();
    let secret = "";
    let codes: string[] = [];
    try {
      const began = await tf.beginSetup(who);
      if (!began.ok) throw new Error("begin refused");
      secret = began.secret;
      const done = await tf.confirmSetup(who, totp(secret, now()), null);
      if (!done.ok) throw new Error("confirm refused");
      codes = done.recoveryCodes;
      await auth.signIn(who.email, password, addr());
      await auth.signIn(who.email, password, addr(), "999999");
      await auth.signIn(who.email, password, addr(), totp(secret, now() + 30));
      await auth.signIn(who.email, password, addr(), codes[0]);
      await tf.turnOff(who, null);
    } finally {
      cap.restore();
    }
    const secrets: Record<string, string> = {
      "the authenticator secret": secret,
      "the same secret in groups of four": secret.match(/.{4}/g)!.join(" "),
      "the key bytes as hex": base32Decode(secret)!.toString("hex"),
      "the password": password,
      ENCRYPTION_KEY: process.env.ENCRYPTION_KEY!,
    };
    codes.forEach((c, i) => (secrets[`recovery code ${i}`] = c));
    assertNoSecrets(cap.text(), secrets, "the captured output");

    // while it is ON, search every table
    const again = await newUser();
    const live = await enable(again);
    const tables = (await pool.query("select table_schema, table_name from information_schema.tables where table_type = 'BASE TABLE' and table_schema in ('public', 'pgboss')")).rows as Array<{ table_schema: string; table_name: string }>;
    let dump = "";
    for (const t of tables) dump += (await pool.query(`select row_to_json(t)::text as j from "${t.table_schema}"."${t.table_name}" t`)).rows.map((r) => r.j).join("\n");
    assertNoSecrets(dump, { "the live authenticator secret": live.secret, "its hex": base32Decode(live.secret)!.toString("hex"), ...Object.fromEntries(live.recoveryCodes.map((c, i) => [`live recovery code ${i}`, c])) }, "the whole database");
  });
});
