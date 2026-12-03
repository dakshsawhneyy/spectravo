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
// MAX_ATTEMPTS = 1 turns every automatic retry off. (N2 in decisions.md says "no auto-retry in
// v1" for 429; the M3 brief asks for it. Kept behind this one constant until the Orchestrator
// confirms: see m3-design.md section 0.)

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
