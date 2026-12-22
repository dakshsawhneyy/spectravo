import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { dispatchAlerts } from "@/worker/jobs/send-alerts";
import { enqueueConnectionAlerts, readAlertConfig, type AlertMessage } from "@/lib/alerts";

// Test 61 (a, c, f): tenant isolation at the seams, on a database migrated from zero with the committed drizzle/ folder.
// (e) is in src/lib/oauth/callback.int.test.ts (a copied Client Secret does not decrypt). (b) and (d) are on the M11 checklist (design 16h).
const url = process.env.TEST_DATABASE_URL;

/** Tables that are allowed to have no workspace_id: the tenant root itself. (The migrations table lives in schema "drizzle", not "public".) */
const NO_WORKSPACE_COLUMN = new Set(["workspaces", "hello_log", "login_attempts"]); // hello_log: the M0 smoke-test table (one row per "hello" job, no user data); it predates tenants and is named on purpose, so a NEW table cannot slip in unnamed.
// login_attempts (M8, S-136): the sign-in rate limiter. A row is written BEFORE anybody is signed in, so there is no workspace to put on it; it holds only SHA-256 hashes of what was typed (no email, no address, no user data), and is deleted after an hour (src/lib/login-limit.ts).

describe.skipIf(!url)("61 tenant isolation (seam level)", () => {
  let pool: Pool;
  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.ENCRYPTION_KEY ||= randomBytes(32).toString("base64");
    process.env.ENCRYPTION_KEY_VERSION ||= "1";
    pool = (await import("@/lib/db")).getPool();
  });
  afterAll(async () => {
    delete process.env.DISCORD_WEBHOOK_URL;
  });

  const workspace = async () => (await pool.query("insert into workspaces (name) values ('t61') returning id")).rows[0].id as string;
  const user = async (ws: string) => (await pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [ws, `${randomUUID()}@example.test`])).rows[0].id as string;
  const connection = async (ws: string, u: string, platform: string, label: string) =>
    (await pool.query(
      `insert into connections (workspace_id, user_id, platform, external_account_id, account_label, access_token_enc, key_version)
       values ($1, $2, $3, $4, $5, 'c', 1) returning id`,
      [ws, u, platform, `ext-${label}`, label],
    )).rows[0].id as string;

  it("(a) catalog: every table in the public schema has workspace_id uuid NOT NULL referencing workspaces, except the named allowlist", async () => {
    const tables = (await pool.query("select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1")).rows.map((r) => r.table_name as string);
    // the catalog is not vacuous: it knows the M5 tables and the old ones
    expect(tables).toEqual(expect.arrayContaining(["workspaces", "users", "connections", "posts", "post_variants", "publish_attempts", "alerts", "settings", "platform_apps", "oauth_states"]));
    const problems: string[] = [];
    for (const t of tables) {
      if (NO_WORKSPACE_COLUMN.has(t)) continue;
      const col = (await pool.query("select data_type, is_nullable from information_schema.columns where table_schema = 'public' and table_name = $1 and column_name = 'workspace_id'", [t])).rows[0];
      if (!col) {
        problems.push(`${t}: no workspace_id column`);
        continue;
      }
      if (col.data_type !== "uuid" || col.is_nullable !== "NO") problems.push(`${t}: workspace_id is ${col.data_type} ${col.is_nullable === "NO" ? "not null" : "NULLABLE"}`);
      const fk = await pool.query(
        `select 1 from pg_constraint c
          where c.conrelid = format('public.%I', $1::text)::regclass and c.contype = 'f' and c.confrelid = 'public.workspaces'::regclass
            and (select array_agg(a.attname::text order by a.attnum) from pg_attribute a where a.attrelid = c.conrelid and a.attnum = any(c.conkey)) @> array['workspace_id']`,
        [t],
      );
      if (fk.rowCount === 0) problems.push(`${t}: workspace_id has no foreign key to workspaces`);
    }
    expect(problems).toEqual([]);
  });

  it("(a) canary: a table added without workspace_id is caught by the same query", async () => {
    const name = `t61_canary_${randomBytes(4).toString("hex")}`;
    await pool.query(`create table public.${name} (id uuid primary key default gen_random_uuid())`);
    try {
      const col = (await pool.query("select 1 from information_schema.columns where table_schema = 'public' and table_name = $1 and column_name = 'workspace_id'", [name])).rowCount;
      expect(col).toBe(0); // the catalog loop above would have pushed "no workspace_id column" for it
    } finally {
      await pool.query(`drop table public.${name}`);
    }
  });

  it("(c) cross-tenant composite foreign keys: a row in A cannot point at B's connection, user, post, variant, or an alert at B's connection", async () => {
    const [a, b] = [await workspace(), await workspace()];
    const [ua, ub] = [await user(a), await user(b)];
    const connB = await connection(b, ub, "linkedin", "bee");
    const connA = await connection(a, ua, "linkedin", "ay");
    const postA = (await pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, gen_random_uuid(), 'a') returning id", [a, ua])).rows[0].id as string;
    const postB = (await pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, gen_random_uuid(), 'b') returning id", [b, ub])).rows[0].id as string;
    const variantB = (await pool.query("insert into post_variants (workspace_id, post_id, connection_id, body) values ($1, $2, $3, 'b') returning id", [b, postB, connB])).rows[0].id as string;

    const rejected = (sql: string, params: unknown[]) => expect(pool.query(sql, params)).rejects.toMatchObject({ code: "23503" });
    // a variant in A pointing at B's connection
    await rejected("insert into post_variants (workspace_id, post_id, connection_id, body) values ($1, $2, $3, 'x')", [a, postA, connB]);
    // a variant in A pointing at B's post
    await rejected("insert into post_variants (workspace_id, post_id, connection_id, body) values ($1, $2, $3, 'x')", [a, postB, connA]);
    // a connection in A owned by B's user
    await rejected("insert into connections (workspace_id, user_id, platform, external_account_id, account_label, access_token_enc, key_version) values ($1, $2, 'bluesky', 'e', 'l', 'c', 1)", [a, ub]);
    // a platform_apps row cannot belong to a workspace that does not exist
    await rejected("insert into platform_apps (workspace_id, platform, client_id, client_secret_enc, key_version, redirect_uri) values ($1, 'x', 'id', 'c', 1, 'http://127.0.0.1:3000/api/oauth/x/callback')", [randomUUID()]);
    // M5: an account alert in A about B's connection, and a post alert in A about B's variant
    await rejected("insert into alerts (workspace_id, connection_id, kind, channel, dedupe_key) values ($1, $2, 'connection_expired', 'discord', $3)", [a, connB, `k-${randomUUID()}`]);
    await rejected("insert into alerts (workspace_id, post_variant_id, kind, channel, dedupe_key) values ($1, $2, 'live', 'discord', $3)", [a, variantB, `k-${randomUUID()}`]);
    // an oauth_state in A for B's user
    await rejected(
      `insert into oauth_states (workspace_id, user_id, platform, state_hash, redirect_uri, purpose, expires_at) values ($1, $2, 'x', $3, 'http://127.0.0.1:3000/api/oauth/x/callback', 'connect', now() + interval '10 minutes')`,
      [a, ub, randomBytes(32).toString("hex")],
    );
    // the same writes in their own workspace work (so the rejections above are about the tenant, not about a typo)
    await pool.query("insert into post_variants (workspace_id, post_id, connection_id, body) values ($1, $2, $3, 'ok')", [a, postA, connA]);
    await pool.query("insert into alerts (workspace_id, connection_id, kind, channel, dedupe_key) values ($1, $2, 'connection_expired', 'discord', $3)", [a, connA, `k-${randomUUID()}`]);
  });

  it("a state hash can exist only once (oauth_states_state_hash_unique): the same hash twice is refused", async () => {
    const a = await workspace();
    const ua = await user(a);
    const hash = randomBytes(32).toString("hex");
    const ins = () =>
      pool.query(
        `insert into oauth_states (workspace_id, user_id, platform, state_hash, redirect_uri, purpose, expires_at)
         values ($1, $2, 'x', $3, 'http://127.0.0.1:3000/api/oauth/x/callback', 'connect', now() + interval '10 minutes')`,
        [a, ua, hash],
      );
    await ins();
    await expect(ins()).rejects.toMatchObject({ code: "23505", constraint: "oauth_states_state_hash_unique" });
  });

  it("an alert is about a post OR an account, never both and never neither (alerts_one_subject)", async () => {
    const a = await workspace();
    const ua = await user(a);
    const connA = await connection(a, ua, "linkedin", "ay");
    const postA = (await pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, gen_random_uuid(), 'a') returning id", [a, ua])).rows[0].id as string;
    const vA = (await pool.query("insert into post_variants (workspace_id, post_id, connection_id, body) values ($1, $2, $3, 'a') returning id", [a, postA, connA])).rows[0].id as string;
    const both = pool.query("insert into alerts (workspace_id, post_variant_id, connection_id, kind, channel, dedupe_key) values ($1, $2, $3, 'live', 'discord', $4)", [a, vA, connA, `k-${randomUUID()}`]);
    await expect(both).rejects.toMatchObject({ code: "23514", constraint: "alerts_one_subject" });
    const neither = pool.query("insert into alerts (workspace_id, kind, channel, dedupe_key) values ($1, 'live', 'discord', $2)", [a, `k-${randomUUID()}`]);
    await expect(neither).rejects.toMatchObject({ code: "23514", constraint: "alerts_one_subject" });
  });

  it("(f) alert seam: with alerts of A and B in the database, the message built for A's alert has only A's data, for post alerts and account alerts", async () => {
    process.env.DISCORD_WEBHOOK_URL = "https://discord.com/api/webhooks/123456789/not-a-real-token-for-the-fake-sender";
    const config = readAlertConfig();
    const [a, b] = [await workspace(), await workspace()];
    const [ua, ub] = [await user(a), await user(b)];
    const [cA, cB] = [await connection(a, ua, "linkedin", "alice_in_a"), await connection(b, ub, "linkedin", "bob_in_b")];
    const mkVariant = async (ws: string, u: string, c: string, text: string) => {
      const post = (await pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, gen_random_uuid(), $3) returning id", [ws, u, text])).rows[0].id as string;
      const v = (await pool.query("insert into post_variants (workspace_id, post_id, connection_id, body, status) values ($1, $2, $3, $4, 'failed') returning id", [ws, post, c, text])).rows[0].id as string;
      await pool.query("insert into alerts (workspace_id, post_variant_id, kind, channel, dedupe_key) values ($1, $2, 'failed', 'discord', $3)", [ws, v, `k-${randomUUID()}`]);
      return post;
    };
    const postA = await mkVariant(a, ua, cA, "ALPHA-ONLY-TEXT of workspace A");
    const postB = await mkVariant(b, ub, cB, "BETA-ONLY-TEXT of workspace B");
    const client = await pool.connect();
    try {
      await enqueueConnectionAlerts(client, { workspaceId: a, connectionId: cA, kind: "connection_expired", discriminator: "t61" }, config);
      await enqueueConnectionAlerts(client, { workspaceId: b, connectionId: cB, kind: "connection_expiring", discriminator: "t61" }, config);
    } finally {
      client.release();
    }
    // only these four alerts exist for the test: mark everything else sent so the dispatcher sees just them
    await pool.query("update alerts set status = 'sent' where status = 'pending' and workspace_id not in ($1, $2)", [a, b]);

    const sent: AlertMessage[] = [];
    const summary = await dispatchAlerts(async (_c, m) => (sent.push(m), { ok: true }), config);
    expect(summary.sent).toBe(4);
    const text = (m: AlertMessage) => `${m.title}\n${m.body}\n${m.link}`;
    const forA = sent.filter((m) => text(m).includes("alice_in_a"));
    const forB = sent.filter((m) => text(m).includes("bob_in_b"));
    expect(forA).toHaveLength(2);
    expect(forB).toHaveLength(2);
    for (const m of forA) {
      expect(text(m)).not.toMatch(/bob_in_b|BETA-ONLY/);
      expect(text(m)).not.toContain(postB);
    }
    for (const m of forB) {
      expect(text(m)).not.toMatch(/alice_in_a|ALPHA-ONLY/);
      expect(text(m)).not.toContain(postA);
    }
    // the account alerts open the connect page of the platform, and carry no post words
    const acct = sent.filter((m) => /login/.test(m.title));
    expect(acct).toHaveLength(2);
    for (const m of acct) {
      expect(m.link).toContain("/connect/linkedin");
      expect(text(m)).not.toMatch(/ONLY-TEXT/);
    }
  });
});
