// Single-operator login for v1 (shared/phase-plan.md, M2 step 1).
//
//   * The FIRST visitor creates the one account (email + password) and its workspace.
//     After that the "create account" form is gone for good: setup refuses to run
//     again. There is no email service, no password reset, no invites.
//   * Passwords are hashed with scrypt (built into Node, no dependency).
//   * A login creates a random session token. The browser keeps the token in an
//     httpOnly cookie; the database keeps only its SHA-256 hash.
//   * Server Actions in Next.js check the Origin header themselves (that is the CSRF
//     protection); the cookie is SameSite=Lax as a second layer.
//
//   * Failed sign-ins are rate limited (signIn below, rules in src/lib/login-limit.ts, S-136).
//
// Not built (on purpose): password reset by email, invites. The compose file binds the app
// to 127.0.0.1; see docs/security.md before exposing it to the internet.
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { cookies, headers } from "next/headers";
import { getPool } from "@/lib/db";
import { clearAfterSuccess, normalizeEmail, reserveLoginAttempt } from "@/lib/login-limit";
import { KNOWN_COOKIE, KNOWN_LENGTH_MS, findKnownBrowser, forgetKnownBrowsers, newKnownToken, replaceKnownBrowser } from "@/lib/known-browser";
import { verifySecondFactor } from "@/lib/two-factor";

export const SESSION_COOKIE = "spectravo_session";
const SESSION_DAYS = 30;
const MIN_PASSWORD_LENGTH = 10;

// ---- passwords -------------------------------------------------------------------------

const SCRYPT = { N: 16384, r: 8, p: 1 };

function scrypt(password: string, salt: Buffer, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, keylen, SCRYPT, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 32);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  // Always do the same amount of work, so "no such user" and "wrong password"
  // take about the same time.
  const parts = (stored ?? "").split("$");
  const valid = parts.length === 6 && parts[0] === "scrypt";
  const salt = Buffer.from(valid ? parts[4] : "AAAAAAAAAAAAAAAAAAAAAA==", "base64");
  const expected = Buffer.from(valid ? parts[5] : "A".repeat(43) + "=", "base64");
  const actual = await scrypt(password, salt, expected.length || 32);
  return valid && actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function checkNewPassword(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Use a password of at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  return null;
}

// ---- setup + login -----------------------------------------------------------------------

export async function hasAnyUser(): Promise<boolean> {
  const r = await getPool().query("select 1 from users limit 1");
  return r.rowCount !== null && r.rowCount > 0;
}

