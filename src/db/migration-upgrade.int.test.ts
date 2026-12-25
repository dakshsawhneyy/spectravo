import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { assertAllMigrationsApplied, unappliedMigrations } from "./migration-guard";

// S-142 (S-140 N1), against a REAL Postgres (TEST_DATABASE_URL; skipped without it).
// A database that has ALREADY run some migrations is migrated with the full folder: every migration after the point it stopped at must run,
// whichever point that is (the merged history has m5-engine's 0004 BEFORE the three security migrations 0005-0007, so "stopped at 0004" is
// exactly the database of someone who ran m5-engine first). A fresh database runs all of them in order. And the one history drizzle gets
// wrong without saying so (a database from the security branch alone, then the merged folder) is refused by the guard instead of being
// silently left without the m5 tables.
const url = process.env.TEST_DATABASE_URL;

type Entry = { idx: number; tag: string; when: number };
const journal = (JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as { entries: Entry[] }).entries;
// what each migration creates (one table per step is enough to see that it ran)
const TABLE_OF: Record<string, string> = {
  "0004_m5_connect": "oauth_states",
  "0005_s136_login_attempts": "login_attempts",
  "0006_s136_totp": "recovery_codes",
  "0007_s139_known_browsers": "known_browsers",
  "0009_s283_analytics": "post_metric_snapshots",
  "0010_s270_mcp_access": "api_tokens",
  "0011_s297_post_ai_meta": "post_ai_meta",
};

