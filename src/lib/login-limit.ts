// Login rate limiting (S-136, M8 checklist item "cap failed login attempts per account/IP with a lockout window").
//
// The rule, in plain words
//   Every sign-in attempt is counted in THREE buckets before the password is looked at:
//     pair     this email typed from this address        cap  5 per 15 minutes   (the owner's own typos live here)
//     account  this email typed from anywhere            cap 20 per 15 minutes   (a spread-out guesser is stopped here)
//     ip       this address, whatever email it types     cap 30 per 15 minutes   (a guesser trying many emails is stopped here)
//   A bucket that is full refuses the attempt (the password is NOT checked, so a lockout cannot be used to test passwords) and says
//   when it will have room again. A refused attempt is not counted, so hammering a locked login does not make the lock longer.
//   A correct password clears that email's pair and account buckets (a typo streak ends with the right password) and takes back
//   its own place in the ip bucket.
//   A browser that holds a valid known-browser cookie for the typed email is counted in a fourth bucket of its own instead (known, cap 10 per 15
//   minutes) and the three shared ones are neither looked at nor filled for it.
//
// Why three shared buckets, and what changes with and without a proxy (S-137 F1)
//   WITH a proxy you control (TRUSTED_PROXY_HOPS=1 or more) every visitor has his own address. Someone typing the owner's email from another
//   address fills THEIR pair bucket (5) and, only if 20 wrong tries come from many addresses together, the "account" bucket. The owner, from his
//   usual address, keeps his own 5 tries as long as the account bucket has room.
//   WITHOUT a proxy (the default) every request has the same address, "unknown". Then "pair" is simply "this email, typed by ANYBODY, cap 5":
//   a stranger who sends 5 wrong guesses at the owner's email (one every 3 minutes is enough) refuses the owner's next sign-in, right password or not,
//   and 30 wrong guesses at any emails refuse every new sign-in (the ip bucket is then a global brake). The owner does NOT keep 5 tries of his own.
//   The way out for the owner's own browser is the known-browser cookie (src/lib/known-browser.ts): a browser that signed in before is counted in
//   its own small bucket (10 per 15 minutes, `known`) and is not refused by the three shared ones. A browser that never signed in (a new device, a
//   cleared cookie jar) has no such cookie and CAN be kept out by a stranger for as long as the stranger keeps sending guesses; the lock ends by itself
//   15 minutes after the last counted attempt, or sooner with the command in docs/security.md ("Recovery from a lockout").
//   The honest limit with a proxy too: an attacker who sends 20 failures per 15 minutes from many addresses keeps "account" full and so refuses a
//   NEW sign-in from a browser without the cookie (a signed-in browser keeps working).
//
// No user enumeration
//   The buckets are keyed by what was TYPED, whether or not such an account exists, so "unknown email" and "wrong password" run
//   the same way, fill the same buckets and get the same refusal at the same attempt. Nothing here reads the users table.
//
// State survives a restart: it is rows in login_attempts (src/db/schema.ts), not a Map in memory.
//
// Concurrency: the check and the insert of one attempt happen under a Postgres advisory lock per bucket key, so 50 parallel guesses
// cannot all see "4 used, 1 left". Locks are taken in sorted order (no deadlocks between two attempts that share keys).
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { getPool } from "@/lib/db";
import type { KnownBrowser } from "@/lib/known-browser";

export const LOGIN_LIMITS = {
  windowMinutes: 15,
  pair: 5,
  account: 20,
  ip: 30,
  /** A browser that holds a valid known-browser cookie (src/lib/known-browser.ts): its own bucket, keyed by that cookie. */
  known: 10,
} as const;

export type LoginBucket = "pair" | "account" | "ip" | "known";
/** The three SHARED buckets every attempt without a known-browser cookie is counted in. */
export const LOGIN_BUCKETS: readonly LoginBucket[] = ["pair", "account", "ip"];

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** What was typed, normalised: trimmed, lower-case, cut at 320 characters (an email can be no longer). */
export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase().slice(0, 320);
}

