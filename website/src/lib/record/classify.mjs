// One platform post of an export -> what the ledger keeps about it (report card, scope 4.1, 4.3, 4.6). Pure and deterministic.
// It reads ONLY: platform, status, ids' prefix, times, the link, and each attempt's number, status and code. It never copies a text, an account name,
// an error sentence or an id: the ledger writer (ledger-schema.mjs) is a second wall, and the planted-text test checks both.
import { classifyAttempt, countsAsTry, isAutomaticRetryCode, FOUND_AFTER_UNKNOWN_CODE, MANUAL_ID_PREFIX } from "./kinds.mjs";
import { validateLink } from "./links.mjs";

/** @typedef {import("./kinds.mjs").AttemptKind} AttemptKind */
/**
 * @typedef {{ everFailed: boolean, everMissed: boolean, everUnsure: boolean, everHeld: boolean, lookedNotSeen: boolean, maybeLive: boolean }} Flags
 * @typedef {{ platform: string, day: string, outcome: string, tries: number, path: AttemptKind[], flags: Flags, unsureEnding: string|null, resentBy: string|null, doubleCandidate: string|null, link: string|null }} Classified
 */

export const PLATFORMS_IN_RECORD = ["bluesky", "linkedin", "x"];
/** A variant in these states is not a platform post yet (a draft, or a tab for a platform with no account). */
const NOT_COUNTED_STATUSES = new Set(["draft"]);
const COUNTED_STATUSES = new Set(["scheduled", "publishing", "published", "failed", "paused", "cancelled", "missed"]);

const dayOf = (iso) => (typeof iso === "string" && /^\d{4}-\d{2}-\d{2}T/.test(iso) && Number.isFinite(Date.parse(iso)) ? new Date(iso).toISOString().slice(0, 10) : null);

/** @returns {boolean} true when this variant is a platform post the record counts */
export function isCounted(v) {
  return !NOT_COUNTED_STATUSES.has(v.status);
}

/**
 * What the "it was unsure" evidence of a post's attempts looks like once the app has overwritten the unsure row (scope 4.6, N2).
 * S-302 F7: decided by the NEWEST row that carries unsure evidence, not by a fixed order (a lookup that found nothing, then a re-send that collided and
 * was found live, is "found live"). A person's "It is live" (a manual id) is the end of the story, so it comes first.
 */
function unsureEndingOf(kinds, codes, isManual) {
  if (kinds[kinds.length - 1] === "unsure") return "still_unsure";
  if (isManual) return "settled_by_me";
  for (let i = kinds.length - 1; i >= 0; i--) {
    if (codes[i] === FOUND_AFTER_UNKNOWN_CODE) return "found_live";
    if (kinds[i] === "looked_not_seen") return "settled_by_me";
    if (kinds[i] === "absent_by_lookup") return "proven_absent";
  }
  return "ended_not_recorded";
}

/** A look, a LinkedIn 422 or a proven-absent lookup FOLLOWED BY a later try: a double post was possible (scope 5.3). */
function doubleCandidateOf(kinds, codes) {
  for (let i = 0; i < kinds.length; i++) {
    let word = null;
    if (kinds[i] === "looked_not_seen") word = "my_look_then_resend";
    else if (kinds[i] === "absent_by_lookup") word = "lookup_absent_then_retry";
    else if (kinds[i] === "maybe_live") word = codes[i] === "duplicate_of_earlier" ? "x_duplicate_then_resend" : "linkedin_422_then_resend";
    if (word && kinds.slice(i + 1).some(countsAsTry)) return word;
  }
  return null;
}

