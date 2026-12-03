// Which failures are retried, how often, and how long to wait. One file, so it can be read
// (and switched off) in one place.
//
// The rule (shared/decisions.md N2 + work/builder/m3-design.md, section 5):
//   * Only a failure that is PROVEN not posted may be retried: a provider `failed` outcome with
//     retryable=true (Bluesky: 429 rate limit; "could not renew the login right now"), or an
//     `unknown` attempt that the resolver then proved absent (grace period passed, platform says
//     "no such record").
//   * An `unknown` attempt is NEVER re-sent: it is looked up with getStatus() first.
//   * Invalid content, rejected logins, missing connections are `retryable: false`: retrying
//     cannot help and would only repeat the same refusal.
//
// decisions.md "N2 AMENDED" (Daksh, 3 Dec) names exactly three retried cases: 429, the
// `refresh_*` token-renewal family, and an `unknown` that the resolver proved absent.
// MAX_ATTEMPTS = 1 turns every automatic retry off.
//
// Hard rule: every later attempt REUSES the platform key of the attempt before it, i.e. the
// first attempt's key (see `reuseKeyFrom`), so an original request that lands late and any
// retry collide on the same record key instead of making two posts.

/** Total tries per variant, the first one included. */
export const MAX_ATTEMPTS = 4;

/** Wait after attempt 1, 2, 3 failed. */
export const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000] as const;

/** Milliseconds to wait before the attempt after `attemptNumber`, or null = no more tries. */
export function retryDelayMs(attemptNumber: number, maxAttempts: number = MAX_ATTEMPTS): number | null {
  if (attemptNumber >= maxAttempts) return null;
  return RETRY_DELAYS_MS[Math.min(attemptNumber, RETRY_DELAYS_MS.length) - 1] ?? null;
}

/** Resolver-proven "it never reached the platform" is as safe to retry as any other proven failure. */
export const RESOLVED_ABSENT_CODE = "not_found_after_unknown";

/**
 * Which platform key should the next attempt send? `null` = choose a fresh one.
 *
 * The key is STICKY: every later attempt for a post sends the key the first attempt chose
 * (decisions.md "N2 AMENDED"). Each attempt copies the key of the one before it, so the chain
 * holds across any failure in between.
 *
 * Why: an attempt that looked lost (timeout, then "proven absent") may still be in flight on the
 * platform's side (or stuck in a queue) and land late. If a retry used a NEW key, both would be
 * posted. With the SAME key one of them loses (the platform refuses a duplicate record key), the
 * loser becomes `unknown`, and the resolver then finds the one record that exists.
 *
 * It must hold even when a 429 / renewal failure sits between the "proven absent" attempt and the
 * next one: that attempt got a full answer, but the ORIGINAL request is still unaccounted for.
 * (A key whose attempt was refused outright is harmless to send again: nothing is stored under it.)
 *
 * Side effect, benign: the record key is a TID (a timestamp), so after a long 429 chain it can be
 * up to ~21 minutes older than the post it creates (1 + 5 + 15 minutes of backoff).
 *
 * Only a previous attempt that never saved a key (none, or a platform without keys) yields `null`.
 */
export function reuseKeyFrom(previous: { platformKey: string | null } | undefined): string | null {
  return previous?.platformKey ? previous.platformKey : null;
}
