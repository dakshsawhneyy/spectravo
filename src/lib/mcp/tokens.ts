// AI tokens for /api/mcp (S-270 A2; work/builder/mcp-design.md 2.2, 2.3). A token is `spv_` + 32 random bytes in base64url, shown to the owner ONCE
// when it is made; the database keeps only its SHA-256 (the token is 256 random bits, so a fast hash is right: a copy of the database cannot be used
// to call the route). Tokens are never deleted, only revoked, so the call log always has a token to point at.
//
// This file takes no session and no cookie and never imports a Server Action (the import-boundary rule of design 4.3): the caller (src/app/mcp-actions.ts)
// has already checked the session, the password and the 2FA code. It never logs and never puts a token into an error.
import { createHash, randomBytes } from "node:crypto";
import { getPool } from "@/lib/db";
import { MCP_MAX_LIVE_TOKENS, type Queryable } from "@/lib/mcp/limits";

export const TOKEN_PREFIX = "spv_";
/** `spv_` + 43 base64url characters (32 bytes without padding). */
export const TOKEN_LENGTH = 47;
const TOKEN_SHAPE = /^spv_[A-Za-z0-9_-]{43}$/;

export const EXPIRY_CHOICES_DAYS = [30, 90, 365] as const;
export const DEFAULT_EXPIRY_DAYS = 90;
export const TOKEN_SCOPES = ["read", "read_draft"] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];

export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");
export const looksLikeToken = (s: string): boolean => TOKEN_SHAPE.test(s);

/** A fresh token with the two values that may be stored: its hash and the first 8 characters (for the list). The plain token is returned to the caller once. */
export function newToken(): { token: string; hash: string; prefix: string } {
  const token = TOKEN_PREFIX + randomBytes(32).toString("base64url");
  return { token, hash: hashToken(token), prefix: token.slice(0, 8) };
}

/**
 * The token out of an Authorization header value, or null. Exactly `Bearer <token>` (scheme in any case, ONE space), and the token must have the
 * token's shape: a header with a suffix, two values, another scheme or a wrong length is not a token and never reaches the database.
 */
export function parseBearer(header: string | null): string | null {
  if (header === null) return null;
  const m = /^bearer ([^ ]*)$/i.exec(header);
  if (!m) return null;
  return looksLikeToken(m[1]) ? m[1] : null;
}

// Control characters, line breaks and the characters that change the direction of text: a name is shown on screen as plain text, and an owner who
// pastes one of these by accident (or a page that fills the field) must not be able to reorder the line it sits in.
const BAD_NAME_CHARS = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
/** The owner's label, trimmed, 1 to 80 characters, no control or direction characters; null when it is not acceptable. */
export function normalizeTokenName(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.trim();
  if (name.length < 1 || [...name].length > 80) return null;
  if (BAD_NAME_CHARS.test(name)) return null;
  return name;
}

export type CreateInput = { workspaceId: string; userId: string; name: string; scope: string; expiryDays: number };
export type Created = { id: string; token: string; prefix: string; name: string; scope: TokenScope; expiresAt: Date };
export type CreateResult = { ok: true; created: Created } | { ok: false; reason: "bad_name" | "bad_scope" | "bad_expiry" | "too_many" | "no_user" };

/**
 * Makes a token. The caller has already confirmed the password (and the 2FA code when it is on). One transaction: the person's user row is locked
 * (`for no key update`), the live tokens are counted, then the row is inserted, so two parallel creations cannot make a sixth.
 */