/** Who sent a post that went out on a later try (scope 4.3, rev 2 N5: rule 0, then rule 1). Only for outcome `sent`. */
function resentByOf(kinds, codes, tries) {
  const sendIdx = kinds.lastIndexOf("ok");
  if (sendIdx < 0) return null;
  if (sendIdx > 0 && kinds[sendIdx - 1] === "evidence_missed") return "me_after_missed";
  if (tries < 2) return null;
  let prev = sendIdx - 1;
  while (prev >= 0 && (kinds[prev] === "not_a_try" || kinds[prev] === "evidence_missed")) prev--;
  if (prev < 0) return null;
  const k = kinds[prev];
  if (k === "looked_not_seen") return "me_after_look";
  if (k === "maybe_live") return "me";
  if (k === "refused") return isAutomaticRetryCode(codes[prev]) ? "auto_or_me" : "me";
  return "auto_or_me";
}

/**
 * @param {any} v  one variant of an export (platform, status, platformPostId, link, publishedAt, scheduledAt, retryAt, createdAt, attempts)
 * @param {string} exportedAt  the export's own time
 * @returns {Classified|null}  null = not a counted platform post (a draft)
 */
export function classifyVariant(v, exportedAt) {
  if (!isCounted(v)) return null;
  if (!COUNTED_STATUSES.has(v.status)) throw new Error(`a platform post has a status this record does not know ("${String(v.status).slice(0, 30)}"): update src/lib/record/classify.mjs on purpose`);
  const platform = v.platform;
  if (!PLATFORMS_IN_RECORD.includes(platform)) throw new Error(`a platform post is on "${String(platform).slice(0, 30)}", which is not one of ${PLATFORMS_IN_RECORD.join(", ")}: the record does not cover it (not in v1)`);
  const exportedMs = Date.parse(exportedAt);
  const attempts = [...(Array.isArray(v.attempts) ? v.attempts : [])].sort((a, b) => a.number - b.number);
  const kinds = attempts.map((a) => classifyAttempt(a, exportedMs));
  const codes = attempts.map((a) => (typeof a.errorCode === "string" ? a.errorCode : ""));
  const tries = kinds.filter(countsAsTry).length;
  const isManual = typeof v.platformPostId === "string" && v.platformPostId.startsWith(MANUAL_ID_PREFIX);
  const has = (...ks) => kinds.some((k) => ks.includes(k));

  const flags = {
    everFailed: has("refused", "absent_by_lookup", "looked_not_seen", "maybe_live"),
    everMissed: v.status === "missed" || has("evidence_missed"),
    everUnsure: has("unsure", "absent_by_lookup", "looked_not_seen") || codes.includes(FOUND_AFTER_UNKNOWN_CODE) || isManual,
    everHeld: has("not_a_try"),
    lookedNotSeen: has("looked_not_seen"),
    maybeLive: has("absent_by_lookup", "maybe_live"),
  };

  let outcome;
  if (v.status === "published") outcome = isManual ? "sent_confirmed_by_me" : "sent";
  else if (v.status === "failed") outcome = has("looked_not_seen", "absent_by_lookup", "maybe_live") ? "not_seen_may_be_live" : "not_posted_platform_said_so";
  else if (v.status === "missed") outcome = "missed";
  else if (v.status === "cancelled") outcome = "cancelled";
  else if (v.status === "publishing" && kinds[kinds.length - 1] === "unsure") outcome = "unsure_now";
  else outcome = "waiting";

  const sentOut = outcome === "sent" || outcome === "sent_confirmed_by_me";
  const day = (sentOut ? dayOf(v.publishedAt) : null) ?? dayOf(v.scheduledAt) ?? dayOf(v.retryAt) ?? dayOf(v.createdAt);
  if (!day) throw new Error("a platform post has no usable date (published, scheduled, retry or created)");

  // A link is kept only for a post that went out, and only if it has the shape of a post address on that platform (R15).
  const link = sentOut && v.link ? (validateLink(platform, v.link).ok ? validateLink(platform, v.link).url : null) : null;

  return {
    platform,
    day,
    outcome,
    tries,
    path: kinds,
    flags,
    unsureEnding: flags.everUnsure ? unsureEndingOf(kinds, codes, isManual) : null,
    resentBy: outcome === "sent" ? resentByOf(kinds, codes, tries) : null,
    doubleCandidate: doubleCandidateOf(kinds, codes),
    link,
  };
}