/** Creates the one workspace + user. Throws "already_set_up" if a user exists. */
export async function createFirstUser(
  email: string,
  password: string,
): Promise<{ userId: string; workspaceId: string }> {
  const passwordHash = await hashPassword(password);
  const client = await getPool().connect();
  try {
    await client.query("begin");
    // Two people opening the setup form at the same moment must not both win.
    await client.query("select pg_advisory_xact_lock(hashtext('spectravo-first-user'))");
    const existing = await client.query("select 1 from users limit 1");
    if ((existing.rowCount ?? 0) > 0) throw new Error("already_set_up");
    const ws = await client.query("insert into workspaces (name) values ($1) returning id", ["My workspace"]);
    const workspaceId = ws.rows[0].id as string;
    const u = await client.query(
      "insert into users (workspace_id, email, password_hash) values ($1, $2, $3) returning id",
      [workspaceId, email, passwordHash],
    );
    await client.query("commit");
    return { userId: u.rows[0].id as string, workspaceId };
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function checkLogin(
  email: string,
  password: string,
): Promise<{ userId: string; workspaceId: string; twoFactor: boolean } | null> {
  const r = await getPool().query(
    "select id, workspace_id, password_hash, (totp_secret_enc is not null and totp_enabled_at is not null) as two_factor from users where email = $1",
    [email],
  );
  const row = r.rows[0] as { id: string; workspace_id: string; password_hash: string | null; two_factor: boolean } | undefined;
  const ok = await verifyPassword(password, row?.password_hash ?? null);
  return row && ok ? { userId: row.id, workspaceId: row.workspace_id, twoFactor: row.two_factor } : null;
}

export type SignIn =
  | { kind: "ok"; userId: string; workspaceId: string }
  | { kind: "bad" }
  | { kind: "need_code" }
  | { kind: "bad_code" }
  | { kind: "locked"; retryAfterSeconds: number };

/**
 * The rate-limited sign-in (S-136; the rules are in src/lib/login-limit.ts). Order matters:
 *   1. ask for an attempt: a full bucket refuses BEFORE the password is looked at (a lockout is never a password oracle);
 *   2. check the password (checkLogin does the same scrypt work whether or not the email exists);
 *   3. if the person turned 2FA on: the password alone is not enough. No code typed -> "need_code"; a wrong or used code -> "bad_code".
 *      Both leave the attempt counted as a failure (a guessed password must not be able to try codes for free), so code guessing is
 *      limited by the same three buckets as password guessing;
 *   4. only a complete sign-in clears the failure counts.
 * "bad" is the same answer for "no such email" and "wrong password". ("need_code" is only ever said after a CORRECT password: the one
 * thing it tells a stranger is that a password they already know is right.)
 */
export async function signIn(email: string, password: string, address: string, code = "", knownCookie?: string): Promise<SignIn> {
  const typed = normalizeEmail(email);
  // A valid known-browser cookie FOR THIS EMAIL moves the attempt out of the shared buckets into the browser's own small one (known-browser.ts).
  const known = await findKnownBrowser(knownCookie, typed);
  const slot = await reserveLoginAttempt(typed, address, known);
  if (!slot.ok) return { kind: "locked", retryAfterSeconds: slot.retryAfterSeconds };
  const who = await checkLogin(typed, password);
  if (!who) return { kind: "bad" };
  if (who.twoFactor) {
    if (code.trim() === "") return { kind: "need_code" };
    if (!(await verifySecondFactor(who.userId, who.workspaceId, code))) return { kind: "bad_code" };
  }
  await clearAfterSuccess(slot.ticket);
  return { kind: "ok", userId: who.userId, workspaceId: who.workspaceId };
}

/**
 * "Type your password again" for the settings that guard the account (switching 2FA on or off). Counted in the same buckets as a sign-in,
 * so a hijacked session cannot guess the password here for free. With `code` (switching 2FA OFF) the code is checked in the same
 * attempt and the failure counts are cleared only when both are right, so codes cannot be guessed for free either.
 */
export async function confirmPassword(
  email: string,
  password: string,
  address: string,
  code?: string,
  knownCookie?: string,
): Promise<{ ok: true } | { ok: false; why: "locked" | "wrong_password" | "bad_code" }> {
  // The signed-in owner switching 2FA on/off must not be kept out by a stranger who filled the shared buckets: same known-browser rule as sign-in.
  const known = await findKnownBrowser(knownCookie, normalizeEmail(email));
  const slot = await reserveLoginAttempt(email, address, known);
  if (!slot.ok) return { ok: false, why: "locked" };
  const who = await checkLogin(normalizeEmail(email), password);
  if (!who) return { ok: false, why: "wrong_password" };
  if (code !== undefined && !(await verifySecondFactor(who.userId, who.workspaceId, code))) return { ok: false, why: "bad_code" };
  await clearAfterSuccess(slot.ticket);
  return { ok: true };
}

// ---- sessions ------------------------------------------------------------------------------

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Should the cookie carry the Secure flag? Yes when the app is served over https: APP_BASE_URL says https, or the proxy said so. */
export function cookieIsSecure(env: Record<string, string | undefined>, forwardedProto: string | null): boolean {
  return /^https:\/\//i.test(env.APP_BASE_URL ?? "") || forwardedProto?.split(",")[0]?.trim().toLowerCase() === "https";
}

/** The ABSOLUTE limit: a session never lives longer than this after sign-in, however busy it is. */
export const SESSION_LENGTH_MS = SESSION_DAYS * 24 * 3600 * 1000;

/**
 * The IDLE limit (S-184 item 3): a session that is not used for this many days ends, even if the absolute limit is far away. Every use
 * pushes the end out again (sliding), never beyond the absolute limit. `SESSION_IDLE_DAYS` in .env; a whole number of days from 1 up;
 * anything else (empty, 0, 2.5, text) means the default of 14. A value of 30 or more switches the idle limit off in effect (the absolute
 * limit of 30 days always comes first). PROPOSED default: Daksh decides.
 */
export const DEFAULT_SESSION_IDLE_DAYS = 14;
export function sessionIdleMs(env: Record<string, string | undefined> = process.env): number {
  const raw = env.SESSION_IDLE_DAYS?.trim();
  const days = raw && /^[1-9][0-9]{0,3}$/.test(raw) ? Number(raw) : DEFAULT_SESSION_IDLE_DAYS;
  return days * 24 * 3600 * 1000;
}

/** Where a session's `expires_at` stands when it is used at `now`: `now` plus the idle limit, but never past `createdAt` plus the absolute limit. */
export function slideExpiry(createdAt: Date, now: Date, idleMs: number = sessionIdleMs()): Date {
  return new Date(Math.min(now.getTime() + idleMs, createdAt.getTime() + SESSION_LENGTH_MS));
}

/**
 * Creates a session row and sets the cookie. Call from a Server Action / route handler.
 *
 * Session fixation (S-136): a login ALWAYS mints a brand-new random token. Whatever session cookie the browser sent along
 * (planted by an attacker, or left over from an earlier sign-in) is never "upgraded": its row is deleted in the same transaction
 * that creates the new one, so it stops working the moment the person signs in. Expired rows are swept here too.
 */
export async function startSession(userId: string, workspaceId: string, now: Date = new Date()): Promise<void> {
  const jar = await cookies();
  const presented = jar.get(SESSION_COOKIE)?.value;
  const token = randomBytes(32).toString("base64url");
  // `expires_at` of a session row is its IDLE deadline (it slides on every use, see getCurrentUser); `created_at` + 30 days is the absolute end.
  // The cookie itself carries the absolute end. No new column: created_at already says when the session began.
  const expiresAt = slideExpiry(now, now);
  const absoluteEnd = new Date(now.getTime() + SESSION_LENGTH_MS);
  // The known-browser cookie (src/lib/known-browser.ts) is renewed with every sign-in: the presented one is retired, a new one is stored.
  const knownToken = newKnownToken();
  const knownExpires = new Date(Date.now() + KNOWN_LENGTH_MS);
  const client = await getPool().connect();
  try {
    await client.query("begin");
    await client.query("delete from sessions where expires_at < $2::timestamptz or token_hash = $1", [presented ? sha256(presented) : null, now]);
    await client.query("insert into sessions (workspace_id, user_id, token_hash, expires_at, created_at) values ($1, $2, $3, $4, $5)", [workspaceId, userId, sha256(token), expiresAt, now]);
    await replaceKnownBrowser(client, { userId, workspaceId }, jar.get(KNOWN_COOKIE)?.value, knownToken, knownExpires);
    await client.query("commit");
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  const h = await headers();
  const secure = cookieIsSecure(process.env, h.get("x-forwarded-proto")); // plain http://localhost must keep working for self-hosters
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true, // JavaScript on the page cannot read it (an XSS bug cannot steal the session)
    sameSite: "lax", // not sent on cross-site POSTs; Lax (not Strict) so a link to the app from an alert still arrives signed in
    secure,
    path: "/",
    expires: absoluteEnd,
  });
  // Same flags as the session cookie, on purpose; it outlives the session (90 days) and survives a plain log out.
  jar.set(KNOWN_COOKIE, knownToken, { httpOnly: true, sameSite: "lax", secure, path: "/", expires: knownExpires });
}

/** The known-browser cookie this request carries (a raw value; src/lib/known-browser.ts decides whether it is valid for the typed email). */
export async function presentedKnownCookie(): Promise<string | undefined> {
  return (await cookies()).get(KNOWN_COOKIE)?.value;
}

export type CurrentUser = { userId: string; workspaceId: string; email: string };

/**
 * Who is signed in, and (S-184 item 3) "this session was just used": in ONE statement it checks that the session has not been idle for
 * too long (`expires_at`, the idle deadline) and has not reached the absolute end (`created_at` + 30 days), and moves the idle deadline
 * forward (slideExpiry). A cookie that is missing, unknown or ended matches nothing, so nothing is extended. This runs only when app code
 * asks who is signed in: a request refused by src/proxy.ts (wrong Host, cross-site) never gets here, so it cannot keep a session alive.
 * `now` is a parameter so tests can move the clock; the app always uses the real one.
 */
export async function getCurrentUser(now: Date = new Date()): Promise<CurrentUser | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const r = await getPool().query(
    `update sessions s
        set expires_at = least($3::timestamptz, s.created_at + make_interval(secs => $4::double precision))
       from users u
      where s.token_hash = $1
        and s.expires_at > $2::timestamptz
        and s.created_at + make_interval(secs => $4::double precision) > $2::timestamptz
        and u.workspace_id = s.workspace_id and u.id = s.user_id
  returning u.id as user_id, u.workspace_id, u.email`,
    [sha256(token), now, new Date(now.getTime() + sessionIdleMs()), SESSION_LENGTH_MS / 1000],
  );
  const row = r.rows[0] as { user_id: string; workspace_id: string; email: string } | undefined;
  return row ? { userId: row.user_id, workspaceId: row.workspace_id, email: row.email } : null;
}

