import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Pool } from "pg";

// S-184 item 4: docs/recovery.md is a runbook for a person locked out of their own install. A runbook nobody runs rots, so this test
// RUNS it: the Node snippet that makes the hash and the SQL of both parts are cut out of the document itself and executed against a real
// Postgres (TEST_DATABASE_URL; skipped without it). If the document and the code (hashPassword, the table and column names) drift, this fails.
const url = process.env.TEST_DATABASE_URL;
const doc = readFileSync(path.resolve(__dirname, "../../docs/recovery.md"), "utf8");

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => ({ get: () => null }) }));

const snippet = /node -e '([^']+)'/.exec(doc)?.[1] ?? "";
const sqlBlocks = [...doc.matchAll(/<<'SQL'\n([\s\S]*?)\nSQL\n/g)].map((m) => m[1]);

/** Runs a block of the document's psql script the way psql would: `:'h'` and `:'e'` are quoted values, here bound as parameters. Returns the rows touched by each statement. */
async function runBlock(client: import("pg").PoolClient, block: string, vars: Record<string, string>): Promise<number[]> {
  const counts: number[] = [];
  for (const raw of block.split(/;\s*(?:\n|$)/)) {
    const stmt = raw.trim();
    if (!stmt || /^(begin|commit)$/i.test(stmt)) continue;
    const order: string[] = [];
    const text = stmt.replace(/:'(\w+)'/g, (_m, name: string) => {
      if (!(name in vars)) throw new Error(`the document uses :'${name}' but passes no such variable`);
      if (!order.includes(name)) order.push(name);
      return `$${order.indexOf(name) + 1}`;
    });
    counts.push((await client.query(text, order.map((n) => vars[n]))).rowCount ?? 0);
  }
  return counts;
}

describe("S-184 docs/recovery.md: the pieces are really in the document", () => {
  it("has the hash snippet and exactly two SQL blocks (reset password, switch 2FA off), and the proposal is marked as not built", () => {
    expect(snippet).toContain("scrypt$16384$8$1$");
    expect(sqlBlocks).toHaveLength(2);
    expect(sqlBlocks[0]).toContain("update users set password_hash");
    expect(sqlBlocks[1]).toContain("totp_secret_enc = null");
    expect(doc).toMatch(/PROPOSAL, not built/);
    expect(doc).toContain("Nothing here is built");
  });

  it("the hash snippet refuses a short password and never prints one", () => {
    const short = spawnSync(process.execPath, ["-e", snippet], { input: "short", encoding: "utf8" });
    expect(short.status).toBe(1);
    expect(short.stdout).toBe("");
    expect(short.stderr).not.toContain("short\n");
  });
});

// S-185 F3: step B ran only in bash (`read -rs -p` fails in zsh and dash) and lost the outer spaces of the password (`read` without `IFS=`); step C
// accepted an empty hash (`UPDATE 1`, then nobody could sign in). The document now says which shell, uses POSIX only, keeps the spaces, and step C refuses.
const stepB = /```sh\n(printf 'New password[^\n]*\n[\s\S]*?)```/.exec(doc)?.[1] ?? "";

describe("S-185 F3: step B is POSIX shell, keeps typing hidden and keeps the password as typed", () => {
  it("the document names the shell it is written for, and the prompt line is the POSIX form (echo off, IFS= read -r, echo back on)", () => {
    expect(doc).toMatch(/Which shell:\*\*[^]*POSIX shell/);
    expect(doc).toMatch(/do \*\*not\*\* work in PowerShell or `cmd\.exe`/);
    expect(stepB).toContain("stty -echo; IFS= read -r NEWPW; stty echo; echo");
    expect(stepB).not.toMatch(/read -[a-z]*s|read -[a-z]*p|read -[a-z]*e/); // no bash-only read flags (-s, -p, -e)
    expect(stepB).toContain("unset NEWPW");
    expect(doc).toMatch(/spaces at the start or the end included/);
  });

  // run the document's own lines in every POSIX shell this machine has: the Docker part is swapped for the plain `node` the document itself offers
  const works = (sh: string) => spawnSync(sh, ["-c", '"$NODE_BIN" -e 0'], { env: { ...process.env, NODE_BIN: process.execPath }, encoding: "utf8" }).status === 0;
  const shells = ["sh", "bash", "dash", "zsh"].filter(works);
  it("at least one POSIX shell is available to run the document in", () => {
    expect(shells.length).toBeGreaterThan(0);
  });

  for (const sh of shells) {
    it(`${sh}: the lines run, the hash is the app's, outer spaces are KEPT, nothing is echoed back`, async () => {
      expect(stepB).toContain("docker compose exec -T web node");
      const script = `${stepB.replace("docker compose exec -T web node", '"$NODE_BIN"')}\nprintf 'HASHOUT=%s\\n' "$HASH"\nprintf 'NEWPW=[%s]\\n' "$NEWPW"\n`;
      const typed = "  spaced password 98765  ";
      const r = spawnSync(sh, ["-c", script], { input: `${typed}\n`, env: { ...process.env, NODE_BIN: process.execPath }, encoding: "utf8" });
      const hash = /^HASHOUT=(.*)$/m.exec(r.stdout)?.[1] ?? "";
      expect(hash, `${sh}: ${r.stderr.slice(0, 200)}`).toMatch(/^scrypt\$16384\$8\$1\$/);
      expect(r.stdout).toContain("scrypt$16384$8$1"); // the document's own check line
      expect(r.stdout).toContain("NEWPW=[]"); // unset NEWPW did run
      expect(r.stdout).not.toContain("spaced password"); // the password is never printed back
      const { verifyPassword } = await import("@/lib/auth");
      expect(await verifyPassword(typed, hash), "the password with its outer spaces").toBe(true);
      expect(await verifyPassword(typed.trim(), hash), "the trimmed password must NOT be what was stored").toBe(false);
    });
  }
});

