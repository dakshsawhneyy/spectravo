import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

// Migration 0004 (M5 connect) applied as an UPGRADE: a database that already holds M4-era data (two Bluesky logins, a published
// post with its attempt, an alert) is migrated, and every old row must come out unchanged, the new columns empty, Bluesky untouched
// by the one-account-per-platform index (decision D10 is for X and LinkedIn only). Also test 59: after ALL migrations from zero, the
// database itself refuses a platform_apps row that is not the user's own.
// Uses its own throwaway databases on the TEST_DATABASE_URL server. Skipped without TEST_DATABASE_URL.
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("migration 0004 on a database that already has data", () => {
  const suffix = randomUUID().replace(/-/g, "").slice(0, 10);
  const upgradeDb = `m5_upgrade_${suffix}`;
  const freshDb = `m5_fresh_${suffix}`;
  let admin: Pool;
  let upgrade: Pool;
  let fresh: Pool;
  let tmp: string;
  const dbUrl = (name: string) => {
    const u = new URL(url!);
    u.pathname = `/${name}`;
    return u.toString();
  };
  const rowsOf = async (pool: Pool, sql: string, args: unknown[] = []) => (await pool.query(sql, args)).rows;

  beforeAll(async () => {
    admin = new Pool({ connectionString: url, max: 1 });
    await admin.query(`create database ${upgradeDb}`);
    await admin.query(`create database ${freshDb}`);
    upgrade = new Pool({ connectionString: dbUrl(upgradeDb), max: 2 });
    fresh = new Pool({ connectionString: dbUrl(freshDb), max: 2 });
    // a migrations folder that stops at 0003 (what a user running M4 has)
    tmp = mkdtempSync(join(tmpdir(), "m5-upgrade-"));
    mkdirSync(join(tmp, "meta"));
    const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as { entries: Array<{ idx: number; tag: string }> };
    const old = { ...journal, entries: journal.entries.filter((e) => e.idx <= 3) };
    writeFileSync(join(tmp, "meta", "_journal.json"), JSON.stringify(old));
    for (const e of old.entries) cpSync(join("drizzle", `${e.tag}.sql`), join(tmp, `${e.tag}.sql`));
  }, 60_000);

  afterAll(async () => {
    await upgrade?.end();
    await fresh?.end();
    await admin?.query(`drop database if exists ${upgradeDb} with (force)`);
    await admin?.query(`drop database if exists ${freshDb} with (force)`);
    await admin?.end();
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }, 60_000);

  it("keeps every old row exactly as it was and gives the new columns empty defaults", async () => {
    await migrate(drizzle(upgrade), { migrationsFolder: tmp });
    const oldCols = await rowsOf(upgrade, "select column_name from information_schema.columns where table_name = 'connections'");
    expect(oldCols.map((r) => r.column_name)).not.toContain("hard_expires_at");

    const ws = (await upgrade.query("insert into workspaces (name) values ('old data') returning id")).rows[0].id as string;
    const user = (await upgrade.query("insert into users (workspace_id, email) values ($1, 'old@example.test') returning id", [ws])).rows[0].id as string;
    const conn = async (account: string) =>
      (await upgrade.query(
        `insert into connections (workspace_id, user_id, platform, external_account_id, account_label, access_token_enc, key_version)
         values ($1, $2, 'bluesky', $3, $3, 'ciphertext', 1) returning id`, [ws, user, account])).rows[0].id as string;
    const c1 = await conn("one.test");
    const c2 = await conn("two.test"); // two Bluesky logins in one workspace: legal before M5, must stay legal
    const post = (await upgrade.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, gen_random_uuid(), 'old post') returning id", [ws, user])).rows[0].id as string;
    const variant = (await upgrade.query(
      `insert into post_variants (workspace_id, post_id, connection_id, body, status, published_at, external_post_id, external_url)
       values ($1, $2, $3, 'old post', 'published', now(), 'at://x/1', 'https://bsky.app/x') returning id`, [ws, post, c1])).rows[0].id as string;
    await upgrade.query(
      `insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, external_post_id, finished_at)
       values ($1, $2, 1, $2::uuid::text || ':1', 'succeeded', 'at://x/1', now())`, [ws, variant]);
    await upgrade.query(
      `insert into alerts (workspace_id, post_variant_id, kind, channel, dedupe_key) values ($1, $2, 'live', 'discord', $3)`, [ws, variant, `live:${variant}:1:discord`]);
    const before = {
      connections: await rowsOf(upgrade, "select id, platform, external_account_id, status, refresh_token_enc from connections order by id"),
      alerts: await rowsOf(upgrade, "select id, post_variant_id, kind, status from alerts order by id"),
    };

    await migrate(drizzle(upgrade), { migrationsFolder: "drizzle" });

    expect(await rowsOf(upgrade, "select id, platform, external_account_id, status, refresh_token_enc from connections order by id")).toEqual(before.connections);
    expect(await rowsOf(upgrade, "select id, post_variant_id, kind, status from alerts order by id")).toEqual(before.alerts);
    const added = await rowsOf(upgrade, "select hard_expires_at, scopes, status_reason, last_check, last_check_at from connections order by id");
    expect(added).toHaveLength(2);
    for (const r of added) expect(r).toEqual({ hard_expires_at: null, scopes: null, status_reason: null, last_check: null, last_check_at: null });
    // the old alert is a post alert: connection_id empty, the one-subject CHECK satisfied
    expect((await rowsOf(upgrade, "select connection_id from alerts"))[0].connection_id).toBeNull();
    // both Bluesky logins are still there and can be added to (the unique index is for X and LinkedIn only)
    await conn("three.test");
    expect((await rowsOf(upgrade, "select count(*)::int as n from connections where platform = 'bluesky'"))[0].n).toBe(3);
    expect(c2).toBeTruthy();
    // migrating again changes nothing (the migrate step runs on every start)
    await migrate(drizzle(upgrade), { migrationsFolder: "drizzle" });
  }, 120_000);

  it("test 59: after ALL migrations from zero the database refuses a platform_apps row that is not the user's own", async () => {
    await migrate(drizzle(fresh), { migrationsFolder: "drizzle" });
    const ws = (await fresh.query("insert into workspaces (name) values ('fresh') returning id")).rows[0].id as string;
    const insert = (source: string | null) =>
      fresh.query(
        `insert into platform_apps (workspace_id, platform, client_id, client_secret_enc, key_version, redirect_uri${source === null ? "" : ", credential_source"})
         values ($1, 'x', 'c', 'e', 1, 'http://127.0.0.1:3000/api/oauth/x/callback'${source === null ? "" : ", $2"})`,
        source === null ? [ws] : [ws, source],
      );
    for (const bad of ["platform", "hosted", "", "USER", "user ", "managed"]) {
      await expect(insert(bad), `credential_source ${JSON.stringify(bad)}`).rejects.toMatchObject({ code: "23514", constraint: "platform_apps_credential_source_user_only" });
    }
    await insert("user"); // the one allowed value
    await fresh.query("delete from platform_apps");
    await insert(null); // and the default is that value
    expect((await rowsOf(fresh, "select credential_source from platform_apps"))[0].credential_source).toBe("user");
    // the CHECK is in the catalog under that name, validated
    const c = await rowsOf(fresh, "select convalidated, pg_get_constraintdef(oid) as def from pg_constraint where conname = 'platform_apps_credential_source_user_only'");
    expect(c).toHaveLength(1);
    expect(c[0].convalidated).toBe(true);
    expect(c[0].def).toMatch(/credential_source\s*=\s*'user'/);
  }, 120_000);
});