export function bucketKeys(email: string, address: string): Record<"pair" | "account" | "ip", string> {
  const e = normalizeEmail(email);
  return {
    pair: sha256(`pair\n${e}\n${address}`),
    account: sha256(`account\n${e}`),
    ip: sha256(`ip\n${address}`),
  };
}

/** The key of a known browser's own bucket: derived from the hash of its cookie, so it is the same on every attempt of that browser and nobody else's. */
export const knownBucketKey = (k: KnownBrowser): string => sha256(`known\n${k.tokenHash}`);

// ---- the client address ------------------------------------------------------------------------------------------------

/** Number of reverse proxies in front of the app that you control (0 = none, the default). Read from TRUSTED_PROXY_HOPS. */
export function trustedProxyHops(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.TRUSTED_PROXY_HOPS ?? "0");
  return Number.isInteger(n) && n >= 0 && n <= 5 ? n : 0;
}

/** One v6 address -> its first 64 bits (a home network hands out a whole /64, so one machine can change the rest at will). */
function normalizeAddress(raw: string): string | null {
  let a = raw.trim();
  if (a.startsWith("[") && a.endsWith("]")) a = a.slice(1, -1);
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(a);
  if (mapped) a = mapped[1];
  const kind = isIP(a);
  if (kind === 4) return a;
  if (kind !== 6) return null;
  // expand "::" so the first four groups can be read
  const [head, tail = ""] = a.split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups = a.includes("::") ? [...h, ...Array(8 - h.length - t.length).fill("0"), ...t] : h;
  return `${groups
    .slice(0, 4)
    .map((g) => g.toLowerCase().replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}

/**
 * The first time a request arrives with fewer X-Forwarded-For entries than TRUSTED_PROXY_HOPS says there should be, say so once (S-137 F5).
 * WHEN THIS CAN FIRE (S-141 R1): Next.js's own server writes `x-forwarded-for = <the connecting socket's address>` into a request that has no such
 * header (node_modules/next/dist/server/base-server.js, `req.headers['x-forwarded-for'] ??= ...remoteAddress`) before the app sees it. So a request
 * always has at least ONE entry, and with TRUSTED_PROXY_HOPS=1 "fewer entries than hops" can never happen: a proxy that forgets the header makes every
 * visitor count under the proxy's own socket address, and nothing is logged. The warning therefore exists only for TRUSTED_PROXY_HOPS of 2 or more.
 * src/lib/login-limit-texts.test.ts pins that Next line, so a Next upgrade that changes it fails a test and this paragraph gets re-read.
 */
let warnedFewEntries = false;
export function resetProxyWarning(): void {
  warnedFewEntries = false;
}
function warnOnceFewEntries(hops: number): void {
  if (warnedFewEntries) return;
  warnedFewEntries = true;
  // A fixed sentence and the configured number: never a header value, never an address.
  console.warn(
    `login-limit: TRUSTED_PROXY_HOPS is ${hops} but a visitor arrived with fewer X-Forwarded-For entries than that. Such visitors share the address "unknown", so the per-address limits do not work for them. Check that the reverse proxy adds X-Forwarded-For and that the app is not reachable except through it.`,
  );
}

/**
 * Which address a request counts against.
 *
 * The X-Forwarded-For header is written by whoever sent the request: Next.js only fills it in when it is absent, so a client can
 * send any value it likes. It is therefore IGNORED unless the operator says how many reverse proxies stand in front of the app
 * (TRUSTED_PROXY_HOPS=n). With n >= 1 the address is the n-th entry from the RIGHT: the one the nearest trusted proxy appended
 * (everything to its left was claimed by the client or an earlier hop and is not believed). With n = 0 there is no way to know the
 * peer, so every request shares one address ("unknown"): the ip bucket then works as a global brake on failed sign-ins.
 */
export function clientAddress(h: { get(name: string): string | null }, hops: number = trustedProxyHops()): string {
  if (hops < 1) return "unknown";
  const entries = (h.get("x-forwarded-for") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (entries.length < hops) {
    warnOnceFewEntries(hops);
    return "unknown";
  }
  return normalizeAddress(entries[entries.length - hops]) ?? "unknown";
}

// ---- the buckets ---------------------------------------------------------------------------------------------------------

export type Ticket = { ids: string[]; email: string; address: string; /** set when the attempt was counted in a known browser's own bucket */ knownKey?: string };
export type Reservation = { ok: true; ticket: Ticket } | { ok: false; retryAfterSeconds: number };

const WINDOW = `${LOGIN_LIMITS.windowMinutes} minutes`;

/**
 * Asks for one attempt. Either the attempt is let through (and counted, as a failure until proven otherwise) or it is refused with the number
 * of seconds until the fullest bucket has room.
 *   * Without `known`: counted in the three shared buckets (pair, account, ip); the fullest one decides.
 *   * With `known` (a valid known-browser cookie for this email, src/lib/known-browser.ts): counted ONLY in that browser's own bucket.
 *     The shared buckets are neither looked at nor filled, so strangers filling them cannot refuse this browser.
 */
export async function reserveLoginAttempt(email: string, address: string, known?: KnownBrowser | null): Promise<Reservation> {
  const keys = bucketKeys(email, address);
  const plan: { bucket: LoginBucket; key: string }[] = known ? [{ bucket: "known", key: knownBucketKey(known) }] : LOGIN_BUCKETS.map((b) => ({ bucket: b, key: keys[b as "pair" | "account" | "ip"] }));
  const client = await getPool().connect();
  try {
    await client.query("begin");
    for (const lockKey of plan.map((p) => `${p.bucket}:${p.key}`).sort()) {
      await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`spectravo-login:${lockKey}`]);
    }
    // Housekeeping: nothing older than an hour is ever looked at again (the window is 15 minutes).
    await client.query("delete from login_attempts where at < now() - interval '1 hour'");

    let wait = 0;
    for (const { bucket: b, key } of plan) {
      const cap = LOGIN_LIMITS[b];
      const r = await client.query(
        `select greatest(0, ceil(extract(epoch from (at + interval '${WINDOW}' - now()))))::int as seconds
           from login_attempts
          where bucket = $1 and key_hash = $2 and at > now() - interval '${WINDOW}'
          order by at asc`,
        [b, key],
      );
      // n rows in the window, cap allowed: room again when the (n - cap + 1)-th oldest has left the window.
      if (r.rowCount !== null && r.rowCount >= cap) wait = Math.max(wait, Number(r.rows[r.rowCount - cap].seconds));
    }
    if (wait > 0) {
      await client.query("commit");
      return { ok: false, retryAfterSeconds: Math.max(1, wait) };
    }
    const ids: string[] = [];
    for (const { bucket: b, key } of plan) {
      const ins = await client.query("insert into login_attempts (bucket, key_hash) values ($1, $2) returning id", [b, key]);
      ids.push(ins.rows[0].id as string);
    }
    await client.query("commit");
    return { ok: true, ticket: { ids, email: normalizeEmail(email), address, ...(known ? { knownKey: knownBucketKey(known) } : {}) } };
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * The password was right: this email's pair and account failures are forgotten, and the attempt gives its place back (in the ip bucket, or in the
 * known browser's own bucket, whose earlier failures are forgotten too).
 */
export async function clearAfterSuccess(ticket: Ticket): Promise<void> {
  const keys = bucketKeys(ticket.email, ticket.address);
  await getPool().query(
    `delete from login_attempts
      where (bucket = 'pair' and key_hash = $1)
         or (bucket = 'account' and key_hash = $2)
         or (bucket = 'known' and key_hash = $4)
         or id = any($3::uuid[])`,
    [keys.pair, keys.account, ticket.ids, ticket.knownKey ?? null],
  );
}

/** "about 7 minutes": whole minutes, rounded up, never "0 minutes". */
export function waitMinutes(retryAfterSeconds: number): number {
  return Math.min(LOGIN_LIMITS.windowMinutes, Math.max(1, Math.ceil(retryAfterSeconds / 60)));
}
