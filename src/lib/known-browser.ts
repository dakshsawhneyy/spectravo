// "Known browser" cookie (S-139, the fix for S-137 F1).
//
// The problem it solves: the sign-in limits (src/lib/login-limit.ts) are SHARED buckets. Without a proxy in front of the app every request has
// the same address, so a stranger who sends a handful of wrong guesses fills the "pair" bucket of the owner's email, and the owner's RIGHT password
// is then refused too. A lockout that anybody can trigger for free is a way to keep the owner out.
//
// The rule (the OWASP "device cookie" pattern):
//   * After every successful sign-in the browser is handed a second random cookie, `spectravo_known` (32 random bytes). The database keeps only
//     its SHA-256 (known_browsers.token_hash), like the session token: a copy of the database cannot be turned into a cookie.
//   * A sign-in attempt that carries a VALID known-browser cookie FOR THE EMAIL IT TYPES is counted in its own small bucket (LOGIN_LIMITS.known
//     per 15 minutes, keyed by that cookie) and is NOT refused by the shared pair/account/ip buckets. A stranger cannot fill that bucket: he
//     does not have the cookie, and the cookie is HttpOnly.
//   * It is not a login. It does not skip the password and it does not skip the 2FA code. It only chooses which bucket counts the attempt.
//   * A cookie that is expired, unknown, or belongs to another email is simply ignored: the attempt is counted in the shared buckets as usual.
//   * It ends when: the person uses "sign out everywhere" (every row of the user is deleted), the password hash changes (a database trigger,
//     migration 0007, so a hand-made reset ends them too), 90 days pass, or the browser's cookie is cleared. Ordinary "log out" keeps it (the
//     browser is still the owner's browser).
//   * Every successful sign-in swaps the presented cookie for a fresh one (rotation), so a copy of an old cookie stops working at the next sign-in.
//
// What it does NOT do: protect a browser that never signed in (a new device, a cleared cookie jar): that one still shares the buckets, and can
// be kept out by the stranger. The way back is in docs/security.md ("Recovery from a lockout").
import { createHash, randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import { getPool } from "@/lib/db";

export const KNOWN_COOKIE = "spectravo_known";
export const KNOWN_DAYS = 90;
export const KNOWN_LENGTH_MS = KNOWN_DAYS * 24 * 3600 * 1000;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export type KnownBrowser = { tokenHash: string };

export const newKnownToken = () => randomBytes(32).toString("base64url");

/** The valid known-browser row for this cookie value AND this typed (normalised) email, or null. Unknown, expired and other-person's cookies are null. */
export async function findKnownBrowser(token: string | undefined | null, email: string): Promise<KnownBrowser | null> {
  if (!token || token.length > 200) return null;
  const tokenHash = sha256(token);
  const r = await getPool().query(
    `select 1
       from known_browsers k
       join users u on u.workspace_id = k.workspace_id and u.id = k.user_id
      where k.token_hash = $1 and k.expires_at > now() and u.email = $2`,
    [tokenHash, email],
  );
  return r.rowCount === 1 ? { tokenHash } : null;
}

/** Inside the caller's transaction: forget expired rows and the presented cookie's row, store the new one. */
export async function replaceKnownBrowser(client: PoolClient, who: { userId: string; workspaceId: string }, presented: string | undefined, token: string, expiresAt: Date): Promise<void> {
  await client.query("delete from known_browsers where expires_at < now() or token_hash = $1", [presented ? sha256(presented) : null]);
  await client.query("insert into known_browsers (workspace_id, user_id, token_hash, expires_at) values ($1, $2, $3, $4)", [who.workspaceId, who.userId, sha256(token), expiresAt]);
}

/** Every known-browser cookie of this person stops working. Inside the caller's transaction when a client is given. */
export async function forgetKnownBrowsers(who: { userId: string; workspaceId: string }, client?: Pick<PoolClient, "query">): Promise<void> {
  await (client ?? getPool()).query("delete from known_browsers where user_id = $1 and workspace_id = $2", [who.userId, who.workspaceId]);
}
