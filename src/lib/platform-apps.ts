// The user's own developer app (X, LinkedIn): Client ID, Client Secret, and the exact callback address registered with them.
//
// THE ONLY FILE that selects or writes `platform_apps` or decrypts `client_secret_enc` (design 16c seam 2, test 59; a lint
// in src/repo-safety/m5-rules.test.ts, rule 59, fails if any other source file does). Everything that needs the keys (the callback, publish,
// "Test my connection", the resolver) gets them through getAppCredentials, so the day a second resolver for platform-managed credentials
// exists (hosted mode, M11) it is added HERE and nowhere else.
//
// The Client Secret is write-only: it is encrypted (AES-256-GCM, crypto.ts) with the AAD
//   platform_app:<workspace_id>:<platform>:client_secret
// a NATURAL key, so it is known before the first insert. A ciphertext copied into another workspace's row, or into another platform's
// row, does not decrypt (test 61e). Nothing in this file logs, returns to a browser, or puts in an error message a secret.
import type { OAuthPlatform } from "@/db/schema";
import { OAUTH_PLATFORMS } from "@/db/schema";
import { decrypt, encrypt } from "@/lib/crypto";
import { getPool } from "@/lib/db";
import { modePolicy } from "@/lib/deployment-mode";
import type { AppCredentials } from "@/providers/types";

export const appSecretContext = (workspaceId: string, platform: string) => `platform_app:${workspaceId}:${platform}:client_secret`;

export function isOAuthPlatform(value: unknown): value is OAuthPlatform {
  return typeof value === "string" && (OAUTH_PLATFORMS as readonly string[]).includes(value);
}

// ---- what the person pasted: local checks only (design 4a step 1: "Check what I pasted") ----------------------------------------

export type KeyProblem = "empty" | "has_space" | "has_quote" | "too_long";

/** No network, no login: only "is this plausibly a key". A pasted value with spaces or quotes is almost always a copy mistake. */
export function checkPastedKey(value: unknown): KeyProblem | null {
  if (typeof value !== "string") return "empty";
  const v = value.trim();
  if (v === "") return "empty";
  if (v.length > 512) return "too_long";
  if (/\s/.test(v)) return "has_space";
  if (/["'`]/.test(v)) return "has_quote";
  return null;
}

// ---- writing ---------------------------------------------------------------------------------------------------------------------

export async function saveAppKeys(input: {
  workspaceId: string;
  platform: OAuthPlatform;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}): Promise<void> {
  const { workspaceId, platform } = input;
  const secret = encrypt(input.clientSecret.trim(), appSecretContext(workspaceId, platform));
  await getPool().query(
    `insert into platform_apps (workspace_id, platform, client_id, client_secret_enc, key_version, redirect_uri, credential_source)
     values ($1, $2, $3, $4, $5, $6, 'user')
     on conflict (workspace_id, platform) do update set
        client_id = excluded.client_id,
        client_secret_enc = excluded.client_secret_enc,
        key_version = excluded.key_version,
        redirect_uri = excluded.redirect_uri,
        updated_at = now()`,
    [workspaceId, platform, input.clientId.trim(), secret.ciphertext, secret.keyVersion, input.redirectUri],
  );
}

/**
 * "I updated the callback address in the platform's portal": the address saved with the keys becomes the current one. Connect stays
 * blocked until the person says so (test 24), because a callback that does not match the registered one fails at the platform.
 */
export async function acknowledgeCallback(workspaceId: string, platform: OAuthPlatform, redirectUri: string): Promise<boolean> {
  const r = await getPool().query("update platform_apps set redirect_uri = $3, updated_at = now() where workspace_id = $1 and platform = $2", [
    workspaceId,
    platform,
    redirectUri,
  ]);
  return r.rowCount === 1;
}

// ---- reading ---------------------------------------------------------------------------------------------------------------------

type Row = { client_id: string; client_secret_enc: string; key_version: number; redirect_uri: string; credential_source: string };

/**
 * The keys of this workspace's app for this platform, decrypted, or null when none are saved. Throws if the secret cannot be decrypted
 * (wrong ENCRYPTION_KEY, or a row copied from elsewhere): the message names the problem, never a secret. The row's `credential_source`
 * must be one this deployment mode allows (self-host: only 'user'); anything else is treated as "no keys".
 */
export async function getAppCredentials(workspaceId: string, platform: OAuthPlatform): Promise<AppCredentials | null> {
  const r = await getPool().query(
    "select client_id, client_secret_enc, key_version, redirect_uri, credential_source from platform_apps where workspace_id = $1 and platform = $2",
    [workspaceId, platform],
  );
  const row = r.rows[0] as Row | undefined;
  if (!row) return null;
  if (!(modePolicy().credentialSources as readonly string[]).includes(row.credential_source)) return null;
  return {
    clientId: row.client_id,
    clientSecret: decrypt(row.client_secret_enc, row.key_version, appSecretContext(workspaceId, platform)),
    redirectUri: row.redirect_uri,
    source: "user",
  };
}

/** What the connect page may show: that keys are saved, the (public) Client ID, and the callback they were saved with. Never the secret, not even its end. */
export async function getAppSummary(workspaceId: string, platform: OAuthPlatform): Promise<{ clientId: string; redirectUri: string } | null> {
  const r = await getPool().query("select client_id, redirect_uri from platform_apps where workspace_id = $1 and platform = $2", [workspaceId, platform]);
  const row = r.rows[0] as { client_id: string; redirect_uri: string } | undefined;
  return row ? { clientId: row.client_id, redirectUri: row.redirect_uri } : null;
}
