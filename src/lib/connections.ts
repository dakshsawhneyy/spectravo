// Reading and writing connected accounts. The ONLY place that encrypts or decrypts
// platform tokens, so the rule "tokens are encrypted at rest and never logged" has
// one home.
//
// Each token is encrypted with AES-256-GCM (src/lib/crypto.ts) and bound to its own
// row and column through the "context" argument: a ciphertext copied into another
// row, or from the access column into the refresh column, will not decrypt.
import { randomUUID } from "node:crypto";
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
export async function saveConnection(input: {
  workspaceId: string;
  userId: string;
  platform: string;
  credentials: Credentials;
}): Promise<string> {
  const { workspaceId, userId, platform, credentials } = input;
  const client = await getPool().connect();
  try {
    await client.query("begin");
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
    const refresh = encrypt(credentials.refreshToken, ctxRefresh(id));
    const saved = await client.query(
      `insert into connections
         (id, workspace_id, user_id, platform, external_account_id, account_label,
          access_token_enc, refresh_token_enc, key_version, status)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'active')
       on conflict (workspace_id, platform, external_account_id) do update set
          account_label = excluded.account_label,
          access_token_enc = excluded.access_token_enc,
          refresh_token_enc = excluded.refresh_token_enc,
          key_version = excluded.key_version,
          status = 'active',
          updated_at = now()
       returning id`,
      [id, workspaceId, userId, platform, credentials.accountId, credentials.accountLabel, access.ciphertext, refresh.ciphertext, access.keyVersion],
    );
    // Belt and braces: if anything ever bypassed the lock and the row has another id, the
    // ciphertext we just wrote is bound to the wrong id. Roll back instead of saving it.
    if (saved.rows[0]?.id !== id) {
      throw new Error("connection id changed while saving; nothing was saved. Try connecting again.");
    }
    await client.query("commit");
    return id;
  } catch (err) {
    await client.query("rollback").catch(() => {});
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

export function credentialsFromRow(row: ConnectionRow): Credentials {
  if (!row.refresh_token_enc) throw new Error("This connection has no saved refresh token. Reconnect the account.");
  return {
    accessToken: decrypt(row.access_token_enc, row.key_version, ctxAccess(row.id)),
    refreshToken: decrypt(row.refresh_token_enc, row.key_version, ctxRefresh(row.id)),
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
export async function bindPendingTabs(workspaceId: string, platform: string, connectionId: string): Promise<number> {
  const r = await getPool().query(
    `update post_variants set connection_id = $1, pending_platform = null
      where workspace_id = $2 and pending_platform = $3 and connection_id is null and status = 'draft'`,
    [connectionId, workspaceId, platform],
  );
  return r.rowCount ?? 0;
}
