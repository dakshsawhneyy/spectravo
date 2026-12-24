// Rows for the analytics tests (S-299): a workspace with a user, connections and published variants written straight into the tables, the state the app would
// have left. Needs TEST_DATABASE_URL (already migrated). Every workspace made here is deleted by `cleanup` (it cascades).
import { randomBytes, randomUUID } from "node:crypto";
import type { Pool } from "pg";

const B32 = "abcdefghijklmnopqrstuvwxyz234567";
/** a DID the strict address rule accepts: did:plc: + 24 characters of a-z2-7 */
export function didPlc(): string {
  const b = randomBytes(24);
  let s = "";
  for (let i = 0; i < 24; i++) s += B32[b[i] % 32];
  return `did:plc:${s}`;
}
export const atUri = (did: string, rkey: string) => `at://${did}/app.bsky.feed.post/${rkey}`;

export type AnalyticsDb = Awaited<ReturnType<typeof setupAnalyticsDb>>;

export async function setupAnalyticsDb() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL is not set");
  process.env.DATABASE_URL = url;
  const { getPool } = await import("@/lib/db");
  const pool: Pool = getPool();
  const workspaces: string[] = [];
  const connections: string[] = [];

  async function workspace(name = "analytics test") {
    const w = await pool.query("insert into workspaces (name) values ($1) returning id", [name]);
    const workspaceId = w.rows[0].id as string;
    workspaces.push(workspaceId);
    const u = await pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [workspaceId, `an-${randomUUID()}@example.test`]);
    return { workspaceId, userId: u.rows[0].id as string };
  }

  async function connection(ws: { workspaceId: string; userId: string }, o: { platform?: "bluesky" | "x" | "linkedin"; did?: string; label?: string; status?: string; createdAt?: Date } = {}) {
    const platform = o.platform ?? "bluesky";
    const did = o.did ?? (platform === "bluesky" ? didPlc() : `acct-${randomUUID()}`);
    const r = await pool.query(
      `insert into connections (workspace_id, user_id, platform, external_account_id, account_label, access_token_enc, key_version, status, created_at)
       values ($1, $2, $3, $4, $5, 'FIXTURE-NOT-A-TOKEN', 1, $6, coalesce($7, now())) returning id`,
      [ws.workspaceId, ws.userId, platform, did, o.label ?? `${platform}-label`, o.status ?? "active", o.createdAt ?? null],
    );
    connections.push(r.rows[0].id as string);
    return { id: r.rows[0].id as string, did, workspaceId: ws.workspaceId };
  }

  /** a published variant on a connection; `address` is its external_post_id (an at:// address for Bluesky) */
  async function published(ws: { workspaceId: string; userId: string }, connectionId: string, o: { at: Date; address?: string | null; status?: string; body?: string }) {
    const post = await pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, $3, $4) returning id", [ws.workspaceId, ws.userId, randomUUID(), o.body ?? "analytics test post"]);
    const status = o.status ?? "published";
    const r = await pool.query(
      `insert into post_variants (workspace_id, post_id, connection_id, body, status, scheduled_at, scheduled_timezone, published_at, external_post_id, external_url)
       values ($1, $2, $3, $4, $5, $6, 'UTC', $7, $8, $9) returning id`,
      [ws.workspaceId, post.rows[0].id, connectionId, o.body ?? "analytics test post", status, o.at, status === "published" ? o.at : null, status === "published" ? (o.address ?? null) : null, status === "published" && o.address ? "https://example.test/p" : null],
    );
    return r.rows[0].id as string;
  }

  async function cleanup() {
    for (const w of workspaces.splice(0)) await pool.query("delete from workspaces where id = $1", [w]);
    connections.length = 0;
  }
  /** the connections this helper made and has not cleaned up yet (a tick can be told to read only these) */
  const connectionIds = () => [...connections];
  return { pool, workspace, connection, published, cleanup, connectionIds };
}
