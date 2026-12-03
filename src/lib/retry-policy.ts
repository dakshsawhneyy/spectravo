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
// Hard rule for the third case: the retry REUSES the previous attempt's platform key (see
// `reuseKeyFrom`), so an original request that lands late and the retry collide on the same
// record key instead of making two posts.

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
 * Only after a resolver-proven "absent": the first request may still be in flight on the platform's
 * side (or stuck in a queue) and land late. If the retry used a NEW key, both would be posted. With
 * the SAME key one of them loses (the platform refuses a duplicate record key), the loser becomes
 * `unknown`, and the resolver then finds the one record that exists.
 *
 * After a 429 / renewal failure the platform answered in full and refused, so nothing is in flight
 * and a fresh key is fine.
 */
export function reuseKeyFrom(previous: { errorCode: string | null; platformKey: string | null } | undefined): string | null {
  if (previous && previous.errorCode === RESOLVED_ABSENT_CODE && previous.platformKey) return previous.platformKey;
  return null;
}
