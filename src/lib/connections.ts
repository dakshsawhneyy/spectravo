// Reading and writing connected accounts. The ONLY place that encrypts or decrypts
// platform tokens, so the rule "tokens are encrypted at rest and never logged" has
// one home.
//
// Each token is encrypted with AES-256-GCM (src/lib/crypto.ts) and bound to its own
// row and column through the "context" argument: a ciphertext copied into another
// row, or from the access column into the refresh column, will not decrypt.
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { decrypt, encrypt } from "@/lib/crypto";
import { getPool } from "@/lib/db";
import type { Credentials } from "@/providers/types";

const ctxAccess = (id: string) => `connection:${id}:access`;
const ctxRefresh = (id: string) => `connection:${id}:refresh`;

/**
 * Connect (or reconnect) an account. Returns the connection id.
 *
 * Race-safety (review finding M-2): each token is encrypted bound to the row id, so the
 * id we encrypt for MUST be the id the row ends up with. Two simultaneous "Connect"
 * clicks used to each pick a fresh UUID, and the loser's upsert then wrote ciphertext
 * bound to ITS uuid into the WINNER's row: a connection that could never be decrypted.
 * So the whole "look up the id, encrypt, upsert" runs in ONE transaction, serialised per
 * (workspace, platform, account) by a transaction-level advisory lock. (SELECT ... FOR
 * UPDATE cannot do this job: when there is no row yet there is nothing to lock.)
 * The lock is released automatically at commit or rollback.
 */
export type SaveConnectionInput = {
  workspaceId: string;
  userId: string;
  platform: string;
  credentials: Credentials;
  /** M5 (optional; Bluesky passes none). When the ACCESS token stops working (X: 2 h; LinkedIn: same as hardExpiresAt). */
  tokenExpiresAt?: Date | null;
  /** M5: the date after which a PERSON must act (LinkedIn: 60 days). */
  hardExpiresAt?: Date | null;
  /** M5: the scopes the platform granted. */
  scopes?: string | null;
  /** M5: the platform gives no refresh token (LinkedIn): an empty `credentials.refreshToken` is stored as NULL instead of encrypted. */
  refreshTokenOptional?: boolean;
};

export async function saveConnection(input: SaveConnectionInput): Promise<string> {
  const client = await getPool().connect();
  try {
    await client.query("begin");
    const id = await saveConnectionOn(client, input);
    await client.query("commit");
    return id;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * The body of saveConnection, for a caller that already holds a transaction (M5: the OAuth callback saves the connection, binds the
 * pending tabs and resumes paused posts in ONE transaction). The caller owns begin / commit / rollback. Same lock, same checks.
 */
export async function saveConnectionOn(client: PoolClient, input: SaveConnectionInput): Promise<string> {
  const { workspaceId, userId, platform, credentials } = input;
  await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
    `connection:${workspaceId}:${platform}:${credentials.accountId}`,
  ]);
  // Connecting the same account again updates the row (unique per workspace+platform+account).
  const existing = await client.query(
    "select id from connections where workspace_id = $1 and platform = $2 and external_account_id = $3",
    [workspaceId, platform, credentials.accountId],
  );
  const id: string = existing.rows[0]?.id ?? randomUUID();
  const access = encrypt(credentials.accessToken, ctxAccess(id));
  const noRefresh = input.refreshTokenOptional === true && credentials.refreshToken === "";
  const refresh = noRefresh ? null : encrypt(credentials.refreshToken, ctxRefresh(id));
  const saved = await client.query(
    `insert into connections
       (id, workspace_id, user_id, platform, external_account_id, account_label,
        access_token_enc, refresh_token_enc, key_version, status,
        token_expires_at, hard_expires_at, scopes)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'active', $10, $11, $12)
     on conflict (workspace_id, platform, external_account_id) do update set
        account_label = excluded.account_label,
        access_token_enc = excluded.access_token_enc,
        refresh_token_enc = excluded.refresh_token_enc,
        key_version = excluded.key_version,
        status = 'active',
        status_reason = null,
        token_expires_at = excluded.token_expires_at,
        hard_expires_at = excluded.hard_expires_at,
        scopes = excluded.scopes,
        updated_at = now()
     returning id`,
    [
      id, workspaceId, userId, platform, credentials.accountId, credentials.accountLabel, access.ciphertext, refresh?.ciphertext ?? null, access.keyVersion,
      input.tokenExpiresAt ?? null, input.hardExpiresAt ?? null, input.scopes ?? null,
    ],
  );
  // Belt and braces: if anything ever bypassed the lock and the row has another id, the
  // ciphertext we just wrote is bound to the wrong id. Roll back instead of saving it.
  if (saved.rows[0]?.id !== id) {
    throw new Error("connection id changed while saving; nothing was saved. Try connecting again.");
  }
  return id;
}