export async function createToken(input: CreateInput, pool = getPool()): Promise<CreateResult> {
  const name = normalizeTokenName(input.name);
  if (name === null) return { ok: false, reason: "bad_name" };
  if (!(TOKEN_SCOPES as readonly string[]).includes(input.scope)) return { ok: false, reason: "bad_scope" };
  if (!(EXPIRY_CHOICES_DAYS as readonly number[]).includes(input.expiryDays)) return { ok: false, reason: "bad_expiry" };
  const t = newToken();
  const client = await pool.connect();
  try {
    await client.query("begin");
    const who = await client.query("select 1 from users where id = $1 and workspace_id = $2 for no key update", [input.userId, input.workspaceId]);
    if (who.rowCount === 0) {
      await client.query("rollback");
      return { ok: false, reason: "no_user" };
    }
    const live = await client.query("select count(*)::int as n from api_tokens where workspace_id = $1 and user_id = $2 and revoked_at is null and expires_at > now()", [input.workspaceId, input.userId]);
    if (Number(live.rows[0].n) >= MCP_MAX_LIVE_TOKENS) {
      await client.query("rollback");
      return { ok: false, reason: "too_many" };
    }
    const ins = await client.query(
      `insert into api_tokens (workspace_id, user_id, name, token_hash, prefix, scope, expires_at)
       values ($1, $2, $3, $4, $5, $6, now() + make_interval(days => $7::int)) returning id, expires_at`,
      [input.workspaceId, input.userId, name, t.hash, t.prefix, input.scope, input.expiryDays],
    );
    await client.query("commit");
    const row = ins.rows[0] as { id: string; expires_at: Date };
    return { ok: true, created: { id: row.id, token: t.token, prefix: t.prefix, name, scope: input.scope as TokenScope, expiresAt: row.expires_at } };
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export type TokenRow = {
  id: string;
  name: string;
  prefix: string;
  scope: TokenScope;
  state: "live" | "expired" | "revoked";
  revokedReason: string | null;
  createdAt: Date;
  expiresAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
};

/** The person's tokens, newest first. Explicit columns: the hash is never selected, so no caller can show it. */
export async function listTokens(workspaceId: string, userId: string, db: Queryable = getPool()): Promise<TokenRow[]> {
  const r = await db.query(
    `select id, name, prefix, scope, created_at, expires_at, last_used_at, revoked_at, revoked_reason,
            case when revoked_at is not null then 'revoked' when expires_at <= now() then 'expired' else 'live' end as state
       from api_tokens where workspace_id = $1 and user_id = $2 order by created_at desc, id`,
    [workspaceId, userId],
  );
  return r.rows.map((x) => ({
    id: x.id as string,
    name: x.name as string,
    prefix: x.prefix as string,
    scope: x.scope as TokenScope,
    state: x.state as TokenRow["state"],
    revokedReason: (x.revoked_reason as string | null) ?? null,
    createdAt: x.created_at as Date,
    expiresAt: x.expires_at as Date,
    lastUsedAt: (x.last_used_at as Date | null) ?? null,
    revokedAt: (x.revoked_at as Date | null) ?? null,
  }));
}

/** Revokes one live token of this person (reason `owner`). True when a live token was ended. Needs no password: it only ever removes access. */
export async function revokeToken(workspaceId: string, userId: string, id: string, db: Queryable = getPool()): Promise<boolean> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return false; // a typed or forged id that is no uuid: nothing to revoke, no database error
  const r = await db.query(
    "update api_tokens set revoked_at = now(), revoked_reason = 'owner' where id = $1 and workspace_id = $2 and user_id = $3 and revoked_at is null returning id",
    [id, workspaceId, userId],
  );
  return r.rows.length > 0;
}

/** Revokes every live token of this person (reason `owner`). Returns how many it ended. */
export async function revokeAllTokens(workspaceId: string, userId: string, db: Queryable = getPool()): Promise<number> {
  const r = await db.query("update api_tokens set revoked_at = now(), revoked_reason = 'owner' where workspace_id = $1 and user_id = $2 and revoked_at is null returning id", [workspaceId, userId]);
  return r.rows.length;
}

export type VerifiedToken = { id: string; workspaceId: string; userId: string; scope: TokenScope };

/**
 * The one lookup of a request: the token, if it exists, is not revoked and has not expired. No cache, so a revoke takes effect on the very next call.
 * Unknown, revoked, expired and malformed all give the same answer (null): nothing says which one it was.
 */
export async function verifyToken(raw: string, db: Queryable = getPool()): Promise<VerifiedToken | null> {
  if (!looksLikeToken(raw)) return null;
  const r = await db.query("select id, workspace_id, user_id, scope from api_tokens where token_hash = $1 and revoked_at is null and expires_at > now()", [hashToken(raw)]);
  const row = r.rows[0] as { id: string; workspace_id: string; user_id: string; scope: TokenScope } | undefined;
  return row ? { id: row.id, workspaceId: row.workspace_id, userId: row.user_id, scope: row.scope } : null;
}
