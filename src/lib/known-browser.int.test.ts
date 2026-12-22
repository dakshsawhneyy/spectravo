import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { totp } from "@/lib/totp";

// S-139 (the fix for S-137 F1), against a REAL Postgres (TEST_DATABASE_URL; skipped without it).
// The attack (Skeptic's A1): with no proxy in front, every request has the address "unknown", so 5 wrong guesses AT THE OWNER'S EMAIL (or 30 at any
// emails) fill the shared buckets and the owner's RIGHT password is refused. The fix: a browser that signed in before holds a known-browser cookie;
// an attempt that carries a valid one is counted in its own small bucket and is not refused by the shared ones.
// Every test names the rule, not the code. The cookie value is passed to signIn() the way loginAction passes it.
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("S-139 known-browser exemption from the shared login buckets (real Postgres)", () => {
  let pool: Pool;
  let auth: typeof import("@/lib/auth");
  let limit: typeof import("@/lib/login-limit");
  let known: typeof import("@/lib/known-browser");
  let workspaceId: string;
  let userId: string;
  const PASSWORD = `pw-${randomBytes(9).toString("hex")}`;
  const owner = `owner-${randomUUID()}@example.test`;
  const sha = (s: string) => createHash("sha256").update(s).digest("hex");
  const NO_PROXY = "unknown"; // what clientAddress() returns for every request when TRUSTED_PROXY_HOPS is not set
  const ghost = () => `ghost-${randomUUID()}@example.test`;
  const bad = (email: string, address: string, cookie?: string) => auth.signIn(email, "wrong-password-xyz", address, "", cookie);
  const good = (email: string, address: string, cookie?: string, code = "") => auth.signIn(email, PASSWORD, address, code, cookie);

  /** A browser that signed in before: a known_browsers row for `forUser`, and the raw cookie value it holds. */
  async function knownBrowser(forUser = userId, expires = "now() + interval '90 days'"): Promise<string> {
    const token = randomBytes(32).toString("base64url");
    await pool.query(`insert into known_browsers (workspace_id, user_id, token_hash, expires_at) values ($1, $2, $3, ${expires})`, [workspaceId, forUser, sha(token)]);
    return token;
  }
  /** Rows straight into the shared buckets, as if strangers had already sent that many wrong guesses. Fast: no password hashing. */
  async function fill(bucket: "pair" | "account" | "ip", key: string, n: number) {
    for (let i = 0; i < n; i++) await pool.query("insert into login_attempts (bucket, key_hash) values ($1, $2)", [bucket, key]);
  }
  const counts = async () => {
    const r = await pool.query("select bucket, count(*)::int as n from login_attempts group by bucket");
    return Object.fromEntries(r.rows.map((x) => [x.bucket as string, x.n as number]));
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.ENCRYPTION_KEY ||= randomBytes(32).toString("base64");
    process.env.ENCRYPTION_KEY_VERSION ||= "1";
    pool = (await import("@/lib/db")).getPool();
    auth = await import("@/lib/auth");
    limit = await import("@/lib/login-limit");
    known = await import("@/lib/known-browser");
    workspaceId = (await pool.query("insert into workspaces (name) values ('s139 known') returning id")).rows[0].id;
    userId = (await pool.query("insert into users (workspace_id, email, password_hash) values ($1, $2, $3) returning id", [workspaceId, owner, await auth.hashPassword(PASSWORD)])).rows[0].id;
  }, 60_000);

  beforeEach(async () => {
    await pool.query("delete from login_attempts");
    await pool.query("delete from known_browsers where workspace_id = $1", [workspaceId]);
  });

  afterAll(async () => {
    await pool.query("delete from login_attempts");
    await pool.query("delete from workspaces where id = $1", [workspaceId]); // cascades
  });

  describe("A1 repro: a stranger tries to keep the owner out, and the owner's known browser still gets in", () => {
    it("BEFORE the fix (and still for a browser WITHOUT the cookie): 5 wrong guesses at the owner's email lock the right password out", async () => {
      for (let i = 0; i < limit.LOGIN_LIMITS.pair; i++) expect((await bad(owner, NO_PROXY)).kind).toBe("bad");
      expect((await good(owner, NO_PROXY)).kind).toBe("locked"); // a new browser: refused, that is the documented limit
    });

    it("AFTER the fix: the same 5 guesses do not keep the owner's KNOWN browser out", async () => {
      const cookie = await knownBrowser();
      for (let i = 0; i < limit.LOGIN_LIMITS.pair; i++) expect((await bad(owner, NO_PROXY)).kind).toBe("bad"); // the stranger, no cookie
      expect((await bad(owner, NO_PROXY)).kind).toBe("locked"); // the stranger is locked...
      expect((await good(owner, NO_PROXY, cookie)).kind).toBe("ok"); // ...and the owner's own browser is not
    });

    it("a stranger who keeps hammering (50 more guesses over the next minutes) still cannot keep the known browser out", async () => {
      const cookie = await knownBrowser();
      await fill("pair", limit.bucketKeys(owner, NO_PROXY).pair, 50);
      await fill("account", limit.bucketKeys(owner, NO_PROXY).account, 50);
      await fill("ip", limit.bucketKeys(owner, NO_PROXY).ip, 50);
      expect((await good(owner, NO_PROXY)).kind).toBe("locked");
      expect((await good(owner, NO_PROXY, cookie)).kind).toBe("ok");
    });

    it("credential stuffing: 30 wrong guesses at ANY emails fill the global ip bucket; the known browser still signs in, a new browser does not", async () => {
      const cookie = await knownBrowser();
      await fill("ip", limit.bucketKeys(ghost(), NO_PROXY).ip, limit.LOGIN_LIMITS.ip);
      expect((await bad(ghost(), NO_PROXY)).kind).toBe("locked");
      expect((await good(owner, NO_PROXY)).kind).toBe("locked");
      expect((await good(owner, NO_PROXY, cookie)).kind).toBe("ok");
    });

    it("with a proxy: 20 guesses spread over many addresses fill the account bucket; the known browser still signs in", async () => {
      const cookie = await knownBrowser();
      await fill("account", limit.bucketKeys(owner, "198.51.100.1").account, limit.LOGIN_LIMITS.account);
      expect((await good(owner, "198.51.100.77")).kind).toBe("locked");
      expect((await good(owner, "198.51.100.77", cookie)).kind).toBe("ok");
    });
  });

  describe("the known browser has a limit of its own, and the shared buckets are not touched", () => {
    it("10 wrong tries from the known browser are answered 'bad', the 11th is 'locked' even with the RIGHT password", async () => {
      const cookie = await knownBrowser();
      for (let i = 0; i < limit.LOGIN_LIMITS.known; i++) expect((await bad(owner, NO_PROXY, cookie)).kind, `try ${i + 1}`).toBe("bad");
      const right = await good(owner, NO_PROXY, cookie);
      expect(right.kind).toBe("locked");
      if (right.kind === "locked") {
        expect(right.retryAfterSeconds).toBeGreaterThan(0);
        expect(right.retryAfterSeconds).toBeLessThanOrEqual(15 * 60);
      }
    }, 90_000);

    it("those attempts are counted ONLY in the browser's own bucket: no pair, account or ip row is added, and the shared buckets stay empty for everyone else", async () => {
      const cookie = await knownBrowser();
      for (let i = 0; i < 3; i++) await bad(owner, NO_PROXY, cookie);
      expect(await counts()).toEqual({ known: 3 });
      // so a stranger still has his full allowance, and nothing the owner typed counts against him
      for (let i = 0; i < limit.LOGIN_LIMITS.pair; i++) expect((await bad(owner, NO_PROXY)).kind).toBe("bad");
    });

    it("a refused attempt of the known browser is not counted (hammering does not lengthen its wait)", async () => {
      const cookie = await knownBrowser();
      for (let i = 0; i < limit.LOGIN_LIMITS.known; i++) await bad(owner, NO_PROXY, cookie);
      const before = (await counts()).known;
      for (let i = 0; i < 5; i++) expect((await bad(owner, NO_PROXY, cookie)).kind).toBe("locked");
      expect((await counts()).known).toBe(before);
    }, 90_000);

    it("two known browsers (two devices) have separate buckets: one filling its own does not lock the other", async () => {
      const laptop = await knownBrowser();
      const phone = await knownBrowser();
      for (let i = 0; i < limit.LOGIN_LIMITS.known; i++) await bad(owner, NO_PROXY, laptop);
      expect((await good(owner, NO_PROXY, laptop)).kind).toBe("locked");
      expect((await good(owner, NO_PROXY, phone)).kind).toBe("ok");
    }, 90_000);

    it("the right password clears the known browser's own earlier failures (a typo streak ends)", async () => {
      const cookie = await knownBrowser();
      for (let i = 0; i < 4; i++) await bad(owner, NO_PROXY, cookie);
      expect((await good(owner, NO_PROXY, cookie)).kind).toBe("ok");
      expect(await counts()).toEqual({});
    });

    it("the right password of the known browser also forgets the strangers' failures at this email (the account is not 'locked' for the next new browser)", async () => {
      const cookie = await knownBrowser();
      for (let i = 0; i < limit.LOGIN_LIMITS.pair; i++) await bad(owner, NO_PROXY); // strangers
      expect((await good(owner, NO_PROXY)).kind).toBe("locked");
      expect((await good(owner, NO_PROXY, cookie)).kind).toBe("ok");
      expect((await good(owner, NO_PROXY)).kind).toBe("ok"); // the new browser can sign in now
    });

    it("30 parallel guesses with one known cookie get exactly the allowance of 10", async () => {
      const cookie = await knownBrowser();
      const out = await Promise.all(Array.from({ length: 30 }, () => bad(owner, NO_PROXY, cookie)));
      expect(out.filter((r) => r.kind === "bad")).toHaveLength(limit.LOGIN_LIMITS.known);
      expect(out.filter((r) => r.kind === "locked")).toHaveLength(30 - limit.LOGIN_LIMITS.known);
      expect((await counts()).known).toBe(limit.LOGIN_LIMITS.known);
    }, 120_000);
  });

  describe("what a known-browser cookie is NOT", () => {
    it("not a login: the password is still checked (wrong password with the cookie is 'bad', no session is made)", async () => {
      const cookie = await knownBrowser();
      expect((await bad(owner, NO_PROXY, cookie)).kind).toBe("bad");
    });

    it("not a way around 2FA: with 2FA on, the cookie plus the password still needs the code (need_code, then bad_code, then ok with the right code)", async () => {
      process.env.ENCRYPTION_KEY ||= randomBytes(32).toString("base64");
      const tf = await import("@/lib/two-factor");
      const who = { userId, workspaceId, email: owner };
      const began = await tf.beginSetup(who);
      if (!began.ok) throw new Error("begin refused");
      const done = await tf.confirmSetup(who, totp(began.secret, Date.now() / 1000), null);
      if (!done.ok) throw new Error("confirm refused");
      try {
        const cookie = await knownBrowser();
        expect((await good(owner, NO_PROXY, cookie)).kind).toBe("need_code");
        expect((await good(owner, NO_PROXY, cookie, "123456")).kind).toBe("bad_code");
        expect((await good(owner, NO_PROXY, cookie, done.recoveryCodes[0])).kind).toBe("ok");
      } finally {
        await tf.turnOff(who, null);
      }
    });

    it("not for another email: the owner's cookie typed with some OTHER email is counted in the shared buckets (and refused when they are full)", async () => {
      const cookie = await knownBrowser();
      const other = ghost();
      await fill("ip", limit.bucketKeys(other, NO_PROXY).ip, limit.LOGIN_LIMITS.ip);
      expect((await bad(other, NO_PROXY, cookie)).kind).toBe("locked");
      expect(await known.findKnownBrowser(cookie, other)).toBeNull();
      expect(await known.findKnownBrowser(cookie, owner)).not.toBeNull();
    });

    it("not for a made-up cookie, an empty one, a very long one, or an expired one: they get the shared buckets, like a new browser", async () => {
      const expired = await knownBrowser(userId, "now() - interval '1 minute'");
      await fill("pair", limit.bucketKeys(owner, NO_PROXY).pair, limit.LOGIN_LIMITS.pair);
      for (const c of [randomBytes(32).toString("base64url"), "", "x".repeat(5000), expired, undefined]) {
        expect((await good(owner, NO_PROXY, c)).kind, String(c).slice(0, 12)).toBe("locked");
      }
    });

    it("the cookie is only ever matched by its hash: the database holds no cookie value", async () => {
      const cookie = await knownBrowser();
      const dump = JSON.stringify((await pool.query("select * from known_browsers where workspace_id = $1", [workspaceId])).rows);
      expect(dump).not.toContain(cookie);
      expect(dump).toContain(sha(cookie));
    });
  });

  describe("revocation: the exemption ends when the person says so", () => {
    it("forgetKnownBrowsers (used by 'sign out everywhere') ends the exemption of every browser of that person at once", async () => {
      const a = await knownBrowser();
      const b = await knownBrowser();
      await fill("pair", limit.bucketKeys(owner, NO_PROXY).pair, limit.LOGIN_LIMITS.pair);
      expect((await good(owner, NO_PROXY, a)).kind).toBe("ok");
      await fill("pair", limit.bucketKeys(owner, NO_PROXY).pair, limit.LOGIN_LIMITS.pair);
      await known.forgetKnownBrowsers({ userId, workspaceId });
      expect((await good(owner, NO_PROXY, a)).kind).toBe("locked");
      expect((await good(owner, NO_PROXY, b)).kind).toBe("locked");
    });

    it("a changed password hash ends the exemption (the database trigger), an unchanged one does not", async () => {
      const cookie = await knownBrowser();
      await fill("pair", limit.bucketKeys(owner, NO_PROXY).pair, limit.LOGIN_LIMITS.pair);
      await pool.query("update users set password_hash = password_hash where id = $1", [userId]);
      expect((await good(owner, NO_PROXY, cookie)).kind).toBe("ok");
      // restore: the right password above also cleared the pair bucket; fill it again for the second half
      await fill("pair", limit.bucketKeys(owner, NO_PROXY).pair, limit.LOGIN_LIMITS.pair);
      const old = (await pool.query("select password_hash from users where id = $1", [userId])).rows[0].password_hash as string;
      try {
        await pool.query("update users set password_hash = $2 where id = $1", [userId, await auth.hashPassword("a-new-password-1")]);
        expect((await good(owner, NO_PROXY, cookie)).kind).toBe("locked");
      } finally {
        await pool.query("update users set password_hash = $2 where id = $1", [userId, old]);
      }
    });

    it("the rows die with the user (ON DELETE CASCADE), no orphan cookie hashes", async () => {
      const ws = (await pool.query("insert into workspaces (name) values ('s139 known cascade') returning id")).rows[0].id as string;
      const u = (await pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [ws, `casc-${randomUUID()}@example.test`])).rows[0].id as string;
      await pool.query("insert into known_browsers (workspace_id, user_id, token_hash, expires_at) values ($1, $2, $3, now() + interval '1 day')", [ws, u, sha(randomUUID())]);
      await pool.query("delete from workspaces where id = $1", [ws]);
      expect((await pool.query("select 1 from known_browsers where workspace_id = $1", [ws])).rowCount).toBe(0);
    });
  });

  it("the table still refuses a bucket name that is not one of the four", async () => {
    await expect(pool.query("insert into login_attempts (bucket, key_hash) values ('everything', 'x')")).rejects.toThrow(/login_attempts_bucket_known/);
    await expect(pool.query("insert into login_attempts (bucket, key_hash) values ('known', 'x')")).resolves.toBeDefined();
  });
});
