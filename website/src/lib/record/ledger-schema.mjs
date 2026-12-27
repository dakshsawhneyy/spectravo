// The ledger file's shape (scope 3.3 and 3.5 rule 4): a FIXED field list with FIXED value shapes. The writer (merge.mjs) and the page both run this, so a
// field nobody listed, a free-text value, or a link of the wrong shape cannot get into the file, and a hand edit that does is caught at build time.
// Messages name the field and the line number, never the value (a value could be the very text this check exists to keep out).
import { ATTEMPT_KINDS } from "./kinds.mjs";
import { validateLink } from "./links.mjs";

export const LEDGER_VERSION = 1;
export const PLATFORMS = ["bluesky", "linkedin", "x"];
export const OUTCOMES = ["sent", "sent_confirmed_by_me", "not_posted_platform_said_so", "not_seen_may_be_live", "missed", "cancelled", "waiting", "unsure_now", "removed_by_me"];
export const UNSURE_ENDINGS = ["found_live", "proven_absent", "settled_by_me", "still_unsure", "ended_not_recorded"];
export const RESENT_BY = ["me", "me_after_look", "me_after_missed", "auto_or_me"];
export const DOUBLE_CANDIDATES = ["my_look_then_resend", "linkedin_422_then_resend", "lookup_absent_then_retry", "x_duplicate_then_resend"];
export const FLAG_FIELDS = ["everFailed", "everMissed", "everUnsure", "everHeld", "lookedNotSeen", "maybeLive"];
export const HEADER_FIELDS = ["ledgerVersion", "asOf", "unsureEvidenceFrom", "missedEvidenceFrom", "lines"];
export const LINE_FIELDS = ["ref", "platform", "day", "outcome", "tries", "path", ...FLAG_FIELDS, "unsureEnding", "resentBy", "doubleCandidate", "link", "goneFromApp", "firstSeen", "lastSeen"];
export const MAX_PATH = 40;
export const MAX_LINES = 20000;

const safeIso = (s) => {
  try {
    return new Date(s).toISOString();
  } catch {
    return null; // new Date("2026-13-40...") is an Invalid Date, and toISOString throws on it
  }
};
/** A real calendar day written YYYY-MM-DD (no 31 Feb). */
export const isDay = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && safeIso(`${s}T00:00:00.000Z`)?.slice(0, 10) === s;
/** The exact text Date#toISOString writes. */
export const isIsoTime = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(s) && safeIso(s) === s;

const sameKeys = (obj, fields) => {
  const keys = Object.keys(obj);
  return keys.length === fields.length && fields.every((f) => Object.hasOwn(obj, f));
};

/** An empty ledger: what the repository starts with (no post has been recorded). */
export const emptyLedger = () => ({ ledgerVersion: LEDGER_VERSION, asOf: null, unsureEvidenceFrom: null, missedEvidenceFrom: null, lines: [] });

/**
 * @param {unknown} ledger
 * @returns {string[]} problems (empty = valid)
 */
