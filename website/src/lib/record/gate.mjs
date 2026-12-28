// Every build-time rule of the report card in one place (scope 3.4): the page's build, `npm test` and `npm run check:record` all call this, so a rule
// cannot be checked in one place and forgotten in another. Pure: the caller loads the files (and, for R4, the ledger as it is in git HEAD).
import { validateLedger, FLAG_FIELDS } from "./ledger-schema.mjs";
import { summarize, sumProblems } from "./summary.mjs";
import { findBanned, stringsIn } from "./banned.mjs";
import { outcomeChangesOf, uncoveredLines, validateChecks, validateIncidents, validateTags } from "./incidents.mjs";

/** Daksh's floor (scope Q9, recommended answer): the page may not be linked from the home page or the trust card below this. */
export const RECORD_FLOOR = { sent: 30, days: 14 };
/** A page older than this at build time raises a warning for the person building it (never shown to a visitor). */
export const STALE_DAYS = 14;
const DAY_MS = 86_400_000;
const GOOD = new Set(["sent", "sent_confirmed_by_me"]);
const BAD = new Set(["not_posted_platform_said_so", "not_seen_may_be_live", "missed"]);

/** R11: has the ledger reached the floor? `days` counts from the first recorded day to the day of the export. */
export function floorStatus(ledger, floor = RECORD_FLOOR) {
  const s = summarize(ledger);
  const sent = s.boxes.sent;
  const days = s.recordStart && ledger.asOf ? Math.floor((Date.parse(`${ledger.asOf.slice(0, 10)}T00:00:00Z`) - Date.parse(`${s.recordStart}T00:00:00Z`)) / DAY_MS) : 0;
  return { sent, days, needSent: floor.sent, needDays: floor.days, met: sent >= floor.sent && days >= floor.days };
}

/**
 * @param {{ ledger: any, incidents: any, tags: any, checks: any, banned: any, headLedger?: any|null, history?: { label: string, ledger: any }[]|null, now?: Date }} input
 *   `history` = every earlier version of the ledger, oldest first (S-302 F1); `headLedger` = just one earlier copy (the older, weaker form).
 * @returns {{ errors: string[], warnings: string[] }}
 */
export function checkRecord({ ledger, incidents, tags, checks, banned, headLedger = null, history = null, now = new Date() }) {
  const errors = [];
  const warnings = [];
  const schema = validateLedger(ledger);
  if (schema.length) return { errors: schema.map((e) => `ledger: ${e}`), warnings };

  // R5: the date the numbers were taken is always there, not in the future, and a stale one is flagged to whoever builds
  if (ledger.asOf !== null) {
    const age = (now.getTime() - Date.parse(ledger.asOf)) / DAY_MS;
    if (age < -1) errors.push("ledger: asOf is in the future");
    else if (age > STALE_DAYS) warnings.push(`the ledger is ${Math.floor(age)} days old (limit ${STALE_DAYS}): run a fresh export before the next release (scope 7)`);
  }
  // R6: the boxes add up
  for (const p of sumProblems(summarize(ledger))) errors.push(`R6: ${p}`);
  // R13: an attempt code the closed list does not know
  for (const l of ledger.lines) if (l.path.includes("review")) errors.push(`R13: post ${l.ref} has an attempt code the record does not know (kind "review"): add it to src/lib/record/kinds.mjs on purpose`);
  // the hand files
  for (const e of validateIncidents(incidents, ledger)) errors.push(`incidents: ${e}`);
  for (const e of validateTags(tags, ledger)) errors.push(`tags: ${e}`);
  for (const e of validateChecks(checks, ledger, incidents)) errors.push(`checks: ${e}`);
  // R7: every flagged post is written up; no way out
  if (incidents && Array.isArray(incidents.entries)) for (const l of uncoveredLines(ledger, incidents)) errors.push(`R7: post ${l.ref} (${l.platform}, ${l.day}, ${l.outcome}) has an event flag and no incident entry names it`);
  // R8: banned claims in the hand-written words
  if (incidents && Array.isArray(incidents.entries) && banned) {
    for (const [i, e] of incidents.entries.entries()) for (const s of stringsIn({ ...e, evidence: undefined, refs: undefined, outcomeChanges: undefined })) for (const h of findBanned(s, banned)) errors.push(`R8: incident ${i + 1} says "${h.said}" (${h.id}): ${h.why}`);
  }
  // R4: the ledger only grows. Every MAIN-LINE version in the history is compared with the next one, and the newest with the file on disk: an edit that was
  // committed is still compared with the commit before it (comparing only with git HEAD checks nothing once the edit IS git HEAD).
  // A version marked `side` (S-318 N5) is a commit from a merged branch, or one pushed off the first-parent line: it is not a neighbour of anything (a branch's
  // own commits are not a rollback), it only adds to what the outcome walk remembers.
  const all = history ?? (headLedger ? [{ label: "git HEAD", ledger: headLedger }] : []);
  const steps = all.filter((v) => !v.side);
  const changes = outcomeChangesOf(incidents);
  steps.forEach((step, i) => {
    const next = steps[i + 1] ?? { label: "the file on disk", ledger };
    for (const p of growProblems(step.ledger, next.ledger, changes, step.label)) errors.push(history ? `${p} [${step.label} -> ${next.label}]` : p);
  });
  // S-313 N4: and the OUTCOME is judged along the whole walk, not only between neighbours (refused -> cancelled -> sent passes every neighbouring step).
  for (const p of outcomeWalkProblems([...all, { label: "the file on disk", ledger }], changes)) errors.push(history ? `${p.text} [${p.from} -> ${p.to}]` : p.text);
  return { errors, warnings };
}

