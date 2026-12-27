// Merge one export into the ledger (scope 3.2, 3.4 R4, 4.6). The ledger ONLY GROWS and its flags are STICKY:
//   - a line is never removed (a post missing from a later export is marked goneFromApp, the line stays);
//   - a sticky flag, once true, is never set back to false;
//   - an attempt record never shrinks (tries and path keep the larger one);
//   - a bad outcome (not posted, not seen, missed) never turns into "sent", and a sent one never turns into anything else except "removed by me",
//     unless an incident entry carries an `outcomeChanges` row with a typed reason for exactly that post and change;
//   - an export older than the ledger's own date is refused (a rollback would erase later facts).
// Pure except for the hash. It reads nothing but the export's facts (classify.mjs) and returns a NEW ledger; the script writes it.
import { createHash } from "node:crypto";
import { classifyVariant } from "./classify.mjs";
import { FLAG_FIELDS, LINE_FIELDS, emptyLedger, isDay, isIsoTime, sortLines, validateLedger } from "./ledger-schema.mjs";

export class RecordError extends Error {
  /** @param {string[]} problems */
  constructor(problems) {
    super(problems.join("\n"));
    this.name = "RecordError";
    this.problems = problems;
  }
}

/** A short, stable name for a platform post that is not the post's id (the id itself never enters the file). */
export const refOf = (variantId) => createHash("sha256").update(`spectravo-record:v1:${String(variantId)}`).digest("hex").slice(0, 12);

const GOOD = new Set(["sent", "sent_confirmed_by_me"]);
const BAD = new Set(["not_posted_platform_said_so", "not_seen_may_be_live", "missed"]);

/** Read the parts of an export the record needs, and refuse anything that is not a version-1 Spectravo export. */
export function readExport(doc) {
  const problems = [];
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new RecordError(["the file is not an export (it is not a JSON object)"]);
  if (doc.format !== ["spectravo", "export"].join("-")) problems.push("the file is not a Spectravo export (its format word is wrong)");
  if (doc.version !== 1) problems.push("the export is not version 1: this script does not know it");
  if (!isIsoTime(doc.exportedAt)) problems.push("the export has no valid exportedAt time");
  if (!Array.isArray(doc.posts)) problems.push("the export has no list of posts");
  if (problems.length) throw new RecordError(problems);
  return { exportedAt: doc.exportedAt, posts: doc.posts };
}

/** One entry of the incidents file's `outcomeChanges` that allows exactly this change for this post. */
const allowed = (changes, ref, from, to) => changes.some((c) => c && c.ref === ref && c.from === from && c.to === to && typeof c.reason === "string" && c.reason.trim().length >= 10);

/**
 * @param {any} prev  the ledger now on disk (validated)
 * @param {any} doc  the parsed export
 * @param {{ removedRefs?: string[], outcomeChanges?: any[], unsureEvidenceFrom?: string|null, missedEvidenceFrom?: string|null }} [opts]
 */
export function mergeExport(prev, doc, opts = {}) {
  const prevProblems = validateLedger(prev);
  if (prevProblems.length) throw new RecordError(["the ledger on disk is not valid:", ...prevProblems]);
  const { exportedAt, posts } = readExport(doc);
  const exportDay = exportedAt.slice(0, 10);
  const problems = [];
  const changes = Array.isArray(opts.outcomeChanges) ? opts.outcomeChanges : [];
  const removed = new Set(opts.removedRefs ?? []);

  if (prev.asOf !== null && exportedAt < prev.asOf) throw new RecordError([`this export is older than the ledger (export ${exportedAt.slice(0, 10)}, ledger ${prev.asOf.slice(0, 10)}): an older export could undo later facts, so it is refused`]);

  // 1. what the export holds, one entry per counted platform post
  const incoming = new Map();
  for (const p of posts) {
    for (const v of Array.isArray(p?.variants) ? p.variants : []) {
      let c;
      try {
        c = classifyVariant(v, exportedAt);
      } catch (e) {
        problems.push(e.message);
        continue;
      }
      if (!c) continue;
      const ref = refOf(v.id);
      if (incoming.has(ref)) problems.push("the export lists the same platform post twice");
      incoming.set(ref, c);
    }
  }

  // 2. merge into the lines already there
  const byRef = new Map(prev.lines.map((l) => [l.ref, l]));
  const stats = { added: 0, changed: 0, unchanged: 0, gone: 0, back: 0, removedByMe: 0 };
  const lines = [];
  for (const old of prev.lines) {
    const c = incoming.get(old.ref);
    if (!c) {
      const next = { ...old, goneFromApp: true };
      if (!old.goneFromApp) stats.gone++;
      lines.push(next);
      continue;
    }
    if (c.platform !== old.platform) {
      problems.push(`line ${old.ref}: the platform changed (${old.platform} to ${c.platform}); a post cannot move platform`);
      lines.push(old);
      continue;
    }
    const next = mergeLine(old, c, exportDay, removed.has(old.ref), changes, problems);
    if (old.goneFromApp) stats.back++;
    if (JSON.stringify(next) === JSON.stringify(old)) stats.unchanged++;
    else stats.changed++;
    if (next.outcome === "removed_by_me" && old.outcome !== "removed_by_me") stats.removedByMe++;
    lines.push(next);
  }
  for (const [ref, c] of incoming) {
    if (byRef.has(ref)) continue;
    if (removed.has(ref)) problems.push(`line ${ref}: listed as removed by me, but it is not in the ledger yet`);
    lines.push(newLine(ref, c, exportDay));
    stats.added++;
  }
  for (const ref of removed) if (!byRef.has(ref) && !incoming.has(ref)) problems.push(`the removed-by-me list names a post (${ref}) that is not in the ledger`);

  // 3. the two evidence dates are set by hand once the app change is live, and never moved
  const header = { ...prev, asOf: exportedAt };
  for (const f of ["unsureEvidenceFrom", "missedEvidenceFrom"]) {
    const want = opts[f];
    if (want === undefined || want === null) continue;
    if (!isDay(want)) problems.push(`${f} must be a day (YYYY-MM-DD)`);
    else if (want > exportDay) problems.push(`${f} is after the export's own day`);
    else if (prev[f] !== null && prev[f] !== want) problems.push(`${f} is already ${prev[f]} and is never moved`);
    else header[f] = want;
  }

  if (problems.length) throw new RecordError(problems);
  const ledger = { ...header, lines: sortLines(lines) };
  const after = validateLedger(ledger);
  if (after.length) throw new RecordError(["the new ledger would not be valid (nothing was written):", ...after]);
  return { ledger, stats };
}

