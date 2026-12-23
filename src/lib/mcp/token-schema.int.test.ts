import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";

// S-270 (A1), against a REAL Postgres (TEST_DATABASE_URL; skipped without it): the two tables of migration 0009 and the password-change trigger.
// The rule each test names is from work/builder/mcp-design.md 2.2 / 2.8 (a changed password hash ends every token of that person; a token is
// revoked with a reason or not at all; a workspace can be deleted with tokens and calls in it).
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("S-270 A1: api_tokens, mcp_calls and the password-change trigger (real Postgres)", () => {
  let pool: Pool;
  const made: string[] = [];
  const hash = () => createHash("sha256").update(randomBytes(16)).digest("hex");

  async function person(): Promise<{ ws: string; user: string }> {
    const ws = (await pool.query("insert into workspaces (name) values ('s270 schema') returning id")).rows[0].id as string;
    made.push(ws);
    const user = (await pool.query("insert into users (workspace_id, email, password_hash) values ($1, $2, 'scrypt$old') returning id", [ws, `p-${randomUUID()}@example.test`])).rows[0].id as string;
    return { ws, user };
  }
  async function token(p: { ws: string; user: string }, extra = ""): Promise<string> {
    const r = await pool.query(`insert into api_tokens (workspace_id, user_id, name, token_hash, prefix, scope, expires_at) values ($1, $2, 'laptop', $3, 'spv_abcd', 'read', now() + interval '90 days') ${extra} returning id`, [p.ws, p.user, hash()]);
    return r.rows[0].id as string;
  }
  const row = async (id: string) => (await pool.query("select revoked_at, revoked_reason from api_tokens where id = $1", [id])).rows[0] as { revoked_at: Date | null; revoked_reason: string | null };

  beforeAll(() => {
    pool = new Pool({ connectionString: url, max: 3 });
  });
  afterAll(async () => {
    for (const ws of made) await pool.query("delete from workspaces where id = $1", [ws]);
    await pool.end();
  });

  it("a CHANGED password hash revokes that person's live tokens, with the reason password_changed", async () => {
    const p = await person();
    const a = await token(p);
    const b = await token(p);
    await pool.query("update users set password_hash = 'scrypt$new' where id = $1", [p.user]);
    for (const id of [a, b]) {
      const r = await row(id);
      expect(r.revoked_reason).toBe("password_changed");
      expect(r.revoked_at).not.toBeNull();
    }
  });

  it("the same hash written again, and a change of another column, revoke nothing", async () => {
    const p = await person();
    const a = await token(p);
    await pool.query("update users set password_hash = password_hash where id = $1", [p.user]);
    await pool.query("update users set display_name = 'Someone' where id = $1", [p.user]);
    expect(await row(a)).toEqual({ revoked_at: null, revoked_reason: null });
  });

  it("a token that was already revoked keeps its own time and reason when the password changes later", async () => {
    const p = await person();
    const a = await token(p);
    await pool.query("update api_tokens set revoked_at = now() - interval '1 day', revoked_reason = 'owner' where id = $1", [a]);
    const before = await row(a);
    await pool.query("update users set password_hash = 'scrypt$newer' where id = $1", [p.user]);
    expect(await row(a)).toEqual(before);
    expect(before.revoked_reason).toBe("owner");
  });

  it("another person's token is not touched (the trigger is scoped to the person whose hash changed)", async () => {
    const mine = await person();
    const other = await person();
    const a = await token(mine);
    const o = await token(other);
    await pool.query("update users set password_hash = 'scrypt$mine-changed' where id = $1", [mine.user]);
    expect((await row(a)).revoked_reason).toBe("password_changed");
    expect(await row(o)).toEqual({ revoked_at: null, revoked_reason: null });
  });

  it("two people in ONE workspace: only the one whose hash changed loses their tokens (the schema allows more than one user per workspace)", async () => {
    const me = await person();
    const second = (await pool.query("insert into users (workspace_id, email, password_hash) values ($1, $2, 'scrypt$old') returning id", [me.ws, `second-${randomUUID()}@example.test`])).rows[0].id as string;
    const mine = await token(me);
    const theirs = await token({ ws: me.ws, user: second });
    await pool.query("update users set password_hash = 'scrypt$changed' where id = $1", [me.user]);
    expect((await row(mine)).revoked_reason).toBe("password_changed");
    expect(await row(theirs)).toEqual({ revoked_at: null, revoked_reason: null });
  });

  it("a token is revoked with a reason or not at all: either column alone, an unknown reason, an unknown scope and a bad name are refused by the database", async () => {
    const p = await person();
    const a = await token(p);
    await expect(pool.query("update api_tokens set revoked_at = now() where id = $1", [a])).rejects.toThrow(/api_tokens_revoked_pair/);
    await expect(pool.query("update api_tokens set revoked_reason = 'owner' where id = $1", [a])).rejects.toThrow(/api_tokens_revoked_pair/);
    await expect(pool.query("update api_tokens set revoked_at = now(), revoked_reason = 'because' where id = $1", [a])).rejects.toThrow(/api_tokens_revoked_reason_known/);
    await expect(pool.query("update api_tokens set scope = 'schedule' where id = $1", [a])).rejects.toThrow(/api_tokens_scope_known/);
    await expect(pool.query("update api_tokens set name = '' where id = $1", [a])).rejects.toThrow(/api_tokens_name_length/);
    await expect(pool.query("update api_tokens set name = $2 where id = $1", [a, "x".repeat(81)])).rejects.toThrow(/api_tokens_name_length/);
    await pool.query("update api_tokens set scope = 'read_draft', name = $2 where id = $1", [a, "x".repeat(80)]); // the edges are fine
  });

  it("the token hash is unique, and a call row cannot point at a token of another workspace", async () => {
    const p = await person();
    const q = await person();
    const a = await token(p);
    const h = (await pool.query("select token_hash from api_tokens where id = $1", [a])).rows[0].token_hash as string;
    await expect(pool.query("insert into api_tokens (workspace_id, user_id, name, token_hash, prefix, scope, expires_at) values ($1, $2, 'dup', $3, 'spv_abcd', 'read', now() + interval '1 day')", [p.ws, p.user, h])).rejects.toThrow(/api_tokens_token_hash_unique/);
    await expect(pool.query("insert into mcp_calls (workspace_id, token_id, tool, ok, code) values ($1, $2, 'ping', true, 'ok')", [q.ws, a])).rejects.toThrow(/mcp_calls_token_fk/);
    await pool.query("insert into mcp_calls (workspace_id, token_id, tool, ok, code) values ($1, $2, 'ping', true, 'ok')", [p.ws, a]);
  });

  it("deleting a whole workspace that has tokens and call rows succeeds (nothing blocks the cascade)", async () => {
    const p = await person();
    const a = await token(p);
    await pool.query("insert into mcp_calls (workspace_id, token_id, tool, ok, code) values ($1, $2, 'ping', true, 'ok')", [p.ws, a]);
    await pool.query("delete from workspaces where id = $1", [p.ws]);
    expect((await pool.query("select count(*)::int as n from api_tokens where workspace_id = $1", [p.ws])).rows[0].n).toBe(0);
    expect((await pool.query("select count(*)::int as n from mcp_calls where workspace_id = $1", [p.ws])).rows[0].n).toBe(0);
  });

  it("the two indexes the caps and the prune rely on exist", async () => {
    const r = await pool.query("select indexname from pg_indexes where tablename = 'mcp_calls'");
    const names = r.rows.map((x) => x.indexname as string);
    expect(names).toEqual(expect.arrayContaining(["mcp_calls_token_at_idx", "mcp_calls_workspace_at_idx"]));
  });
});
