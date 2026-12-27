// What each publish attempt in an export means (report card, scope 4.3). Pure: no file, no network, no node module, so the page, the offline
// script and the tests all count the same way. The list of kinds is CLOSED: a code this file does not know becomes kind "review", the line
// becomes a candidate and the build fails until someone adds the code here on purpose (R13).

/** @typedef {"ok"|"refused"|"unsure"|"in_flight"|"absent_by_lookup"|"looked_not_seen"|"maybe_live"|"not_a_try"|"evidence_missed"|"review"} AttemptKind */
/** @typedef {{ number: number, status: string, startedAt?: string|null, finishedAt?: string|null, errorCode?: string|null }} ExportAttemptLike */

/** @type {readonly AttemptKind[]} */
export const ATTEMPT_KINDS = ["ok", "refused", "unsure", "in_flight", "absent_by_lookup", "looked_not_seen", "maybe_live", "not_a_try", "evidence_missed", "review"];

/** The resolver's own limit (src/worker/jobs/resolve-unknown.ts STALE_STARTED_MS): a `started` attempt older than this is unsure, a younger one is still in flight. */
export const STALE_STARTED_MS = 120_000;

/** Codes whose attempt row is a hold or an evidence row: nothing was sent, so they are never counted as a try (N10). */
const HOLD_CODES = new Set(["connection_expired", "login_replaced"]);
/** `login_ended_missed` exists today (src/lib/missed-cause.ts); `missed_by_sweeper` is the proposed M1 row (not built in RC1, kept so the script is ready for it). */
const MISSED_EVIDENCE_CODES = new Set(["login_ended_missed", "missed_by_sweeper"]);
const ABSENT_BY_LOOKUP_CODES = new Set(["not_found_after_unknown", "x_not_seen"]);
const LOOKED_NOT_SEEN_CODES = new Set(["confirmed_absent_by_user"]);
/** LinkedIn's 422 ("may already be live") and X's `duplicate_of_earlier` (no code on main writes it yet). */
const MAYBE_LIVE_CODES = new Set(["unprocessable", "duplicate_of_earlier"]);
/** A platform or provider answered and refused: nothing was posted. */
const REFUSED_CODES = new Set([
  "rate_limited",
  "auth_rejected",
  "empty",
  "too_long",
  "credentials_not_saved",
  "reconnect_needed",
  "access_denied",
  "version_retired",
  "bad_request",
  "no_connection",
  "no_provider",
  "connection_inactive",
  "cannot_decrypt",
  "auth_refreshed_resent",
]);
const REFUSED_PATTERNS = [/^refresh_[a-z0-9_]+$/, /^bluesky_[A-Za-z0-9]+$/, /^http_[0-9]{3}$/];

/** The code written by the one marker change the scope proposes (G1). */
export const FOUND_AFTER_UNKNOWN_CODE = "found_after_unknown";
/** An id the app writes when a person pressed "It is live" (src/lib/check-by-hand.ts). */
export const MANUAL_ID_PREFIX = "manual:";

/** Codes a person's re-send is NOT the usual cause of: the app retries these by itself (src/lib/retry-policy.ts: 429, `refresh_*`, a proven-absent lookup). */
export const isAutomaticRetryCode = (code) => code === "rate_limited" || code === "auth_refreshed_resent" || /^refresh_/.test(code ?? "");

/**
 * @param {ExportAttemptLike} a
 * @param {number} exportedAtMs  the export's own time, to tell a stale `started` attempt from one still in flight
 * @returns {AttemptKind}
 */
export function classifyAttempt(a, exportedAtMs) {
  const code = typeof a.errorCode === "string" ? a.errorCode : null;
  if (a.status === "succeeded") return "ok";
  if (a.status === "unknown") return "unsure";
  if (a.status === "started") {
    const started = Date.parse(a.startedAt ?? "");
    if (!Number.isFinite(started) || !Number.isFinite(exportedAtMs)) return "review";
    return exportedAtMs - started > STALE_STARTED_MS ? "unsure" : "in_flight";
  }
  if (a.status !== "failed") return "review";
  if (code === null) return "review";
  if (HOLD_CODES.has(code)) return "not_a_try";
  if (MISSED_EVIDENCE_CODES.has(code)) return "evidence_missed";
  if (ABSENT_BY_LOOKUP_CODES.has(code)) return "absent_by_lookup";
  if (LOOKED_NOT_SEEN_CODES.has(code)) return "looked_not_seen";
  if (MAYBE_LIVE_CODES.has(code)) return "maybe_live";
  if (REFUSED_CODES.has(code) || REFUSED_PATTERNS.some((re) => re.test(code))) return "refused";
  return "review";
}

/** Kinds that are a real request (a "try"). Holds and Missed evidence rows are not. */
export const countsAsTry = (kind) => kind !== "not_a_try" && kind !== "evidence_missed";
