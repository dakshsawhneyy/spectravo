import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { ANALYTICS_SLOTS, READ_KINDS, READ_MODES, READ_OUTCOMES, SNAPSHOT_SOURCES, SNAPSHOT_STATUSES, STOP_REASONS } from "@/lib/analytics/types";

// S-283 R1 (analytics design test 9): the analytics migration as an UPGRADE of a database that already holds posts, variants and connections,
// and what the four new tables refuse. Real Postgres (TEST_DATABASE_URL, own throwaway databases on that server; skipped without it).
const url = process.env.TEST_DATABASE_URL;
const TAG = "0009_s283_analytics";

describe.skipIf(!url)("migration 0009 analytics on a database that already has data (design test 9)", () => {
  const suffix = randomUUID().replace(/-/g, "").slice(0, 10);
  const upgradeDb = `an_upgrade_${suffix}`;
  let admin: Pool;
  let db: Pool;
  let tmp: string;
  const dbUrl = (name: string) => {
    const u = new URL(url!);
    u.pathname = `/${name}`;
    return u.toString();
  };
  const rowsOf = async (sql: string, args: unknown[] = []) => (await db.query(sql, args)).rows;
  const ids = { ws: "", ws2: "", user: "", user2: "", conn: "", conn2: "", variant: "", variant2: "" };
  const OLD_TABLES = ["workspaces", "users", "connections", "posts", "post_variants", "publish_attempts", "alerts", "settings"];
  const NEW_TABLES = ["post_metric_snapshots", "account_snapshots", "analytics_reads", "analytics_state"];
  const counts = async (tables: string[]) => {
    const out: Record<string, number> = {};
    for (const t of tables) out[t] = (await rowsOf(`select count(*)::int as n from ${t}`))[0].n;
    return out;
  };

  beforeAll(async () => {
    admin = new Pool({ connectionString: url, max: 1 });
    await admin.query(`create database ${upgradeDb}`);
    db = new Pool({ connectionString: dbUrl(upgradeDb), max: 2 });
    // a migrations folder that stops BEFORE the analytics migration: the database of someone who runs the previous version
    tmp = mkdtempSync(join(tmpdir(), "an-upgrade-"));
    mkdirSync(join(tmp, "meta"));
    const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as { entries: Array<{ idx: number; tag: string }> };
    const at = journal.entries.findIndex((e) => e.tag === TAG);
    expect(at, "the analytics migration must be in the journal").toBeGreaterThan(0);
    const old = { ...journal, entries: journal.entries.slice(0, at) };
    writeFileSync(join(tmp, "meta", "_journal.json"), JSON.stringify(old));
    for (const e of old.entries) cpSync(join("drizzle", `${e.tag}.sql`), join(tmp, `${e.tag}.sql`));
  }, 60_000);

  afterAll(async () => {
    await db?.end();
    await admin?.query(`drop database if exists ${upgradeDb} with (force)`);
    await admin?.end();
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }, 60_000);

  it("applies on top of existing data: every old row unchanged, the four new tables empty, the old tables without new columns", async () => {
    await migrate(drizzle(db), { migrationsFolder: tmp });
    expect(await rowsOf("select to_regclass('public.post_metric_snapshots') as t")).toEqual([{ t: null }]);
    const seed = async (label: string) => {
      const ws = (await db.query("insert into workspaces (name) values ($1) returning id", [label])).rows[0].id as string;
      const user = (await db.query("insert into users (workspace_id, email) values ($1, $2) returning id", [ws, `${label}@example.test`])).rows[0].id as string;
      const conn = (
        await db.query(
          `insert into connections (workspace_id, user_id, platform, external_account_id, account_label, access_token_enc, key_version)
           values ($1, $2, 'bluesky', 'did:plc:abcdefghijklmnopqrstuvwx', 'acct', 'ciphertext', 1) returning id`,
          [ws, user],
        )
      ).rows[0].id as string;
      const post = (await db.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, gen_random_uuid(), 'old post') returning id", [ws, user])).rows[0].id as string;
      const variant = (
        await db.query(
          `insert into post_variants (workspace_id, post_id, connection_id, body, status, published_at, external_post_id)
           values ($1, $2, $3, 'old post', 'published', now(), 'at://did:plc:abcdefghijklmnopqrstuvwx/app.bsky.feed.post/abc') returning id`,
          [ws, post, conn],
        )
      ).rows[0].id as string;
      await db.query(
        `insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, external_post_id, finished_at)
         values ($1, $2, 1, $2::uuid::text || ':1', 'succeeded', 'at://x/1', now())`,
        [ws, variant],
      );
      return { ws, user, conn, variant };
    };
    const a = await seed("one");
    const b = await seed("two");
    Object.assign(ids, { ws: a.ws, user: a.user, conn: a.conn, variant: a.variant, ws2: b.ws, user2: b.user, conn2: b.conn, variant2: b.variant });
    const before = {
      counts: await counts(OLD_TABLES),
      variants: await rowsOf("select id, status, external_post_id from post_variants order by id"),
      connections: await rowsOf("select id, platform, external_account_id, status from connections order by id"),
    };
    await migrate(drizzle(db), { migrationsFolder: "drizzle" });
    expect(await counts(OLD_TABLES)).toEqual(before.counts);
    expect(await rowsOf("select id, status, external_post_id from post_variants order by id")).toEqual(before.variants);
    expect(await rowsOf("select id, platform, external_account_id, status from connections order by id")).toEqual(before.connections);
    expect(await counts(NEW_TABLES)).toEqual({ post_metric_snapshots: 0, account_snapshots: 0, analytics_reads: 0, analytics_state: 0 });
    // additive only: no old table gained a column named after analytics
    const cols = await rowsOf("select table_name, column_name from information_schema.columns where table_schema = 'public' and table_name = any($1)", [OLD_TABLES]);
    expect(cols.filter((c) => /analytics|snapshot|posts_|followers_/.test(c.column_name))).toEqual([]);
    // migrating again changes nothing (the migrate step runs on every start)
    await migrate(drizzle(db), { migrationsFolder: "drizzle" });
    expect(await counts(NEW_TABLES)).toEqual({ post_metric_snapshots: 0, account_snapshots: 0, analytics_reads: 0, analytics_state: 0 });
  }, 120_000);

  const snap = (over: Record<string, unknown> = {}, variant = () => ids.variant, ws = () => ids.ws) => {
    const row = { slot: "d1", status: "read", likes: 1, replies: 2, reposts: 3, quotes: 4, bookmarks: null, views: null, source: "bluesky_getposts", ...over };
    return db.query(
      `insert into post_metric_snapshots (workspace_id, post_variant_id, slot, status, likes, replies, reposts, quotes, bookmarks, views, source)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [ws(), variant(), row.slot, row.status, row.likes, row.replies, row.reposts, row.quotes, row.bookmarks, row.views, row.source],
    );
  };
  const noNumbers = { likes: null, replies: null, reposts: null, quotes: null, bookmarks: null, views: null };

  describe("post_metric_snapshots", () => {
    it("takes a read with its four counts; zero is a real value; bookmarks and views may stay null", async () => {
      await snap({ slot: "d1", likes: 0, replies: 0, reposts: 0, quotes: 0 });
      await snap({ slot: "d7" });
      await snap({ slot: "d28", bookmarks: 5, views: 100 });
      expect((await rowsOf("select count(*)::int as n from post_metric_snapshots where status = 'read'"))[0].n).toBe(3);
    });

    it("takes not_returned and unreadable rows that hold NO number, as many as the planner writes (two per slot)", async () => {
      await snap({ slot: "d1", status: "not_returned", ...noNumbers });
      await snap({ slot: "d1", status: "not_returned", ...noNumbers });
      await snap({ slot: "d7", status: "unreadable", ...noNumbers });
      await snap({ slot: "d7", status: "unreadable", ...noNumbers });
    });

    it.each([
      ["a second `read` for one slot of one post", () => snap({ slot: "d1" }), "post_metric_snapshots_one_read_per_slot", "23505"],
      ["an unknown slot", () => snap({ slot: "d2" }), "post_metric_snapshots_slot_known", "23514"],
      ["an unknown status", () => snap({ slot: "d28", status: "maybe", ...noNumbers }), "post_metric_snapshots_status_known", "23514"],
      ["an unknown source", () => snap({ slot: "d28", source: "web" }), "post_metric_snapshots_source_known", "23514"],
      ["a negative count", () => snap({ slot: "d28", likes: -1 }), "post_metric_snapshots_counts_not_negative", "23514"],
      ["a negative view count", () => snap({ slot: "d28", views: -5 }), "post_metric_snapshots_counts_not_negative", "23514"],
      ["a `read` with a null like count", () => snap({ slot: "d28", likes: null }), "post_metric_snapshots_counts_match_status", "23514"],
      ["a `read` with a null quote count", () => snap({ slot: "d28", quotes: null }), "post_metric_snapshots_counts_match_status", "23514"],
      ["a `not_returned` row that holds a number", () => snap({ slot: "d28", status: "not_returned", ...noNumbers, likes: 0 }), "post_metric_snapshots_counts_match_status", "23514"],
      ["an `unreadable` row that holds views", () => snap({ slot: "d28", status: "unreadable", ...noNumbers, views: 0 }), "post_metric_snapshots_counts_match_status", "23514"],
    ])("refuses %s", async (_n, run, constraint, code) => {
      await expect(run()).rejects.toMatchObject({ code, constraint });
    });

    it("refuses a post of ANOTHER workspace (composite foreign key), and an id that does not exist", async () => {
      await expect(snap({ slot: "d28", status: "not_returned", ...noNumbers }, () => ids.variant2, () => ids.ws)).rejects.toMatchObject({ code: "23503", constraint: "post_metric_snapshots_variant_fk" });
      await expect(snap({ slot: "d28", status: "not_returned", ...noNumbers }, () => randomUUID())).rejects.toMatchObject({ code: "23503" });
    });

    it("a `read` of another post in the same slot is fine, and the same slot of the same post may hold a not_returned row next to a read", async () => {
      await snap({ slot: "d1" }, () => ids.variant2, () => ids.ws2);
      await snap({ slot: "d28", status: "not_returned", ...noNumbers });
      await snap({ slot: "d28" }, () => ids.variant2, () => ids.ws2);
    });
  });

  describe("account_snapshots", () => {
    const acc = (over: Record<string, unknown> = {}, conn = () => ids.conn, ws = () => ids.ws) => {
      const r = { day: "2026-12-10", followers: 100, ...over };
      return db.query("insert into account_snapshots (workspace_id, connection_id, day, followers) values ($1, $2, $3, $4)", [ws(), conn(), r.day, r.followers]);
    };
    it("one row per account per UTC day: the first wins, a second is refused (the planner uses on conflict do nothing)", async () => {
      await acc();
      await acc({ day: "2026-12-11", followers: 0 }); // zero followers is a real count
      await expect(acc({ followers: 105 })).rejects.toMatchObject({ code: "23505", constraint: "account_snapshots_connection_day_unique" });
      await db.query("insert into account_snapshots (workspace_id, connection_id, day, followers) values ($1, $2, '2026-12-10', 7) on conflict do nothing", [ids.ws, ids.conn]);
      expect((await rowsOf("select followers::int as f from account_snapshots where connection_id = $1 and day = '2026-12-10'", [ids.conn]))[0].f).toBe(100);
    });
    it("refuses a negative count and a connection of another workspace", async () => {
      await expect(acc({ day: "2026-12-12", followers: -1 })).rejects.toMatchObject({ code: "23514", constraint: "account_snapshots_followers_not_negative" });
      await expect(acc({ day: "2026-12-12" }, () => ids.conn2)).rejects.toMatchObject({ code: "23503", constraint: "account_snapshots_connection_fk" });
    });
  });

  describe("analytics_reads", () => {
    const rd = (over: Record<string, unknown> = {}, conn = () => ids.conn) => {
      const r = { kind: "posts", mode: "bluesky", outcome: "ok", est: 0, basis: null, ...over };
      return db.query(
        "insert into analytics_reads (workspace_id, connection_id, kind, mode, outcome, http_status, asked, returned, est_micro_usd, price_basis) values ($1, $2, $3, $4, $5, 200, 3, 3, $6, $7)",
        [ids.ws, conn(), r.kind, r.mode, r.outcome, r.est, r.basis],
      );
    };
    it("takes every word of the closed outcome list (the same list the reader and the planner use)", async () => {
      for (const o of READ_OUTCOMES) await rd({ outcome: o });
      expect((await rowsOf("select count(distinct outcome)::int as n from analytics_reads"))[0].n).toBe(READ_OUTCOMES.length);
    });
    it("refuses an outcome, kind or mode that is not on the list, and a platform's own text has no column to go into", async () => {
      await expect(rd({ outcome: "AccountDeactivated" })).rejects.toMatchObject({ code: "23514", constraint: "analytics_reads_outcome_known" });
      await expect(rd({ kind: "views" })).rejects.toMatchObject({ code: "23514", constraint: "analytics_reads_kind_known" });
      await expect(rd({ mode: "x_window" })).rejects.toMatchObject({ code: "23514", constraint: "analytics_reads_mode_known" });
      const cols = (await rowsOf("select column_name from information_schema.columns where table_name = 'analytics_reads'")).map((r) => r.column_name as string);
      expect(cols.filter((c) => /error|message|body|text|reason/.test(c))).toEqual([]);
    });
    it("an estimate above 0 needs its price basis, and is never negative; 0 needs none", async () => {
      await rd({ est: 5000, basis: "x_post_read@2026-12-23" });
      await expect(rd({ est: 5000, basis: null })).rejects.toMatchObject({ code: "23514", constraint: "analytics_reads_estimate_has_basis" });
      await expect(rd({ est: -1, basis: "x" })).rejects.toMatchObject({ code: "23514", constraint: "analytics_reads_estimate_not_negative" });
    });
    it("refuses a connection of another workspace", async () => {
      await expect(rd({}, () => ids.conn2)).rejects.toMatchObject({ code: "23503", constraint: "analytics_reads_connection_fk" });
    });
  });

  describe("analytics_state", () => {
    const st = (over: Record<string, string | number | null> = {}, conn = () => ids.conn, ws = () => ids.ws) => {
      const cols = ["workspace_id", "connection_id", ...Object.keys(over)];
      const vals = [ws(), conn(), ...Object.values(over)];
      return db.query(`insert into analytics_state (${cols.join(", ")}) values (${vals.map((_, i) => `$${i + 1}`).join(", ")})`, vals);
    };
    it("a bare row is made with insert ... on conflict do nothing (once per connection), every counter 0 and every date empty", async () => {
      await db.query("insert into analytics_state (workspace_id, connection_id) values ($1, $2) on conflict do nothing", [ids.ws, ids.conn]);
      await db.query("insert into analytics_state (workspace_id, connection_id) values ($1, $2) on conflict do nothing", [ids.ws, ids.conn]);
      const r = (await rowsOf("select * from analytics_state where connection_id = $1", [ids.conn]))[0];
      expect(r).toMatchObject({ posts_failures: 0, followers_failures: 0, posts_unreadable_streak: 0, followers_unreadable_streak: 0, chains_today: 0 });
      for (const c of ["last_ok_at", "stop_reason", "stop_retry_at", "posts_next_try_at", "followers_next_try_at", "posts_unreadable_version", "posts_unreadable_retry_at", "followers_unreadable_version", "followers_unreadable_retry_at"]) {
        expect(r[c], c).toBeNull();
      }
      await expect(st()).rejects.toMatchObject({ code: "23505" });
    });
    it("has the 12 per-kind columns, six for each kind, and no per-connection ladder column of rev 1", async () => {
      const cols = (await rowsOf("select column_name from information_schema.columns where table_name = 'analytics_state'")).map((r) => r.column_name as string);
      for (const p of ["posts", "followers"]) {
        for (const c of ["failures", "next_try_at", "last_outcome", "unreadable_streak", "unreadable_version", "unreadable_retry_at"]) expect(cols, `${p}_${c}`).toContain(`${p}_${c}`);
      }
      for (const gone of ["consecutive_failures", "next_try_at", "last_outcome", "unreadable_streak", "stop_reader_version", "profile_hidden_label", "refresh_requested_at"]) expect(cols, gone).not.toContain(gone);
    });
    it("the connection-wide stop takes its three reasons only; `unreadable` is per kind and is NOT a stop reason", async () => {
      for (const r of ["login_ended", "login_rejected", "credits_empty", null]) await db.query("update analytics_state set stop_reason = $1 where connection_id = $2", [r, ids.conn]);
      await expect(db.query("update analytics_state set stop_reason = 'unreadable' where connection_id = $1", [ids.conn])).rejects.toMatchObject({ code: "23514", constraint: "analytics_state_stop_reason_known" });
    });
    it("refuses a negative counter and an outcome word that is not on the list", async () => {
      await expect(db.query("update analytics_state set posts_failures = -1 where connection_id = $1", [ids.conn])).rejects.toMatchObject({ code: "23514", constraint: "analytics_state_posts_failures_not_negative" });
      await expect(db.query("update analytics_state set followers_unreadable_streak = -1 where connection_id = $1", [ids.conn])).rejects.toMatchObject({ code: "23514", constraint: "analytics_state_followers_failures_not_negative" });
      await expect(db.query("update analytics_state set chains_today = -1 where connection_id = $1", [ids.conn])).rejects.toMatchObject({ code: "23514", constraint: "analytics_state_chains_not_negative" });
      await expect(db.query("update analytics_state set posts_last_outcome = 'boom' where connection_id = $1", [ids.conn])).rejects.toMatchObject({ code: "23514", constraint: "analytics_state_posts_outcome_known" });
      await expect(db.query("update analytics_state set followers_last_outcome = 'boom' where connection_id = $1", [ids.conn])).rejects.toMatchObject({ code: "23514", constraint: "analytics_state_followers_outcome_known" });
      await db.query("update analytics_state set posts_last_outcome = 'ok', followers_last_outcome = 'account_suspended' where connection_id = $1", [ids.conn]);
    });
    it("a retry date needs an armed stop (a version), per kind", async () => {
      await expect(db.query("update analytics_state set posts_unreadable_retry_at = now() where connection_id = $1", [ids.conn])).rejects.toMatchObject({ code: "23514", constraint: "analytics_state_posts_retry_needs_stop" });
      await expect(db.query("update analytics_state set followers_unreadable_retry_at = now() where connection_id = $1", [ids.conn])).rejects.toMatchObject({ code: "23514", constraint: "analytics_state_followers_retry_needs_stop" });
      await db.query("update analytics_state set posts_unreadable_version = 1, posts_unreadable_retry_at = now() where connection_id = $1", [ids.conn]);
      await db.query("update analytics_state set posts_unreadable_retry_at = null where connection_id = $1", [ids.conn]); // armed, no retry left: allowed
    });
    it("refuses a connection of another workspace", async () => {
      await expect(st({}, () => ids.conn2)).rejects.toMatchObject({ code: "23503", constraint: "analytics_state_connection_fk" });
    });
  });

  it("the CHECK lists in the database are EXACTLY the closed lists in src/lib/analytics/types.ts (the type and the CHECK cannot disagree)", async () => {
    const wordsOf = async (name: string) => {
      const r = await rowsOf("select pg_get_constraintdef(oid) as def from pg_constraint where conname = $1", [name]);
      expect(r, name).toHaveLength(1);
      return [...(r[0].def as string).matchAll(/'([a-z0-9_]+)'/g)].map((m) => m[1]).sort();
    };
    const lists: Array<[string, readonly string[]]> = [
      ["post_metric_snapshots_slot_known", ANALYTICS_SLOTS],
      ["post_metric_snapshots_status_known", SNAPSHOT_STATUSES],
      ["post_metric_snapshots_source_known", SNAPSHOT_SOURCES],
      ["analytics_reads_kind_known", READ_KINDS],
      ["analytics_reads_mode_known", READ_MODES],
      ["analytics_reads_outcome_known", READ_OUTCOMES],
      ["analytics_state_stop_reason_known", STOP_REASONS],
      ["analytics_state_posts_outcome_known", READ_OUTCOMES],
      ["analytics_state_followers_outcome_known", READ_OUTCOMES],
    ];
    for (const [name, list] of lists) expect(await wordsOf(name), name).toEqual([...list].sort());
  });

  it("deleting a post variant, a connection or a workspace takes its snapshots, ledger and state with it (cascade); the other workspace is untouched", async () => {
    await db.query("insert into analytics_reads (workspace_id, connection_id, kind, mode, outcome) values ($1, $2, 'followers', 'bluesky', 'ok')", [ids.ws2, ids.conn2]);
    await db.query("insert into analytics_state (workspace_id, connection_id) values ($1, $2)", [ids.ws2, ids.conn2]);
    await db.query("insert into account_snapshots (workspace_id, connection_id, day, followers) values ($1, $2, '2026-12-10', 5)", [ids.ws2, ids.conn2]);
    const other = await counts(NEW_TABLES);
    await db.query("delete from workspaces where id = $1", [ids.ws]);
    const left = await counts(NEW_TABLES);
    expect(left).toEqual({ post_metric_snapshots: 2, account_snapshots: 1, analytics_reads: 1, analytics_state: 1 }); // the second workspace keeps exactly its own rows
    expect(other.post_metric_snapshots).toBeGreaterThan(left.post_metric_snapshots);
    await db.query("delete from post_variants where id = $1", [ids.variant2]);
    expect((await rowsOf("select count(*)::int as n from post_metric_snapshots"))[0].n).toBe(0);
    await db.query("delete from connections where id = $1", [ids.conn2]);
    expect(await counts(["account_snapshots", "analytics_reads", "analytics_state"])).toEqual({ account_snapshots: 0, analytics_reads: 0, analytics_state: 0 });
  });

  it("ROLLBACK is dropping the four tables: the posts, variants and connections are untouched", async () => {
    const before = await counts(["posts", "post_variants", "connections", "workspaces"]);
    for (const t of NEW_TABLES) await db.query(`drop table ${t}`);
    expect(await counts(["posts", "post_variants", "connections", "workspaces"])).toEqual(before);
  });
});