export function validateLedger(ledger) {
  const errors = [];
  if (!ledger || typeof ledger !== "object" || Array.isArray(ledger)) return ["the ledger is not an object"];
  const l = /** @type {any} */ (ledger);
  if (!sameKeys(l, HEADER_FIELDS)) errors.push(`the ledger's top-level fields must be exactly: ${HEADER_FIELDS.join(", ")}`);
  if (l.ledgerVersion !== LEDGER_VERSION) errors.push(`ledgerVersion must be ${LEDGER_VERSION}`);
  if (l.asOf !== null && !isIsoTime(l.asOf)) errors.push("asOf must be an export time written like 2026-12-24T10:00:00.000Z, or null");
  for (const f of ["unsureEvidenceFrom", "missedEvidenceFrom"]) if (l[f] !== null && !isDay(l[f])) errors.push(`${f} must be a day (YYYY-MM-DD) or null`);
  if (!Array.isArray(l.lines)) return [...errors, "lines must be a list"];
  if (l.lines.length > MAX_LINES) errors.push(`more than ${MAX_LINES} lines`);
  if (l.asOf === null && l.lines.length > 0) errors.push("a ledger with lines must have an asOf date (R5): the page shows when the numbers were taken");
  const seen = new Set();
  l.lines.forEach((line, i) => {
    const at = `line ${i + 1}`;
    if (!line || typeof line !== "object" || Array.isArray(line)) {
      errors.push(`${at}: not an object`);
      return;
    }
    if (!sameKeys(line, LINE_FIELDS)) errors.push(`${at}: the fields must be exactly the fixed list (${LINE_FIELDS.length} fields); unknown or missing: ${[...Object.keys(line).filter((k) => !LINE_FIELDS.includes(k)), ...LINE_FIELDS.filter((k) => !Object.hasOwn(line, k))].join(", ")}`);
    if (typeof line.ref !== "string" || !/^[0-9a-f]{12}$/.test(line.ref)) errors.push(`${at}: ref must be 12 lowercase hex characters`);
    else if (seen.has(line.ref)) errors.push(`${at}: ref appears twice`);
    else seen.add(line.ref);
    if (!PLATFORMS.includes(line.platform)) errors.push(`${at}: platform must be one of ${PLATFORMS.join(", ")}`);
    for (const f of ["day", "firstSeen", "lastSeen"]) if (!isDay(line[f])) errors.push(`${at}: ${f} must be a day (YYYY-MM-DD)`);
    if (!OUTCOMES.includes(line.outcome)) errors.push(`${at}: outcome is not in the closed list`);
    if (!Number.isInteger(line.tries) || line.tries < 0 || line.tries > 99) errors.push(`${at}: tries must be a whole number from 0 to 99`);
    if (!Array.isArray(line.path) || line.path.length > MAX_PATH || !line.path.every((k) => ATTEMPT_KINDS.includes(k))) errors.push(`${at}: path must be a list of at most ${MAX_PATH} kinds from the closed list`);
    else if (Number.isInteger(line.tries) && line.tries > line.path.length) errors.push(`${at}: tries is larger than the path`);
    for (const f of [...FLAG_FIELDS, "goneFromApp"]) if (typeof line[f] !== "boolean") errors.push(`${at}: ${f} must be true or false`);
    if (line.unsureEnding !== null && !UNSURE_ENDINGS.includes(line.unsureEnding)) errors.push(`${at}: unsureEnding is not in the closed list`);
    if (line.resentBy !== null && !RESENT_BY.includes(line.resentBy)) errors.push(`${at}: resentBy is not in the closed list`);
    if (line.doubleCandidate !== null && !DOUBLE_CANDIDATES.includes(line.doubleCandidate)) errors.push(`${at}: doubleCandidate is not in the closed list`);
    if (line.everUnsure === true && line.unsureEnding === null) errors.push(`${at}: a post that was unsure must say how it ended (unsureEnding)`);
    if (line.everUnsure === false && line.unsureEnding !== null) errors.push(`${at}: unsureEnding is set but everUnsure is false`);
    // "still not sure" describes the present (S-302 F2): it goes with the outcome "not sure right now" and with nothing else, so the page cannot say both
    if (line.unsureEnding === "still_unsure" && line.outcome !== "unsure_now") errors.push(`${at}: still_unsure only goes with the outcome unsure_now (a post that is no longer unsure has a past ending)`);
    if (line.outcome === "unsure_now" && line.everUnsure === true && line.unsureEnding !== "still_unsure") errors.push(`${at}: outcome unsure_now needs the ending still_unsure`);
    if (line.outcome === "unsure_now" && line.everUnsure !== true) errors.push(`${at}: outcome unsure_now needs everUnsure`);
    if (line.outcome === "missed" && line.everMissed !== true) errors.push(`${at}: outcome missed needs everMissed`);
    if (line.link !== null) {
      if (line.outcome !== "sent" && line.outcome !== "sent_confirmed_by_me") errors.push(`${at}: only a sent post may have a link`);
      else if (typeof line.link !== "string" || !validateLink(line.platform, line.link).ok || validateLink(line.platform, line.link).url !== line.link) errors.push(`${at}: the link is not in the shape of a post address on ${String(line.platform)} (R15)`);
    }
    if (isDay(line.firstSeen) && isDay(line.lastSeen) && line.lastSeen < line.firstSeen) errors.push(`${at}: lastSeen is before firstSeen`);
  });
  return errors;
}

/** The stable order of lines in the file (a diff then shows only what changed): by day, then ref. */
export const sortLines = (lines) => [...lines].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));

/** The file text: two-space JSON with one line per platform post, a final newline. */
export function ledgerToText(ledger) {
  const { lines, ...head } = ledger;
  const h = JSON.stringify(head, null, 2);
  const body = lines.map((x) => `    ${JSON.stringify(x)}`).join(",\n");
  return `${h.slice(0, -2)},\n  "lines": [${lines.length ? `\n${body}\n  ` : ""}]\n}\n`;
}