describe.skipIf(!url)("S-142 N1: migrating a database that already ran part of the history (real Postgres)", () => {
  let admin: Pool;
  const made: { name: string; pool: Pool }[] = [];
  const dirs: string[] = [];

  /** A migrations folder holding only `entries` (journal + the .sql files), the way the code of an older version looks. */
  function folderOf(entries: Entry[]): string {
    const tmp = mkdtempSync(join(tmpdir(), "mig-upgrade-"));
    dirs.push(tmp);
    mkdirSync(join(tmp, "meta"));
    writeFileSync(join(tmp, "meta", "_journal.json"), JSON.stringify({ version: "7", dialect: "postgresql", entries }));
    for (const e of entries) cpSync(join("drizzle", `${e.tag}.sql`), join(tmp, `${e.tag}.sql`));
    return tmp;
  }
  async function freshDb(): Promise<Pool> {
    const name = `s142_up_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    await admin.query(`create database ${name}`);
    const u = new URL(url!);
    u.pathname = `/${name}`;
    const pool = new Pool({ connectionString: u.toString(), max: 2 });
    made.push({ name, pool });
    return pool;
  }
  const tables = async (pool: Pool) => (await pool.query("select table_name from information_schema.tables where table_schema = 'public'")).rows.map((r) => r.table_name as string);
  const recorded = async (pool: Pool) => (await pool.query("select created_at from drizzle.__drizzle_migrations order by id")).rows.map((r) => Number(r.created_at));

  beforeAll(async () => {
    admin = new Pool({ connectionString: url, max: 1 });
  }, 60_000);
  afterAll(async () => {
    for (const m of made) {
      await m.pool.end();
      await admin.query(`drop database if exists ${m.name} with (force)`);
    }
    await admin.end();
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  }, 120_000);

  it("a FRESH database runs every migration, in journal order, and the guard is satisfied", async () => {
    const pool = await freshDb();
    await migrate(drizzle(pool), { migrationsFolder: "drizzle" });
    expect(await recorded(pool)).toEqual(journal.map((e) => e.when));
    expect(await tables(pool)).toEqual(expect.arrayContaining(Object.values(TABLE_OF)));
    await expect(assertAllMigrationsApplied(pool, "drizzle")).resolves.toBeUndefined();
  }, 120_000);

  for (const stop of journal.slice(0, -1)) {
    it(`a database that stopped after ${stop.tag} gets every later migration, and none twice`, async () => {
      const pool = await freshDb();
      await migrate(drizzle(pool), { migrationsFolder: folderOf(journal.filter((e) => e.idx <= stop.idx)) });
      expect(await recorded(pool)).toEqual(journal.filter((e) => e.idx <= stop.idx).map((e) => e.when));
      await migrate(drizzle(pool), { migrationsFolder: "drizzle" }); // the merged tree arrives
      expect(await recorded(pool)).toEqual(journal.map((e) => e.when));
      for (const e of journal.filter((x) => x.idx > stop.idx)) if (TABLE_OF[e.tag]) expect(await tables(pool), e.tag).toContain(TABLE_OF[e.tag]);
      await expect(assertAllMigrationsApplied(pool, "drizzle")).resolves.toBeUndefined();
      await migrate(drizzle(pool), { migrationsFolder: "drizzle" }); // and once more: nothing happens
      expect(await recorded(pool)).toEqual(journal.map((e) => e.when));
    }, 120_000);
  }

  it("THE case S-140 N1 reproduced: a database that ran m5-engine (0000-0004) and then gets the merged tree applies 0005, 0006 and 0007", async () => {
    const pool = await freshDb();
    await migrate(drizzle(pool), { migrationsFolder: folderOf(journal.filter((e) => e.idx <= 4)) });
    expect(await tables(pool)).not.toContain("login_attempts");
    await migrate(drizzle(pool), { migrationsFolder: "drizzle" });
    expect(await tables(pool)).toEqual(expect.arrayContaining(["oauth_states", "platform_apps", "login_attempts", "recovery_codes", "known_browsers"]));
    expect((await pool.query("select column_name from information_schema.columns where table_name = 'users' and column_name like 'totp%'")).rowCount).toBeGreaterThan(0);
  }, 120_000);

  it("the guard turns drizzle's SILENT skip into a refusal: a database from the security branch alone (0005-0007 stamped before 0004), then the merged tree", async () => {
    const pool = await freshDb();
    // what m8-security looked like before the merge: no 0004, and 0005 stamped 1797400130123 (S-140 N1's numbers)
    const m8Alone = journal.filter((e) => e.idx !== 4).map((e) => (e.idx === 5 ? { ...e, when: 1797400130123 } : e));
    await migrate(drizzle(pool), { migrationsFolder: folderOf(m8Alone) });
    await migrate(drizzle(pool), { migrationsFolder: "drizzle" }); // drizzle: no error...
    expect(await tables(pool)).not.toContain("oauth_states"); // ...and 0004 was silently skipped
    const missing = await unappliedMigrations(pool, "drizzle");
    expect(missing.map((e) => e.tag)).toContain("0004_m5_connect");
    await expect(assertAllMigrationsApplied(pool, "drizzle")).rejects.toThrow(/0004_m5_connect/);
    await expect(assertAllMigrationsApplied(pool, "drizzle")).rejects.toThrow(/stack stops here on purpose/);
  }, 120_000);

  it("a database whose journal says a migration that is not in the table is refused (the guard reads the table, not the folder)", async () => {
    const pool = await freshDb();
    await migrate(drizzle(pool), { migrationsFolder: "drizzle" });
    await pool.query("delete from drizzle.__drizzle_migrations where created_at = $1", [journal[7].when]);
    expect((await unappliedMigrations(pool, "drizzle")).map((e) => e.tag)).toEqual(["0007_s139_known_browsers"]);
  }, 120_000);

  it("the REAL migrate step (src/db/migrate.ts, the compose 'migrate' service) exits 1 with the sentence on that database, and 0 on a healthy one", async () => {
    const run = (dbUrl: string) =>
      spawnSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", "src/db/migrate.ts"], {
        encoding: "utf8",
        timeout: 100_000,
        env: { ...process.env, DATABASE_URL: dbUrl, MIGRATIONS_DIR: undefined, NEXT_TELEMETRY_DISABLED: "1" },
      });
    const urlOf = (pool: Pool) => (pool.options as { connectionString: string }).connectionString;

    const skipped = await freshDb();
    const m8Alone = journal.filter((e) => e.idx !== 4).map((e) => (e.idx === 5 ? { ...e, when: 1797400130123 } : e));
    await migrate(drizzle(skipped), { migrationsFolder: folderOf(m8Alone) });
    const bad = run(urlOf(skipped));
    expect(bad.status, bad.stdout + bad.stderr).toBe(1);
    expect(bad.stderr).toContain("migrate: FAILED");
    expect(bad.stderr).toContain("0004_m5_connect");
    expect(bad.stdout).not.toContain("migrate: drizzle migrations done");

    const healthy = await freshDb();
    await migrate(drizzle(healthy), { migrationsFolder: folderOf(journal.filter((e) => e.idx <= 4)) }); // m5-engine's database
    const good = run(urlOf(healthy));
    expect(good.status, good.stdout + good.stderr).toBe(0);
    expect(good.stdout).toContain("migrate: drizzle migrations done");
    expect(await recorded(healthy)).toEqual(journal.map((e) => e.when));
  }, 180_000);
});