export type OAuthSaveResult =
  | { ok: true; connectionId: string; reconnected: boolean; boundTabs: number }
  | { ok: false; reason: "wrong_account" | "already_connected" };

/**
 * M5 (design 4d steps 9-10, decision D10): connect X or LinkedIn. ONE connection per platform, on the FIRST connect too, not only on
 * reconnect. In one transaction: take the per-platform lock, look at any existing row for the platform (whatever its status), refuse a
 * different account (`wrong_account`; nothing is changed, the token just obtained is simply not saved), otherwise save the connection
 * (same account = same row = a reconnect), bind M4's pending tabs, and run the caller's `afterSave` (slice A3 resumes paused posts there).
 *
 * The caller does NOT pass an expected account: the rule is re-derived HERE from the database, so a stale or forged `purpose=connect` in
 * a state row cannot create a second row. Last line of defence: the partial unique index `connections_one_per_platform_m5` (two writers
 * that somehow got past the lock: the loser's insert fails on the index and is reported as `already_connected`).
 */
export async function saveOAuthConnection(
  input: SaveConnectionInput & { afterSave?: (client: PoolClient, connectionId: string) => Promise<void> },
): Promise<OAuthSaveResult> {
  const { workspaceId, platform, credentials } = input;
  const client = await getPool().connect();
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`connect-platform:${workspaceId}:${platform}`]);
    const existing = await client.query("select id, external_account_id from connections where workspace_id = $1 and platform = $2", [workspaceId, platform]);
    const rows = existing.rows as Array<{ id: string; external_account_id: string }>;
    const sameAccount = rows.some((r) => r.external_account_id === credentials.accountId);
    if (rows.length > 0 && !sameAccount) {
      await client.query("rollback");
      return { ok: false, reason: "wrong_account" };
    }
    const connectionId = await saveConnectionOn(client, input);
    const boundTabs = await bindPendingTabs(workspaceId, platform, connectionId, client);
    if (input.afterSave) await input.afterSave(client, connectionId);
    await client.query("commit");
    return { ok: true, connectionId, reconnected: sameAccount, boundTabs };
  } catch (err) {
    await client.query("rollback").catch(() => {});
    const e = err as { code?: string; constraint?: string };
    if (e.code === "23505" && e.constraint === "connections_one_per_platform_m5") return { ok: false, reason: "already_connected" };
    throw err;
  } finally {
    client.release();
  }
}

// access and refresh are encrypted in one call each but share ONE key_version column,
// so both must use the same key. encrypt() always uses the current key, and we call it
// twice in the same instant, so they cannot differ.

export type ConnectionRow = {
  id: string;
  workspace_id: string;
  platform: string;
  external_account_id: string;
  account_label: string;
  access_token_enc: string;
  refresh_token_enc: string | null;
  key_version: number;
  status: string;
};

