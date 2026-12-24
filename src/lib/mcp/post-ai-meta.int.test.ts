import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";

// S-297 (design 2.7, 8.1 test 13b), against a REAL Postgres (TEST_DATABASE_URL; skipped without it): the table post_ai_meta of migration 0011.
// What each test pins: one row per post; the row dies with its post; the token foreign key is NO ACTION (so a token that still has AI drafts cannot be
// removed behind the drafts' back, yet deleting a whole workspace is never blocked); the three CHECKs; a row cannot point at a post or token of another workspace.
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("S-297: post_ai_meta (real Postgres)", () => {
  let pool: Pool;
  const made: string[] = [];
  const hash = () => createHash("sha256").update(randomBytes(16)).digest("hex");

  async function person() {
    const ws = (await pool.query("insert into workspaces (name) values ('s297 schema') returning id")).rows[0].id as string;
    made.push(ws);
    const user = (await pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [ws, `p-${randomUUID()}@example.test`])).rows[0].id as string;
    const token = (await pool.query("insert into api_tokens (workspace_id, user_id, name, token_hash, prefix, scope, expires_at) values ($1, $2, 'laptop', $3, 'spv_abcd', 'read_draft', now() + interval '90 days') returning id", [ws, user, hash()])).rows[0].id as string;
    return { ws, user, token };
  }
  async function post(p: { ws: string; user: string }) {
    return (await pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, $3, 'hello') returning id", [p.ws, p.user, randomUUID()])).rows[0].id as string;
  }
  const meta = (p: { ws: string; token: string }, postId: string, extra: { note?: string | null; client?: string | null; rev?: number } = {}) =>
    pool.query("insert into post_ai_meta (post_id, workspace_id, token_id, client_name, note, ai_revision) values ($1, $2, $3, $4, $5, $6)", [postId, p.ws, p.token, extra.client ?? null, extra.note ?? null, extra.rev ?? 1]);

  beforeAll(() => {
    pool = new Pool({ connectionString: url, max: 3 });
  });
  afterAll(async () => {
    for (const ws of made) await pool.query("delete from workspaces where id = $1", [ws]);
    await pool.end();
  });

  it("one row per post, and the row goes when the post goes (the cascade)", async () => {
    const p = await person();
    const id = await post(p);
    await meta(p, id);
    await expect(meta(p, id)).rejects.toThrow(/post_ai_meta_pkey|duplicate key/);
    await pool.query("delete from posts where id = $1", [id]);
    expect((await pool.query("select count(*)::int n from post_ai_meta where post_id = $1", [id])).rows[0].n).toBe(0);
  });

  it("13b: a whole workspace with tokens, AI drafts and call-log rows can be deleted (the token foreign key does not block the cascade)", async () => {
    const p = await person();
    const id = await post(p);
    await meta(p, id);
    await pool.query("insert into mcp_calls (workspace_id, token_id, tool, ok, code, n_created, post_ids) values ($1, $2, 'create_drafts', true, 'ok', 1, $3::uuid[])", [p.ws, p.token, [id]]);
    await pool.query("delete from workspaces where id = $1", [p.ws]);
    for (const t of ["post_ai_meta", "api_tokens", "posts", "mcp_calls"]) {
      expect((await pool.query(`select count(*)::int n from ${t} where workspace_id = $1`, [p.ws])).rows[0].n, t).toBe(0);
    }
  });

  it("a token that still has AI drafts cannot be deleted on its own (NO ACTION): tokens are only ever revoked", async () => {
    const p = await person();
    await meta(p, await post(p));
    await expect(pool.query("delete from api_tokens where id = $1", [p.token])).rejects.toThrow(/post_ai_meta_token_fk/);
  });

  it("a row cannot name a post or a token of ANOTHER workspace", async () => {
    const a = await person();
    const b = await person();
    const postOfB = await post(b);
    await expect(meta({ ws: a.ws, token: a.token }, postOfB)).rejects.toThrow(/post_ai_meta_post_fk/);
    await expect(meta({ ws: b.ws, token: a.token }, postOfB)).rejects.toThrow(/post_ai_meta_token_fk/);
  });

  it("the CHECKs: revision at least 1, note at most 280 characters, client name at most 80", async () => {
    const p = await person();
    await expect(meta(p, await post(p), { rev: 0 })).rejects.toThrow(/post_ai_meta_revision_positive/);
    await expect(meta(p, await post(p), { note: "x".repeat(281) })).rejects.toThrow(/post_ai_meta_note_length/);
    await expect(meta(p, await post(p), { client: "c".repeat(81) })).rejects.toThrow(/post_ai_meta_client_name_length/);
    await meta(p, await post(p), { note: "x".repeat(280), client: "c".repeat(80) });
  });
});