function newLine(ref, c, exportDay) {
  return orderLine({
    ref,
    platform: c.platform,
    day: c.day,
    outcome: c.outcome,
    tries: c.tries,
    path: c.path,
    ...c.flags,
    unsureEnding: c.unsureEnding,
    resentBy: c.resentBy,
    doubleCandidate: c.doubleCandidate,
    link: c.link,
    goneFromApp: false,
    firstSeen: exportDay,
    lastSeen: exportDay,
  });
}

function mergeLine(old, c, exportDay, isRemoved, changes, problems) {
  let outcome = c.outcome;
  if (old.outcome === "removed_by_me") outcome = "removed_by_me";
  else if (isRemoved) {
    if (GOOD.has(c.outcome)) outcome = "removed_by_me";
    else problems.push(`line ${old.ref}: listed as removed by me, but it is not a sent post (${c.outcome})`);
  }
  if (outcome !== old.outcome) {
    const turnsGood = BAD.has(old.outcome) && GOOD.has(outcome);
    const leavesGood = GOOD.has(old.outcome) && outcome !== "removed_by_me" && !GOOD.has(outcome);
    if ((turnsGood || leavesGood) && !allowed(changes, old.ref, old.outcome, outcome)) {
      problems.push(`line ${old.ref}: outcome would change from ${old.outcome} to ${outcome}. That is refused unless an incident entry has an outcomeChanges row with ref, from, to and a typed reason (at least 10 characters)`);
    }
  }
  const shrinks = c.tries < old.tries || c.path.length < old.path.length;
  const flags = {};
  for (const f of FLAG_FIELDS) flags[f] = old[f] || c.flags[f];
  const everUnsure = flags.everUnsure;
  const path = shrinks ? old.path : c.path;
  let unsureEnding = c.unsureEnding;
  if (old.unsureEnding === "still_unsure") {
    // "still not sure" describes the PRESENT. A later export that no longer says it (the app's answer was found, or the post went on to something else)
    // closes it: it is never carried over (S-302 F2), or the page would say "Not sure right now: 0" next to "1 still not sure".
    if (unsureEnding === null || unsureEnding === "ended_not_recorded") unsureEnding = foundLiveSince(old, outcome, path) ? "found_live" : "ended_not_recorded";
  } else if (old.unsureEnding !== null && (unsureEnding === null || unsureEnding === "ended_not_recorded")) unsureEnding = old.unsureEnding;
  if (everUnsure && unsureEnding === null) unsureEnding = "ended_not_recorded";
  return orderLine({
    ref: old.ref,
    platform: old.platform,
    day: c.day,
    outcome,
    tries: shrinks ? old.tries : c.tries,
    path,
    ...flags,
    unsureEnding: everUnsure ? unsureEnding : null,
    resentBy: c.resentBy ?? old.resentBy,
    doubleCandidate: old.doubleCandidate ?? c.doubleCandidate,
    link: outcome === "removed_by_me" ? null : c.link ?? old.link,
    goneFromApp: false,
    firstSeen: old.firstSeen,
    lastSeen: exportDay,
  });
}

/**
 * The post was "still unsure" at the last export and has now gone out. Was it found live, or did something else happen? Only "found live" when it went out and no
 * try that failed came AFTER the unsure one (the unsure row is the last row of the old path; the app overwrites it when the resolver finds the post).
 */
function foundLiveSince(old, outcome, path) {
  if (outcome !== "sent" && outcome !== "sent_confirmed_by_me" && outcome !== "removed_by_me") return false;
  const atUnsure = Math.max(0, old.path.length - 1);
  return !path.slice(atUnsure).some((k) => k === "refused" || k === "absent_by_lookup" || k === "looked_not_seen" || k === "maybe_live" || k === "unsure");
}

/** Keys in the fixed order, so the file's text is the same whoever wrote it. */
const orderLine = (l) => Object.fromEntries(LINE_FIELDS.map((k) => [k, l[k]]));

export { emptyLedger };