/**
 * What R4 needs from ONE version of the ledger, and nothing more (S-309 N1). A version in the git history was valid under the rules of its day; the current
 * full schema (validateLedger) may be stricter, and a commit cannot be changed, so judging an old version by today's rules would turn every later schema
 * change into a deploy that stays red until history is rewritten. R4 compares ref, platform, firstSeen, flags, outcome, tries, the attempt path,
 * doubleCandidate, asOf and the two evidence days. A field an older version never had counts as "not set" (a flag: false; doubleCandidate: null).
 * The file on disk is still held to the FULL schema, by checkRecord, before R4 runs. Messages name a field and a line number, never a value.
 * @returns {string[]} what makes this version impossible to compare (empty = comparable)
 */
export function comparableProblems(ledger) {
  if (!ledger || typeof ledger !== "object" || Array.isArray(ledger)) return ["it is not an object"];
  const problems = [];
  if (ledger.asOf != null && typeof ledger.asOf !== "string") problems.push("asOf is not text");
  for (const f of ["unsureEvidenceFrom", "missedEvidenceFrom"]) if (ledger[f] != null && typeof ledger[f] !== "string") problems.push(`${f} is not text`);
  if (!Array.isArray(ledger.lines)) return [...problems, "lines is not a list"];
  ledger.lines.forEach((l, i) => {
    const at = `line ${i + 1}`;
    if (!l || typeof l !== "object" || Array.isArray(l)) {
      problems.push(`${at} is not an object`);
      return;
    }
    for (const f of ["ref", "platform", "firstSeen", "outcome"]) if (typeof l[f] !== "string" || !l[f]) problems.push(`${at}: ${f} is missing`);
    if (!Number.isInteger(l.tries) || l.tries < 0) problems.push(`${at}: tries is not a whole number`);
    if (!Array.isArray(l.path)) problems.push(`${at}: path is not a list`);
    if (l.doubleCandidate != null && typeof l.doubleCandidate !== "string") problems.push(`${at}: doubleCandidate is not text`);
    for (const f of FLAG_FIELDS) if (l[f] != null && typeof l[f] !== "boolean") problems.push(`${at}: ${f} is not true or false`);
  });
  return problems;
}

/**
 * R4 against an earlier copy of the ledger: every ref stays, flags stay true, records do not shrink, outcomes follow the rules.
 * `before` is judged on the R4 fields only (comparableProblems), never on the current schema (S-309 N1). `after` is the next version: when it is itself an
 * older version in the history, it is reported on its own turn as a `before`, so here it is only guarded against a shape that would crash the comparison.
 */
