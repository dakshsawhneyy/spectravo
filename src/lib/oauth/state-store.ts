// The pending-connect table (`oauth_states`): create a state, consume it exactly once, sweep the expired ones (design 2, 3, 4d).
//
// Only the SHA-256 of the state is stored, and the PKCE verifier is encrypted with an AAD bound to that row's hash. Consuming is ONE
// statement, `DELETE ... RETURNING`, scoped to the signed-in workspace AND user AND platform AND unexpired: two deliveries of the same
// callback cannot both win, a callback forged for someone else's session finds no row, and a state made for X cannot be spent on LinkedIn.
import type { Pool, PoolClient } from "pg";
import { decrypt, encrypt } from "@/lib/crypto";
import { STATE_TTL_MS, hashState, newCodeVerifier, newState, verifierContext } from "@/lib/oauth/state";
import type { OAuthPlatform } from "@/db/schema";

type Db = Pick<Pool | PoolClient, "query">;

/** How many unexpired pending connects one person may have per platform; older ones are dropped (a table of abandoned tabs cannot grow). */
export const MAX_PENDING_PER_PLATFORM = 10;

export type NewStateInput = {
  workspaceId: string;
  userId: string;
  platform: OAuthPlatform;
  redirectUri: string;
  purpose: "connect" | "reconnect";
  expectedAccountId: string | null;
  usesPkce: boolean;
  now?: Date;
};

/** Stores a new pending connect. Returns what goes to the platform: the raw state, and the verifier (null without PKCE). */
export async function createState(db: Db, input: NewStateInput): Promise<{ state: string; verifier: string | null }> {
  const state = newState();
  const hash = hashState(state);
  const verifier = input.usesPkce ? newCodeVerifier() : null;
  const enc = verifier ? encrypt(verifier, verifierContext(hash)) : null;
  const now = input.now ?? new Date();
  await db.query("delete from oauth_states where workspace_id = $1 and expires_at <= $2", [input.workspaceId, now]);
  await db.query(
    `delete from oauth_states where id in (
       select id from oauth_states where workspace_id = $1 and user_id = $2 and platform = $3
        order by created_at desc, id offset $4)`,
    [input.workspaceId, input.userId, input.platform, MAX_PENDING_PER_PLATFORM - 1],
  );
  await db.query(
    `insert into oauth_states
       (workspace_id, user_id, platform, state_hash, code_verifier_enc, key_version, redirect_uri, purpose, expected_account_id, created_at, expires_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      input.workspaceId, input.userId, input.platform, hash, enc?.ciphertext ?? null, enc?.keyVersion ?? null, input.redirectUri, input.purpose,
      input.expectedAccountId, now, new Date(now.getTime() + STATE_TTL_MS),
    ],
  );
  return { state, verifier };
}

export type ConsumedState = {
  redirectUri: string;
  purpose: "connect" | "reconnect";
  expectedAccountId: string | null;
  /** Decrypted PKCE verifier, or null for a platform without PKCE. */
  verifier: string | null;
};

/**
 * Atomic single use. Returns null when there is nothing to spend: unknown, expired, already used, made by another user, made for another
 * platform. A verifier that cannot be decrypted (a damaged row) also yields null: the state is gone either way, and nothing is saved.
 */
export async function consumeState(
  db: Db,
  input: { state: string; workspaceId: string; userId: string; platform: OAuthPlatform; now?: Date },
): Promise<ConsumedState | null> {
  const hash = hashState(input.state);
  const r = await db.query(
    `delete from oauth_states
      where state_hash = $1 and workspace_id = $2 and user_id = $3 and platform = $4 and expires_at > $5
      returning redirect_uri, purpose, expected_account_id, code_verifier_enc, key_version`,
    [hash, input.workspaceId, input.userId, input.platform, input.now ?? new Date()],
  );
  const row = r.rows[0] as
    | { redirect_uri: string; purpose: "connect" | "reconnect"; expected_account_id: string | null; code_verifier_enc: string | null; key_version: number | null }
    | undefined;
  if (!row) return null;
  let verifier: string | null = null;
  if (row.code_verifier_enc) {
    try {
      verifier = decrypt(row.code_verifier_enc, row.key_version ?? 1, verifierContext(hash));
    } catch {
      return null;
    }
  }
  return { redirectUri: row.redirect_uri, purpose: row.purpose, expectedAccountId: row.expected_account_id, verifier };
}

/** Worker housekeeping: forget connects that nobody finished. Returns how many rows went. */
export async function sweepExpiredStates(db: Db, now: Date = new Date()): Promise<number> {
  const r = await db.query("delete from oauth_states where expires_at <= $1", [now]);
  return r.rowCount ?? 0;
}
