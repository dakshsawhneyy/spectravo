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

/** Connect (or reconnect) an account. Returns the connection id. */
export async function saveConnection(input: {
  workspaceId: string;
  userId: string;
  platform: string;
  credentials: Credentials;
}): Promise<string> {
  const { workspaceId, userId, platform, credentials } = input;
  const pool = getPool();
  // Connecting the same account again updates the row (unique per workspace+platform+account).
  const existing = await pool.query(
    "select id from connections where workspace_id = $1 and platform = $2 and external_account_id = $3",
    [workspaceId, platform, credentials.accountId],
  );
  const id: string = existing.rows[0]?.id ?? randomUUID();
  const access = encrypt(credentials.accessToken, ctxAccess(id));
  const refresh = encrypt(credentials.refreshToken, ctxRefresh(id));
  await pool.query(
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
        updated_at = now()`,
    [id, workspaceId, userId, platform, credentials.accountId, credentials.accountLabel, access.ciphertext, refresh.ciphertext, access.keyVersion],
  );
  return id;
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