/** The SHA-256 of this browser's session cookie, as stored in `sessions.token_hash` (null when there is no cookie). */
export async function currentSessionHash(): Promise<string | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return token ? sha256(token) : null;
}

export async function endSession(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) await getPool().query("delete from sessions where token_hash = $1", [sha256(token)]);
  jar.delete(SESSION_COOKIE);
}

/**
 * "Sign out everywhere" (S-139, S-137 F3): in one transaction EVERY session of this person is deleted (this browser's too), every AI token (S-270) is
 * revoked and every known-browser
 * cookie of this person stops being known (src/lib/known-browser.ts), then both cookies are removed from this browser. After it, every browser
 * has to sign in again with the password (and the 2FA code), and no browser has an exemption from the shared sign-in limits any more.
 */
export async function signOutEverywhere(who: { userId: string; workspaceId: string }): Promise<void> {
  const client = await getPool().connect();
  try {
    await client.query("begin");
    await client.query("delete from sessions where user_id = $1 and workspace_id = $2", [who.userId, who.workspaceId]);
    // S-270: every AI token (MCP) of this person ends with the sessions. Raw SQL on purpose: auth.ts imports nothing from src/lib/mcp (design 2.2, 4.3).
    await client.query("update api_tokens set revoked_at = now(), revoked_reason = 'signed_out_everywhere' where user_id = $1 and workspace_id = $2 and revoked_at is null", [who.userId, who.workspaceId]);
    await forgetKnownBrowsers(who, client);
    await client.query("commit");
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  const jar = await cookies();
  jar.delete(SESSION_COOKIE);
  jar.delete(KNOWN_COOKIE);
}