export function growProblems(before, after, changes = [], was = "git HEAD") {
  const problems = [];
  const bad = comparableProblems(before);
  if (bad.length) return [`R4: the ledger in ${was} has no usable shape for the comparison (${bad.slice(0, 3).join("; ")}), so it cannot be compared`];
  if (comparableProblems(after).length) return [];
  const now = new Map(after.lines.map((l) => [l.ref, l]));
  if (after.lines.length < before.lines.length) problems.push(`R4: the ledger has ${after.lines.length} lines, ${was} has ${before.lines.length}`);
  if (before.asOf != null && (after.asOf == null || after.asOf < before.asOf)) problems.push("R4: asOf went back in time");
  for (const f of ["unsureEvidenceFrom", "missedEvidenceFrom"]) if (before[f] != null && (after[f] ?? null) !== before[f]) problems.push(`R4: ${f} was ${before[f]} in ${was} and is never moved`);
  for (const b of before.lines) {
    const a = now.get(b.ref);
    if (!a) {
      problems.push(`R4: post ${b.ref} is in ${was} and gone from the ledger (a delete, or a swap for a new line)`);
      continue;
    }
    if (a.platform !== b.platform) problems.push(`R4: post ${b.ref} changed platform`);
    if (a.firstSeen !== b.firstSeen) problems.push(`R4: post ${b.ref} changed firstSeen`);
    for (const f of FLAG_FIELDS) if (b[f] && !a[f]) problems.push(`R4: post ${b.ref}: ${f} was true and is now false (flags are sticky)`);
    if (a.tries < b.tries || a.path.length < b.path.length) problems.push(`R4: post ${b.ref}: its attempt record shrank`);
    if ((b.doubleCandidate ?? null) !== null && (a.doubleCandidate ?? null) !== b.doubleCandidate) problems.push(`R4: post ${b.ref}: doubleCandidate was set and was changed`);
    if (b.outcome !== a.outcome) {
      const turnsGood = BAD.has(b.outcome) && GOOD.has(a.outcome);
      const leavesGood = GOOD.has(b.outcome) && a.outcome !== "removed_by_me" && !GOOD.has(a.outcome);
      const typed = changes.some((c) => c && c.ref === b.ref && c.from === b.outcome && c.to === a.outcome && typeof c.reason === "string" && c.reason.trim().length >= 10);
      if ((turnsGood || leavesGood) && !typed) problems.push(`R4: post ${b.ref}: outcome changed from ${b.outcome} to ${a.outcome} with no typed reason in an incident entry`);
      if (b.outcome === "removed_by_me") problems.push(`R4: post ${b.ref}: a removed post came back`);
    }
  }
  return problems;
}

/**
 * R4, the outcome rule along the whole history (S-313 N4, S-318 N5). growProblems sees two neighbouring versions, so a failure could become a success in two
 * commits: refused -> cancelled (allowed on its own) -> sent (allowed on its own). Here each post carries the failures it ever had along the walk (a failure outcome
 * in any earlier version, also the ones before a cancel), and a step that arrives at a good outcome from something that is neither good nor a failure needs the
 * same typed reason a direct step needs: a row from one of those failures to this outcome. (A step straight from a failure to a good outcome is growProblems'
 * own finding; a step out of removed_by_me is its "a removed post came back".) A version R4 cannot read is skipped here: growProblems reports it on its own turn.
 * Older versions are read on the R4 fields only, as in growProblems (S-309 N1).
 *
 * The walk is a list in which every commit comes after the commits it was built on. A version with `side: true` is a commit that reached main only through a
 * merged branch, or off the first-parent line (S-318 N5): it adds the failures it holds to the post's memory and nothing else (it is judged where the branch joins
 * the main line, never on its own). Two more cases need the reason, because the main line then reaches a good outcome knowing a failure it never saw as a step:
 * the post's first main-line version is already good, and the main line says good while a merged branch brings in a failure it had not seen before.
 * @param {{ label: string, ledger: any, side?: boolean }[]} versions oldest first (ancestors first), the file on disk last
 * @returns {{ text: string, from: string, to: string }[]}
 */
export function outcomeWalkProblems(versions, changes = []) {
  const problems = [];
  /** the failures each post ever had, in any version walked so far (side versions included) */
  const memory = new Map();
  /** the failures a merged branch brought in since the last main-line version */
  const fromBranches = new Set();
  /** where each post stood in the last main-line version that held it */
  const last = new Map();
  for (const v of versions) {
    if (comparableProblems(v.ledger).length) continue;
    if (v.side) {
      for (const l of v.ledger.lines) {
        const failures = memory.get(l.ref) ?? [];
        if (BAD.has(l.outcome) && !failures.includes(l.outcome)) {
          memory.set(l.ref, [...failures, l.outcome]);
          fromBranches.add(l.ref);
        }
      }
      continue;
    }
    for (const l of v.ledger.lines) {
      const was = last.get(l.ref);
      const failures = memory.get(l.ref) ?? [];
      const inBetween = was && !BAD.has(was.outcome) && !GOOD.has(was.outcome) && was.outcome !== "removed_by_me";
      const throughBranch = failures.length && GOOD.has(l.outcome) && (!was || (GOOD.has(was.outcome) && fromBranches.has(l.ref)));
      if (failures.length && GOOD.has(l.outcome) && (inBetween || throughBranch)) {
        const typed = failures.some((f) => changes.some((c) => c && c.ref === l.ref && c.from === f && c.to === l.outcome && typeof c.reason === "string" && c.reason.trim().length >= 10));
        if (!typed) problems.push({ text: `R4: post ${l.ref}: outcome went from ${failures[0]} to ${l.outcome}, through ${inBetween ? was.outcome : "a merged branch"}, with no typed reason in an incident entry`, from: was?.label ?? "a merged branch", to: v.label });
      }
      if (BAD.has(l.outcome) && !failures.includes(l.outcome)) memory.set(l.ref, [...failures, l.outcome]);
      last.set(l.ref, { outcome: l.outcome, label: v.label });
    }
    fromBranches.clear();
  }
  return problems;
}
