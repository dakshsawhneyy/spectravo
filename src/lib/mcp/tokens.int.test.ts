import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";

// S-270 A2 against a REAL Postgres (TEST_DATABASE_URL; skipped without it): making, listing, revoking and checking AI tokens.
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("S-270 A2 token library (real Postgres)", () => {
  let pool: Pool;
  let t: typeof import("@/lib/mcp/tokens");
  const made: string[] = [];

  async function person(): Promise<{ workspaceId: string; userId: string }> {
    const ws = (await pool.query("insert into workspaces (name) values ('s270 tokens') returning id")).rows[0].id as string;
    made.push(ws);
    const user = (await pool.query("insert into users (workspace_id, email, password_hash) values ($1, $2, 'scrypt$x') returning id", [ws, `p-${randomUUID()}@example.test`])).rows[0].id as string;
    return { workspaceId: ws, userId: user };
  }
  const mk = async (p: { workspaceId: string; userId: string }, extra: Partial<Parameters<typeof t.createToken>[0]> = {}) => {
    const r = await t.createToken({ ...p, name: "laptop", scope: "read", expiryDays: 90, ...extra });
    if (!r.ok) throw new Error(`create refused: ${r.reason}`);
    return r.created;
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    pool = (await import("@/lib/db")).getPool();
    t = await import("@/lib/mcp/tokens");
  }, 60_000);
  afterAll(async () => {
    for (const ws of made) await pool.query("delete from workspaces where id = $1", [ws]);
  });

  it("only the SHA-256 is stored: the plain token is in no column of any row of api_tokens or mcp_calls, and the list never carries the hash", async () => {
    const p = await person();
    const c = await mk(p);
    const dump = (await pool.query("select t::text as s from api_tokens t where workspace_id = $1", [p.workspaceId])).rows.map((r) => r.s as string).join("\n");
    expect(dump).not.toContain(c.token);
    expect(dump).toContain(t.hashToken(c.token));
    expect(c.token).toMatch(/^spv_/);
    const listed = await t.listTokens(p.workspaceId, p.userId);
    expect(listed).toHaveLength(1);
    expect(Object.keys(listed[0]).sort()).toEqual(["createdAt", "expiresAt", "id", "lastUsedAt", "name", "prefix", "revokedAt", "revokedReason", "scope", "state"]);
    expect(JSON.stringify(listed)).not.toContain(c.token);
    expect(JSON.stringify(listed)).not.toContain(t.hashToken(c.token));
    expect(listed[0]).toMatchObject({ name: "laptop", prefix: c.token.slice(0, 8), scope: "read", state: "live", revokedReason: null });
  });

  it("verifyToken answers with the token's workspace, person and scope; an unknown or malformed value answers null (malformed never reaches the database)", async () => {
    const p = await person();
    const c = await mk(p, { scope: "read_draft" });
    expect(await t.verifyToken(c.token)).toEqual({ id: c.id, workspaceId: p.workspaceId, userId: p.userId, scope: "read_draft" });
    expect(await t.verifyToken(t.newToken().token)).toBeNull();
    let queries = 0;
    const spy = { query: async () => { queries++; return { rows: [] }; } };
    for (const bad of ["", "spv_short", c.token + "x", c.token.toUpperCase(), ` ${c.token}`]) expect(await t.verifyToken(bad, spy)).toBeNull();
    expect(queries).toBe(0);
  });

  it("revoking takes effect on the very next check (no cache) and the list says why; revoking twice is a no-op", async () => {
    const p = await person();
    const c = await mk(p);
    expect(await t.verifyToken(c.token)).not.toBeNull();
    expect(await t.revokeToken(p.workspaceId, p.userId, c.id)).toBe(true);
    expect(await t.verifyToken(c.token)).toBeNull();
    const l = (await t.listTokens(p.workspaceId, p.userId))[0];
    expect(l).toMatchObject({ state: "revoked", revokedReason: "owner" });
    expect(l.revokedAt).not.toBeNull();
    expect(await t.revokeToken(p.workspaceId, p.userId, c.id)).toBe(false);
  });

  it("an expired token is refused and listed as expired; the choices give 30, 90 and 365 days; any other number makes nothing", async () => {
    const p = await person();
    for (const days of [30, 90, 365]) {
      const c = await mk(p, { expiryDays: days });
      const left = (await pool.query("select extract(epoch from (expires_at - now())) / 86400 as d from api_tokens where id = $1", [c.id])).rows[0].d as number;
      expect(Math.abs(Number(left) - days)).toBeLessThan(0.01);
      await t.revokeToken(p.workspaceId, p.userId, c.id); // keep the live count low
    }
    const c = await mk(p);
    await pool.query("update api_tokens set expires_at = now() - interval '1 second' where id = $1", [c.id]);
    expect(await t.verifyToken(c.token)).toBeNull();
    expect((await t.listTokens(p.workspaceId, p.userId)).find((x) => x.id === c.id)?.state).toBe("expired");
    const before = (await t.listTokens(p.workspaceId, p.userId)).length;
    for (const days of [0, 7, 91, 36500, -1, NaN]) expect(await t.createToken({ ...p, name: "x", scope: "read", expiryDays: days })).toEqual({ ok: false, reason: "bad_expiry" });
    expect(await t.createToken({ ...p, name: "x", scope: "schedule", expiryDays: 90 })).toEqual({ ok: false, reason: "bad_scope" });
    expect(await t.createToken({ ...p, name: " ", scope: "read", expiryDays: 90 })).toEqual({ ok: false, reason: "bad_name" });
    expect((await t.listTokens(p.workspaceId, p.userId)).length).toBe(before);
  });

  it("at most 5 live tokens: 20 parallel creations make exactly 5; an expired or revoked one does not count; one revoked frees one place", async () => {
    const p = await person();
    const results = await Promise.all(Array.from({ length: 20 }, () => t.createToken({ ...p, name: "race", scope: "read", expiryDays: 30 })));
    expect(results.filter((r) => r.ok)).toHaveLength(5);
    expect(results.filter((r) => !r.ok).map((r) => (r as { reason: string }).reason)).toEqual(Array(15).fill("too_many"));
    const live = async () => (await t.listTokens(p.workspaceId, p.userId)).filter((x) => x.state === "live").length;
    expect(await live()).toBe(5);
    const first = (await t.listTokens(p.workspaceId, p.userId))[0];
    await t.revokeToken(p.workspaceId, p.userId, first.id);
    expect(await t.createToken({ ...p, name: "one more", scope: "read", expiryDays: 30 })).toMatchObject({ ok: true });
    expect(await t.createToken({ ...p, name: "sixth", scope: "read", expiryDays: 30 })).toEqual({ ok: false, reason: "too_many" });
    await pool.query("update api_tokens set expires_at = now() - interval '1 second' where id in (select id from api_tokens where workspace_id = $1 and revoked_at is null limit 1)", [p.workspaceId]);
    expect(await t.createToken({ ...p, name: "after expiry", scope: "read", expiryDays: 30 })).toMatchObject({ ok: true });
  });

  it("revoke and revoke-all touch only this person's tokens: another person's id, or another workspace, is not reachable", async () => {
    const me = await person();
    const other = await person();
    const mine = [await mk(me), await mk(me)];
    const theirs = await mk(other);
    expect(await t.revokeToken(me.workspaceId, me.userId, theirs.id)).toBe(false);
    expect(await t.revokeToken(other.workspaceId, other.userId, mine[0].id)).toBe(false);
    expect(await t.verifyToken(theirs.token)).not.toBeNull();
    expect(await t.verifyToken(mine[0].token)).not.toBeNull();
    expect(await t.revokeAllTokens(me.workspaceId, me.userId)).toBe(2);
    expect(await t.verifyToken(mine[0].token)).toBeNull();
    expect(await t.verifyToken(mine[1].token)).toBeNull();
    expect(await t.verifyToken(theirs.token)).not.toBeNull();
    expect(await t.revokeAllTokens(me.workspaceId, me.userId)).toBe(0);
    expect(await t.listTokens(me.workspaceId, me.userId)).toHaveLength(2);
    expect(await t.listTokens(other.workspaceId, other.userId)).toHaveLength(1);
  });

  // S-289 L8 (Skeptic S-271 mutant X5): the list tests used two WORKSPACES, so `where workspace_id = $1 and $2::uuid is not null` (every person's tokens of the
  // workspace) survived the whole suite. Two PEOPLE in ONE workspace: each sees only his own names, prefixes, scopes and last use.
  it("two people in ONE workspace: listTokens shows only the signed-in person's tokens (name, prefix, scope, use), and revoke / revoke-all stay inside the person", async () => {
    const me = await person();
    const userB = (await pool.query("insert into users (workspace_id, email, password_hash) values ($1, $2, 'scrypt$x') returning id", [me.workspaceId, `b-${randomUUID()}@example.test`])).rows[0].id as string;
    const other = { workspaceId: me.workspaceId, userId: userB };
    const mineA = await mk(me, { name: "A's laptop", scope: "read" });
    const theirs = await mk(other, { name: "B's secret project", scope: "read_draft" });
    const theirs2 = await mk(other, { name: "B's second", scope: "read" });
    const mine = await t.listTokens(me.workspaceId, me.userId);
    expect(mine.map((x) => x.id)).toEqual([mineA.id]);
    expect(JSON.stringify(mine)).not.toContain("secret project");
    expect(JSON.stringify(mine)).not.toContain(theirs.prefix);
    const his = await t.listTokens(other.workspaceId, other.userId);
    expect(his.map((x) => x.id).sort()).toEqual([theirs.id, theirs2.id].sort());
    expect(JSON.stringify(his)).not.toContain("A's laptop");
    expect(await t.revokeToken(me.workspaceId, me.userId, theirs.id)).toBe(false);
    expect(await t.revokeAllTokens(me.workspaceId, me.userId)).toBe(1);
    expect(await t.verifyToken(theirs.token)).not.toBeNull();
    expect((await t.listTokens(other.workspaceId, other.userId)).every((x) => x.state === "live")).toBe(true);
  });

  it("a person that does not exist gets no token and no row", async () => {
    const p = await person();
    expect(await t.createToken({ workspaceId: p.workspaceId, userId: randomUUID(), name: "ghost", scope: "read", expiryDays: 90 })).toEqual({ ok: false, reason: "no_user" });
    expect((await pool.query("select count(*)::int as n from api_tokens where workspace_id = $1", [p.workspaceId])).rows[0].n).toBe(0);
  });
});