export function credentialsFromRow(row: ConnectionRow, opts: { refreshTokenOptional?: boolean } = {}): Credentials {
  // Bluesky (default): a row without a refresh token is damaged, so this throws exactly as before M5.
  // LinkedIn (refreshTokenOptional): there is none by design; the credentials carry "".
  if (!row.refresh_token_enc && !opts.refreshTokenOptional) throw new Error("This connection has no saved refresh token. Reconnect the account.");
  return {
    accessToken: decrypt(row.access_token_enc, row.key_version, ctxAccess(row.id)),
    refreshToken: row.refresh_token_enc ? decrypt(row.refresh_token_enc, row.key_version, ctxRefresh(row.id)) : "",
    accountId: row.external_account_id,
    accountLabel: row.account_label,
  };
}

/** Save tokens that the platform just renewed. */
export async function saveRenewedCredentials(
  connectionId: string,
  workspaceId: string,
  credentials: Credentials,
): Promise<void> {
  const access = encrypt(credentials.accessToken, ctxAccess(connectionId));
  const refresh = encrypt(credentials.refreshToken, ctxRefresh(connectionId));
  const r = await getPool().query(
    `update connections
        set access_token_enc = $3, refresh_token_enc = $4, key_version = $5,
            account_label = $6, updated_at = now()
      where id = $1 and workspace_id = $2`,
    [connectionId, workspaceId, access.ciphertext, refresh.ciphertext, access.keyVersion, credentials.accountLabel],
  );
  if (r.rowCount !== 1) throw new Error("connection not found while saving renewed credentials");
}

/**
 * Store the result of "Test my connection" (design 8c): plain ✓/✗ lines, nothing else. Every value in `secrets` is cut out of the text
 * first (an echoed token, the Client Secret, the code), at most 10 lines of 300 characters are kept, and the column can never hold more
 * than that. A secret that is shorter than 6 characters is not matched (it would blank ordinary words).
 */
export async function saveLastCheck(
  connectionId: string,
  workspaceId: string,
  lines: Array<{ ok: boolean; text: string }>,
  secrets: string[],
): Promise<void> {
  const cut = (text: string) => {
    let out = String(text);
    for (const s of secrets) if (s.length >= 6) out = out.split(s).join("[hidden]");
    return out.slice(0, 300);
  };
  const clean = lines.slice(0, 10).map((l) => ({ ok: l.ok === true, text: cut(l.text) }));
  await getPool().query("update connections set last_check = $3::jsonb, last_check_at = now(), updated_at = now() where id = $1 and workspace_id = $2", [
    connectionId,
    workspaceId,
    JSON.stringify(clean),
  ]);
}

/** The login stopped working for good: show "reconnect" instead of failing every post. */
export async function markConnectionExpired(connectionId: string, workspaceId: string): Promise<void> {
  await getPool().query(
    "update connections set status = 'expired', updated_at = now() where id = $1 and workspace_id = $2",
    [connectionId, workspaceId],
  );
}

/**
 * Hand a connected account to the drafts that were written before it existed (S-093). A tab saved while the platform was not
 * connected sits in `pending_platform`, so after "Connect Bluesky" the draft would still say "not connected". This is the ONE
 * update m4-design section 1a promised for connecting: it only touches tabs that are still drafts, and it never changes their
 * text, their `included` flag or their `linked` flag. Safe to run again (it finds nothing the second time).
 * Returns how many tabs were bound.
 */
export async function bindPendingTabs(
  workspaceId: string,
  platform: string,
  connectionId: string,
  /** M5: run inside the caller's transaction (the OAuth callback binds the tabs in the same transaction that saves the connection). */
  client: { query: PoolClient["query"] } = getPool(),
): Promise<number> {
  const r = await client.query(
    `update post_variants set connection_id = $1, pending_platform = null
      where workspace_id = $2 and pending_platform = $3 and connection_id is null and status = 'draft'`,
    [connectionId, workspaceId, platform],
  );
  return r.rowCount ?? 0;
}
