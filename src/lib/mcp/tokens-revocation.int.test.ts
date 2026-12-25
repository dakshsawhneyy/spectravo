import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import type { Pool } from "pg";

// signOutEverywhere() also removes the two cookies of the browser it ran in: here there is no request, so the cookie jar is an empty fake.
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => ({ get: () => null }) }));
// S-270 A2 (design 2.2, K7, K22, test T6) against a REAL Postgres: a token does not outlive "Sign out everywhere" or a changed password.
// Both are exercised with the real code path (the real signOutEverywhere(), a plain `update users set password_hash`), then the very next check of the token.
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("S-270 A2 a token ends with sign-out-everywhere and with a password change (real Postgres)", () => {
  let pool: Pool;
  let t: typeof import("@/lib/mcp/tokens");
  let auth: typeof import("@/lib/auth");
  const made: string[] = [];

  async function person() {
    const ws = (await pool.query("insert into workspaces (name) values ('s270 revoke') returning id")).rows[0].id as string;
    made.push(ws);
    const userId = (await pool.query("insert into users (workspace_id, email, password_hash) values ($1, $2, $3) returning id", [ws, `p-${randomUUID()}@example.test`, await auth.hashPassword(`pw-${randomBytes(6).toString("hex")}`)])).rows[0].id as string;
    return { workspaceId: ws, userId };
  }
  const mk = async (p: { workspaceId: string; userId: string }) => {
    const r = await t.createToken({ ...p, name: "laptop", scope: "read_draft", expiryDays: 90 });
    if (!r.ok) throw new Error(r.reason);
    return r.created;
  };
  const reason = async (p: { workspaceId: string; userId: string }, id: string) => (await t.listTokens(p.workspaceId, p.userId)).find((x) => x.id === id)?.revokedReason;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.ENCRYPTION_KEY ||= randomBytes(32).toString("base64");
    process.env.ENCRYPTION_KEY_VERSION ||= "1";
    pool = (await import("@/lib/db")).getPool();
    t = await import("@/lib/mcp/tokens");
    auth = await import("@/lib/auth");
  }, 60_000);
  afterAll(async () => {
    for (const ws of made) await pool.query("delete from workspaces where id = $1", [ws]);
  });

  it("signOutEverywhere() revokes every live token of the person, with the reason signed_out_everywhere, in the same call that ends the sessions", async () => {
    const p = await person();
    const a = await mk(p);
    const b = await mk(p);
    await pool.query("insert into sessions (workspace_id, user_id, token_hash, expires_at) values ($1, $2, $3, now() + interval '1 day')", [p.workspaceId, p.userId, randomBytes(16).toString("hex")]);
    await auth.signOutEverywhere(p);
    expect((await pool.query("select count(*)::int as n from sessions where user_id = $1", [p.userId])).rows[0].n).toBe(0);
    expect(await t.verifyToken(a.token)).toBeNull();
    expect(await t.verifyToken(b.token)).toBeNull();
    expect(await reason(p, a.id)).toBe("signed_out_everywhere");
  });

  it("signOutEverywhere() leaves another person's token alone, and does not rewrite the time or reason of a token the owner had already revoked", async () => {
    const me = await person();
    const other = await person();
    const gone = await mk(me);
    await t.revokeToken(me.workspaceId, me.userId, gone.id);
    const goneBefore = (await t.listTokens(me.workspaceId, me.userId))[0];
    const theirs = await mk(other);
    await auth.signOutEverywhere(me);
    expect(await t.verifyToken(theirs.token)).not.toBeNull();
    const goneAfter = (await t.listTokens(me.workspaceId, me.userId))[0];
    expect(goneAfter.revokedReason).toBe("owner");
    expect(goneAfter.revokedAt).toEqual(goneBefore.revokedAt);
  });

  it("a password change (the stored hash is different) ends the token on its next check, with the reason password_changed", async () => {
    const p = await person();
    const a = await mk(p);
    expect(await t.verifyToken(a.token)).not.toBeNull();
    await pool.query("update users set password_hash = $2 where id = $1", [p.userId, await auth.hashPassword("another-password-1")]);
    expect(await t.verifyToken(a.token)).toBeNull();
    expect(await reason(p, a.id)).toBe("password_changed");
  });

  it("writing the SAME hash, or changing the display name, leaves the token working (nothing was really changed)", async () => {
    const p = await person();
    const a = await mk(p);
    await pool.query("update users set password_hash = password_hash where id = $1", [p.userId]);
    await pool.query("update users set display_name = 'Daksh' where id = $1", [p.userId]);
    expect(await t.verifyToken(a.token)).not.toBeNull();
    expect(await reason(p, a.id)).toBeNull();
  });

  it("a token made AFTER the password change works (the trigger ends old tokens, not new ones)", async () => {
    const p = await person();
    await pool.query("update users set password_hash = $2 where id = $1", [p.userId, await auth.hashPassword("another-password-2")]);
    const fresh = await mk(p);
    expect(await t.verifyToken(fresh.token)).not.toBeNull();
  });
});
