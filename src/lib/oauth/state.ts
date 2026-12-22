// The round trip's secrets: CSRF `state` and the PKCE verifier (design 3, 4a). Small pure functions; the storing is in state-store.ts.
//
//   state     32 random bytes, base64url (43 characters). X allows up to 500, so this is well inside. Only its SHA-256 is stored.
//   verifier  32 random bytes, base64url = 43 characters, inside RFC 7636's 43-128 and made only of its unreserved characters.
//   challenge BASE64URL(SHA-256(verifier)), method S256. (X wants S256; "plain" is never sent.)
import { createHash, randomBytes } from "node:crypto";

/** A pending connect lives ten minutes and works once. */
export const STATE_TTL_MS = 10 * 60 * 1000;

const b64url = (b: Buffer) => b.toString("base64url");

export function newState(): string {
  return b64url(randomBytes(32));
}

/** What the database holds instead of the state itself, so a copy of the database cannot be replayed. */
export function hashState(state: string): string {
  return createHash("sha256").update(state, "utf8").digest("hex");
}

export function newCodeVerifier(): string {
  return b64url(randomBytes(32));
}

export function codeChallengeS256(verifier: string): string {
  return b64url(createHash("sha256").update(verifier, "ascii").digest());
}

/**
 * A `state` coming back in a URL is attacker-chosen. Anything that is not exactly what newState() makes (base64url, 43 characters)
 * cannot be ours: the callback answers "state" without touching the database.
 */
export function looksLikeState(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}

/** AAD for the encrypted verifier: bound to ITS state row. A verifier copied into another row will not decrypt. */
export const verifierContext = (stateHash: string) => `oauth_state:${stateHash}:verifier`;
