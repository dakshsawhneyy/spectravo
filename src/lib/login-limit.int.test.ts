import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import type { Pool } from "pg";

// S-136 step 1, against a REAL Postgres (TEST_DATABASE_URL, already migrated; skipped without it, CI sets it).
// What is checked is the rule, not the code: "the 6th wrong try from one address is refused, even with the right password",
// "an unknown email behaves exactly like a known one", "a restart does not reset the count", "50 parallel guesses get 5 tries".
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("S-136 login rate limiting (real Postgres)", () => {
  let pool: Pool;
  let auth: typeof import("@/lib/auth");
  let limit: typeof import("@/lib/login-limit");
  const PASSWORD = `pw-${randomBytes(9).toString("hex")}`; // made up for this run, only ever in this database
  const owner = `owner-${randomUUID()}@example.test`;
  let workspaceId: string;

  // A fresh documentation address (RFC 5737) per use, so tests never share an ip or pair bucket.
  let n = 0;
  const addr = () => `203.0.113.${(++n % 250) + 1}-${randomBytes(3).toString("hex")}`;
  const ghost = () => `ghost-${randomUUID()}@example.test`;
  const bad = (email: string, a: string) => auth.signIn(email, "wrong-password-xyz", a);
  const good = (email: string, a: string) => auth.signIn(email, PASSWORD, a);
  const ago = (minutes: number) => pool.query(`update login_attempts set at = at - interval '${minutes} minutes'`);

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    pool = (await import("@/lib/db")).getPool();
    auth = await import("@/lib/auth");
    limit = await import("@/lib/login-limit");
    workspaceId = (await pool.query("insert into workspaces (name) values ('s136 login') returning id")).rows[0].id;
    const hash = await auth.hashPassword(PASSWORD);
    await pool.query("insert into users (workspace_id, email, password_hash) values ($1, $2, $3)", [workspaceId, owner, hash]);
    await pool.query("delete from login_attempts");
  }, 60_000);

  // Every test starts with an empty memory: they all use the one owner account, whose account bucket would otherwise fill up across tests.
  beforeEach(async () => {
    await pool.query("delete from login_attempts");
  });

  afterAll(async () => {
    await pool.query("delete from login_attempts");
    await pool.query("delete from workspaces where id = $1", [workspaceId]); // cascades to the user
  });

  const kinds = async (email: string, a: string, count: number) => {
    const out: string[] = [];
    for (let i = 0; i < count; i++) out.push((await bad(email, a)).kind);
    return out;
  };

  it("the table refuses a bucket name that is not one of the three", async () => {
    await expect(pool.query("insert into login_attempts (bucket, key_hash) values ('everything', 'x')")).rejects.toThrow(/login_attempts_bucket_known/);
  });

  it("pair cap: 5 wrong tries are answered 'bad', the 6th is 'locked', and then even the RIGHT password is refused (a lock is not a password oracle)", async () => {
    const a = addr();
    expect(await kinds(owner, a, LIMITS().pair)).toEqual(Array(LIMITS().pair).fill("bad"));
    const sixth = await bad(owner, a);
    expect(sixth.kind).toBe("locked");
    const right = await good(owner, a);
    expect(right.kind).toBe("locked");
    if (right.kind === "locked") {
      expect(right.retryAfterSeconds).toBeGreaterThan(0);
      expect(right.retryAfterSeconds).toBeLessThanOrEqual(15 * 60);
    }
  });

  it("no user enumeration: an email with NO account runs the same sequence (same answers at the same attempts, same wait)", async () => {
    const a1 = addr();
    const a2 = addr();
    const known: string[] = [];
    const unknown: string[] = [];
    let waitKnown = 0;
    let waitUnknown = 0;
    const ghostEmail = ghost();
    for (let i = 0; i < LIMITS().pair + 2; i++) {
      const k = await bad(owner, a1);
      const u = await bad(ghostEmail, a2);
      known.push(k.kind);
      unknown.push(u.kind);
      if (k.kind === "locked") waitKnown = k.retryAfterSeconds;
      if (u.kind === "locked") waitUnknown = u.retryAfterSeconds;
    }
    expect(unknown).toEqual(known);
    expect(known.filter((x) => x === "locked")).toHaveLength(2);
    expect(Math.abs(waitKnown - waitUnknown)).toBeLessThanOrEqual(3);
  });

  it("no user enumeration by timing: a wrong password for a real account and for a made-up one take about the same time (both run scrypt)", async () => {
    const time = async (email: string) => {
      const t: number[] = [];
      for (let i = 0; i < 5; i++) {
        const a = addr(); // a fresh address each time: never locked
        const s = performance.now();
        await bad(email, a);
        t.push(performance.now() - s);
      }
      return t.sort((x, y) => x - y)[2]; // median
    };
    await time(owner); // warm up
    const real = await time(owner);
    const fake = await time(ghost());
    expect(fake).toBeGreaterThan(real * 0.5);
    expect(real).toBeGreaterThan(fake * 0.5);
  });

  it("account cap: the same email typed from many different addresses is stopped at 20, although no single address is near its own cap", async () => {
    const target = ghost();
    for (let i = 0; i < LIMITS().account; i++) expect((await bad(target, addr())).kind).toBe("bad");
    const next = await bad(target, addr());
    expect(next.kind).toBe("locked");
    // ... and a different email from a fresh address is not affected
    expect((await bad(ghost(), addr())).kind).toBe("bad");
  }, 60_000);

  it("ip cap: one address trying many different emails is stopped at 30, and another address is not affected", async () => {
    const a = addr();
    for (let i = 0; i < LIMITS().ip; i++) expect((await bad(ghost(), a)).kind).toBe("bad");
    expect((await bad(ghost(), a)).kind).toBe("locked");
    expect((await good(owner, a)).kind).toBe("locked"); // the owner typing from that very address is caught too: the documented price
    expect((await good(owner, addr())).kind).toBe("ok"); // from anywhere else the owner gets in
  }, 60_000);

  it("the owner is not locked out by a stranger's guesses from another address (pair buckets are separate)", async () => {
    const attacker = addr();
    await kinds(owner, attacker, LIMITS().pair + 3);
    expect((await bad(owner, attacker)).kind).toBe("locked");
    const ownersOwn = addr();
    expect((await good(owner, ownersOwn)).kind).toBe("ok");
  });

  it("the window ends: after 15 minutes the lock is gone and the right password works again", async () => {
    const a = addr();
    await kinds(owner, a, LIMITS().pair + 1);
    expect((await good(owner, a)).kind).toBe("locked");
    await ago(14);
    expect((await good(owner, a)).kind).toBe("locked"); // 14 minutes is not enough
    await ago(2);
    expect((await good(owner, a)).kind).toBe("ok");
  });

  it("the wait shrinks as time passes (it is the age of the oldest counted try, not a fresh 15 minutes each time)", async () => {
    const a = addr();
    await kinds(owner, a, LIMITS().pair);
    const first = await bad(owner, a);
    await ago(10);
    const later = await bad(owner, a);
    expect(first.kind).toBe("locked");
    expect(later.kind).toBe("locked");
    if (first.kind === "locked" && later.kind === "locked") expect(first.retryAfterSeconds - later.retryAfterSeconds).toBeGreaterThan(9 * 60);
  });

  it("a refused try is not counted: hammering a locked login neither adds rows nor lengthens the lock", async () => {
    const a = addr();
    const email = ghost();
    await kinds(email, a, LIMITS().pair);
    const count = async () => Number((await pool.query("select count(*) from login_attempts")).rows[0].count);
    const before = await count();
    const first = await bad(email, a);
    for (let i = 0; i < 25; i++) await bad(email, a);
    const last = await bad(email, a);
    expect(await count()).toBe(before);
    if (first.kind === "locked" && last.kind === "locked") expect(last.retryAfterSeconds).toBeLessThanOrEqual(first.retryAfterSeconds);
    else throw new Error("expected locked");
  });

  it("a right password ends a typo streak: pair and account counts are cleared, so the allowance starts again", async () => {
    const a = addr();
    await kinds(owner, a, LIMITS().pair - 1);
    expect((await good(owner, a)).kind).toBe("ok");
    expect(await kinds(owner, a, LIMITS().pair)).toEqual(Array(LIMITS().pair).fill("bad")); // a full new allowance
    const left = await pool.query("select count(*) from login_attempts where bucket in ('pair','account')");
    expect(Number(left.rows[0].count)).toBeGreaterThanOrEqual(LIMITS().pair);
  });

  it("the state is in the database: a restarted web process (fresh modules, same database) still refuses", async () => {
    const a = addr();
    const email = ghost();
    await kinds(email, a, LIMITS().pair);
    vi.resetModules();
    const fresh = await import("@/lib/login-limit");
    const r = await fresh.reserveLoginAttempt(email, a);
    expect(r.ok).toBe(false);
  });

  it("50 parallel guesses at one account from one address get exactly 5 tries, not 50 (the check and the count are one step)", async () => {
    const a = addr();
    const email = ghost();
    const results = await Promise.all(Array.from({ length: 50 }, () => bad(email, a)));
    expect(results.filter((r) => r.kind === "bad")).toHaveLength(LIMITS().pair);
    expect(results.filter((r) => r.kind === "locked")).toHaveLength(50 - LIMITS().pair);
  }, 60_000);

  it("what is stored is hashes: no typed email and no address appears in the table", async () => {
    const a = `203.0.113.250-${randomBytes(3).toString("hex")}`;
    const email = `stored-${randomUUID()}@example.test`;
    await bad(email, a);
    const rows = JSON.stringify((await pool.query("select * from login_attempts")).rows);
    expect(rows).not.toContain(email);
    expect(rows).not.toContain(a);
    expect(rows).not.toContain("example.test");
  });

  it("old rows are cleaned out (nothing older than an hour is kept)", async () => {
    await pool.query("insert into login_attempts (bucket, key_hash, at) values ('ip', 'stale-row-x', now() - interval '3 hours')");
    await bad(ghost(), addr());
    const r = await pool.query("select count(*) from login_attempts where key_hash = 'stale-row-x'");
    expect(Number(r.rows[0].count)).toBe(0);
  });

  function LIMITS() {
    return limit.LOGIN_LIMITS;
  }
});