describe.skipIf(!url)("S-184 docs/recovery.md: the runbook, executed (real Postgres)", () => {
  let pool: Pool;
  let auth: typeof import("@/lib/auth");
  let workspaceId: string;
  const OLD = "an old password 123";
  const NEW = "a brand new password 456";
  const mkUser = async (email: string) => {
    const hash = await auth.hashPassword(OLD);
    const id = (await pool.query("insert into users (workspace_id, email, password_hash) values ($1, $2, $3) returning id", [workspaceId, email, hash])).rows[0].id as string;
    for (let i = 0; i < 2; i++) await pool.query("insert into sessions (workspace_id, user_id, token_hash, expires_at) values ($1, $2, $3, now() + interval '5 days')", [workspaceId, id, randomUUID()]);
    return id;
  };
  const count = async (table: string, userId: string) => Number((await pool.query(`select count(*)::int as n from ${table} where user_id = $1`, [userId])).rows[0].n);

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    pool = (await import("@/lib/db")).getPool();
    auth = await import("@/lib/auth");
    workspaceId = (await pool.query("insert into workspaces (name) values ('s184 recovery') returning id")).rows[0].id;
  }, 60_000);

  afterAll(async () => {
    await pool.query("delete from workspaces where id = $1", [workspaceId]); // cascades
  });

  it("part 1: the snippet's hash is accepted by the app's own verifyPassword; the SQL sets it for that email only and ends that person's sessions; the old password stops working", async () => {
    const email = `owner-${randomUUID()}@example.test`;
    const other = `other-${randomUUID()}@example.test`;
    const me = await mkUser(email);
    const them = await mkUser(other);
    // a known browser is seeded AFTER the password is set (the trigger deletes them on a hash change)
    await pool.query("insert into known_browsers (workspace_id, user_id, token_hash, expires_at) values ($1, $2, $3, now() + interval '5 days')", [workspaceId, me, randomUUID()]);

    const made = spawnSync(process.execPath, ["-e", snippet], { input: NEW, encoding: "utf8" });
    expect(made.status).toBe(0);
    const hash = made.stdout.trim();
    expect(hash).toMatch(/^scrypt\$16384\$8\$1\$[A-Za-z0-9+/]+=*\$[A-Za-z0-9+/]+=*$/);
    expect(made.stdout.split("\n").filter(Boolean)).toHaveLength(1);
    expect(made.stdout).not.toContain(NEW);
    expect(await auth.verifyPassword(NEW, hash)).toBe(true);
    expect(await auth.verifyPassword(OLD, hash)).toBe(false);
    const again = spawnSync(process.execPath, ["-e", snippet], { input: NEW, encoding: "utf8" }).stdout.trim();
    expect(again).not.toBe(hash); // a new random salt every time

    const client = await pool.connect();
    try {
      const counts = await runBlock(client, sqlBlocks[0], { h: hash, e: email });
      expect(counts).toEqual([1, 2]); // "UPDATE 1", "DELETE 2": the two sessions of this person
    } finally {
      client.release();
    }
    expect(await auth.checkLogin(email, NEW)).not.toBeNull();
    expect(await auth.checkLogin(email, OLD)).toBeNull();
    expect(await count("sessions", me)).toBe(0);
    expect(await count("known_browsers", me)).toBe(0); // by the database trigger, as the document says
    expect(await count("sessions", them)).toBe(2); // somebody else's rows are untouched
    expect(await auth.checkLogin(other, OLD)).not.toBeNull();
  });

  it("part 1, wrong email: the document says UPDATE 0 and nothing changes", async () => {
    const email = `owner-${randomUUID()}@example.test`;
    const me = await mkUser(email);
    const made = spawnSync(process.execPath, ["-e", snippet], { input: NEW, encoding: "utf8" });
    const client = await pool.connect();
    try {
      expect(await runBlock(client, sqlBlocks[0], { h: made.stdout.trim(), e: "nobody@example.test" })).toEqual([0, 0]);
    } finally {
      client.release();
    }
    expect(await auth.checkLogin(email, OLD)).not.toBeNull();
    expect(await count("sessions", me)).toBe(2);
  });

  it("a value with an apostrophe or SQL in it is only ever a value (psql's :'name' quotes it; here it is a bound parameter)", async () => {
    const client = await pool.connect();
    try {
      expect(await runBlock(client, sqlBlocks[0], { h: "x'; drop table users; --", e: "a'b@example.test" })).toEqual([0, 0]);
    } finally {
      client.release();
    }
    expect((await pool.query("select to_regclass('users') as t")).rows[0].t).toBe("users");
  });

  it("part 1, step C refuses an empty or garbled hash: UPDATE 0, DELETE 0, the old password still works and the sessions stay (S-185 F3)", async () => {
    const email = `owner-${randomUUID()}@example.test`;
    await mkUser(email);
    const good = (await auth.hashPassword(NEW)).replace("scrypt$16384$8$1$", "");
    const [salt, key] = good.split("$");
    const bad = [
      "", // step B failed: HASH is empty (the Skeptic's case: this used to print UPDATE 1 and lock everybody out)
      " ",
      "scrypt$16384$8$1$",
      "scrypt$16384$8$1$garbage",
      `scrypt$8192$8$1$${salt}$${key}`, // other settings: the app could never verify it
      `scrypt$16384$8$1$${salt}`, // the key is missing
      `scrypt$16384$8$1$AAAA=$${key}`, // a salt that is too short (not 16 bytes)
      `scrypt$16384$8$1$${salt}$AAAA=`, // a key that is too short (not 32 bytes)
      `scrypt$16384$8$1$${salt}$${key}\nextra`, // trailing line
      `xscrypt$16384$8$1$${salt}$${key}`,
      "Use at least 10 characters.", // an error text captured by HASH=$(...)
    ];
    const client = await pool.connect();
    try {
      for (const h of bad) expect(await runBlock(client, sqlBlocks[0], { h, e: email }), JSON.stringify(h)).toEqual([0, 0]);
      expect(await runBlock(client, sqlBlocks[0], { h: `scrypt$16384$8$1$${salt}$${key}`, e: email })).toEqual([1, 2]); // the control: a real hash goes through
    } finally {
      client.release();
    }
    expect(await auth.checkLogin(email, NEW)).not.toBeNull();
  });

  it("part 1, step C: after the refusals the old password and the sessions are untouched", async () => {
    const email = `owner-${randomUUID()}@example.test`;
    const me = await mkUser(email);
    const client = await pool.connect();
    try {
      expect(await runBlock(client, sqlBlocks[0], { h: "", e: email })).toEqual([0, 0]);
    } finally {
      client.release();
    }
    expect(await auth.checkLogin(email, OLD)).not.toBeNull();
    expect(await count("sessions", me)).toBe(2);
  });

  it("part 2: switching 2FA off forgets the secret and the recovery codes and ends the sessions; the password still has to be right", async () => {
    const email = `owner-${randomUUID()}@example.test`;
    const me = await mkUser(email);
    await pool.query("update users set totp_secret_enc = 'x', totp_key_version = 1, totp_enabled_at = now(), totp_last_step = 5 where id = $1", [me]);
    for (let i = 0; i < 3; i++) await pool.query("insert into recovery_codes (workspace_id, user_id, code_hash) values ($1, $2, $3)", [workspaceId, me, randomUUID()]);
    expect((await auth.checkLogin(email, OLD))!.twoFactor).toBe(true);

    const client = await pool.connect();
    try {
      expect(await runBlock(client, sqlBlocks[1], { e: email })).toEqual([1, 3, 2]);
    } finally {
      client.release();
    }
    const who = await auth.checkLogin(email, OLD);
    expect(who).not.toBeNull();
    expect(who!.twoFactor).toBe(false);
    expect(await auth.checkLogin(email, "not the password 000")).toBeNull();
    expect(await count("recovery_codes", me)).toBe(0);
    expect(await count("sessions", me)).toBe(0);
    const row = (await pool.query("select totp_secret_enc, totp_key_version, totp_enabled_at, totp_last_step from users where id = $1", [me])).rows[0];
    expect(row).toEqual({ totp_secret_enc: null, totp_key_version: null, totp_enabled_at: null, totp_last_step: null });
  });
});
