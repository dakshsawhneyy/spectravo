import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

// Migration 0003 (M4) applied as an UPGRADE: a database that already holds M2/M3 data (a scheduled
// post, a published post with its attempt, a cancelled one, an alert) is migrated, and every old row
// must come out unchanged, with the new columns at their safe defaults. (M3's migration was only ever
// tried on an empty database; this one is not allowed to be.)
// Uses its own throwaway database on the TEST_DATABASE_URL server. Skipped without TEST_DATABASE_URL.
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("migration 0003 on a database that already has data", () => {
  const dbName = `m4_upgrade_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  let admin: Pool;
  let pool: Pool;
  let tmp: string;
  const dbUrl = () => {
    const u = new URL(url!);
    u.pathname = `/${dbName}`;
    return u.toString();
  };

  beforeAll(async () => {
    admin = new Pool({ connectionString: url, max: 1 });
    await admin.query(`create database ${dbName}`);
    pool = new Pool({ connectionString: dbUrl(), max: 2 });
    // a migrations folder that stops at 0002 (what a user running M3 has)
    tmp = mkdtempSync(join(tmpdir(), "m4-upgrade-"));
    mkdirSync(join(tmp, "meta"));
    const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as { entries: Array<{ idx: number; tag: string }> };
    const old = { ...journal, entries: journal.entries.filter((e) => e.idx <= 2) };
    writeFileSync(join(tmp, "meta", "_journal.json"), JSON.stringify(old));
    for (const e of old.entries) cpSync(join("drizzle", `${e.tag}.sql`), join(tmp, `${e.tag}.sql`));
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`drop database if exists ${dbName} with (force)`);
    await admin?.end();
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }, 60_000);

  it("keeps every old row exactly as it was, and gives the new columns safe defaults", async () => {
    await migrate(drizzle(pool), { migrationsFolder: tmp });
    // the M3-era schema: no revision, no linked, connection_id NOT NULL
    const oldCols = await pool.query("select column_name from information_schema.columns where table_name = 'post_variants'");
    expect(oldCols.rows.map((r) => r.column_name)).not.toContain("linked");

    const ws = (await pool.query("insert into workspaces (name) values ('old data') returning id")).rows[0].id as string;
    const user = (await pool.query("insert into users (workspace_id, email) values ($1, 'old@example.test') returning id", [ws])).rows[0].id as string;
    const conn = (await pool.query(
      `insert into connections (workspace_id, user_id, platform, external_account_id, account_label, access_token_enc, key_version)
       values ($1, $2, 'bluesky', 'did:plc:old', 'old.bsky.social', 'ciphertext', 1) returning id`, [ws, user])).rows[0].id as string;
    const post = async (body: string) =>
      (await pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, gen_random_uuid(), $3) returning id", [ws, user, body])).rows[0].id as string;
    const variant = async (postId: string, status: string, extra = "") =>
      (await pool.query(
        `insert into post_variants (workspace_id, post_id, connection_id, body, status, scheduled_at, scheduled_timezone ${extra ? ", published_at, external_post_id, external_url" : ""})
         values ($1, $2, $3, $4, $5, now() + interval '1 day', 'Asia/Kolkata' ${extra ? ", now(), 'at://x/1', 'https://bsky.app/x'" : ""}) returning id`,
        [ws, postId, conn, `body of ${status}`, status])).rows[0].id as string;
    const pScheduled = await post("scheduled post");
    const pPublished = await post("published post");
    const pCancelled = await post("cancelled post");
    const vScheduled = await variant(pScheduled, "scheduled");
    const vPublished = await variant(pPublished, "published", "published");
    await variant(pCancelled, "cancelled");
    await pool.query(
      `insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, finished_at, external_post_id)
       values ($1, $2, 1, $2::uuid::text || ':1', 'succeeded', now(), 'at://x/1')`, [ws, vPublished]);
    await pool.query(
      `insert into alerts (workspace_id, post_variant_id, kind, channel, dedupe_key, status) values ($1, $2, 'live', 'discord', $3, 'sent')`,
      [ws, vPublished, `live:${vPublished}:1:discord`]);

    const fingerprint = async () =>
      (await pool.query(
        `select (select md5(string_agg(concat_ws('|', id, post_id, connection_id, body, status, scheduled_at, scheduled_timezone, retry_at, attempts_at_schedule, published_at, external_post_id, external_url), ',' order by id)) from post_variants) as variants,
                (select md5(string_agg(concat_ws('|', id, user_id, client_request_id, body), ',' order by id)) from posts) as posts,
                (select md5(string_agg(concat_ws('|', id, post_variant_id, attempt_number, idempotency_key, status, external_post_id), ',' order by id)) from publish_attempts) as attempts,
                (select count(*) from alerts)::int as alerts`)).rows[0];
    const before = await fingerprint();

    // ---- the upgrade ----
    await migrate(drizzle(pool), { migrationsFolder: "drizzle" });

    expect(await fingerprint()).toEqual(before);
    const r = await pool.query(
      `select p.revision, v.linked, v.included, v.thread_position, v.pending_platform, v.connection_id
         from post_variants v join posts p on p.id = v.post_id order by v.status`);
    expect(r.rows).toHaveLength(3);
    for (const row of r.rows) {
      expect(row).toMatchObject({ revision: 1, linked: true, included: true, thread_position: 0, pending_platform: null, connection_id: conn });
    }

    // the swapped unique index still stops "same connection twice on one post", under its new name
    await expect(
      pool.query("insert into post_variants (workspace_id, post_id, connection_id, body) values ($1, $2, $3, 'dup')", [ws, pScheduled, conn]),
    ).rejects.toMatchObject({ code: "23505", constraint: "post_variants_post_connection_position_unique" });
    // and the old index name is gone
    const idx = await pool.query("select indexname from pg_indexes where tablename = 'post_variants'");
    expect(idx.rows.map((x) => x.indexname)).not.toContain("post_variants_post_connection_unique");
    expect(idx.rows.map((x) => x.indexname)).toEqual(
      expect.arrayContaining(["post_variants_post_connection_position_unique", "post_variants_post_pending_position_unique"]),
    );

    // old data still works with the new rules: an old scheduled variant can be cancelled, an old one can be deleted with its post
    expect((await pool.query("update post_variants set status = 'cancelled', retry_at = null where id = $1 and status = 'scheduled' returning id", [vScheduled])).rowCount).toBe(1);
    expect((await pool.query("delete from posts where id = $1", [pCancelled])).rowCount).toBe(1);

    // and running the migration again is a no-op (every migration in the journal is recorded once; the journal is read, not counted by hand,
    // so adding a migration does not break this test)
    const journalNow = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as { entries: unknown[] };
    await migrate(drizzle(pool), { migrationsFolder: "drizzle" });
    expect((await pool.query("select count(*)::int n from drizzle.__drizzle_migrations")).rows[0].n).toBe(journalNow.entries.length);
  }, 120_000);
});
