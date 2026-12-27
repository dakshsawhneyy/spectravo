// The hand-written part of the record: incident entries (scope 6), the hand tags, and the by-hand double-post looks (5.4). Everything here is checked
// at build time, because a person types it. Messages name the field and the entry, never a long value.
import { boxOf, hasLookFlag } from "./summary.mjs";
import { PLATFORMS, isDay } from "./ledger-schema.mjs";

export const SEVERITIES = ["High", "Medium", "Low"];
export const INCIDENT_CLASSES = ["I1", "I2", "I3", "I4", "I5"];
export const CLASS_NAMES = {
  I1: "Spectravo said something false about a post",
  I2: "A double post",
  I3: "A post that did not go out, or may not have",
  I4: "Spectravo or its data was down or lost",
  I5: "The wrong post went out",
};
export const CAUSES = ["platform", "spectravo", "me", "not found"];
export const CAUSE_TEXT = { platform: "the platform", spectravo: "Spectravo", me: "me", "not found": "not found" };
export const STATUSES = ["open", "fixed", "accepted"];
const INCIDENT_FIELDS = ["id", "date", "severity", "class", "cause", "title", "whatHappened", "whatYouWouldHaveSeen", "whatChanged", "status", "evidence", "refs"];
const OPTIONAL_FIELDS = ["recordedAsAutomatic", "outcomeChanges"];
export const REPO_COMMIT_PREFIX = "https://github.com/dakshsawhneyy/spectravo/";

/**
 * Is this address inside Spectravo's own repository? Compared AFTER the address is normalised the way a browser does it (S-302 F6): a plain `startsWith` lets
 * `.../spectravo/../../someone-else/repo` through, and a browser opens `github.com/someone-else/repo`. Encoded dots, slashes and backslashes are refused outright.
 */
export function isRepoHref(href, prefix = REPO_COMMIT_PREFIX) {
  if (typeof href !== "string" || /%2e|%2f|%5c|\\/i.test(href)) return false;
  let url;
  try {
    url = new URL(href);
  } catch {
    return false;
  }
  return url.protocol === "https:" && url.username === "" && url.password === "" && url.href.startsWith(prefix);
}

/** What a hand-typed sentence must never hold: a secret shape, an address, an id, a local host. (Scope 11, item 13 and 14.) */
export const PRIVATE_SHAPES = [
  ["an email address", /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/],
  ["a uuid", /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i],
  ["a bearer token", /\bBearer\s+\S{8,}/i],
  ["a JWT", /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/],
  ["a platform record address", /\bat:\/\/[^\s]+/],
  ["a local address", /\b(?:localhost|127\.0\.0\.1|0\.0\.0\.0|192\.168\.\d+\.\d+)\b/i],
  ["a web address (put it under evidence)", /https?:\/\//i],
  ["a manual id", /\bmanual:/i],
];

const text = (v, max) => typeof v === "string" && v.trim().length > 0 && v.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v);
const rank = { High: 3, Medium: 2, Low: 1 };

/** A ledger line that has to be covered by an incident entry (R7). There is no "not an incident" way out. */
export function needsWriteUp(line) {
  return (
    line.everFailed || line.everMissed || line.everUnsure || line.everHeld || line.lookedNotSeen || line.maybeLive || line.doubleCandidate !== null ||
    !["sent", "sent_confirmed_by_me", "waiting", "cancelled"].includes(line.outcome) || line.path.includes("review")
  );
}

/** The lowest severity an entry may carry for one post (scope 6.1; N9: the "cannot tell" case is Medium unless the entry records it as automatic). */
export function severityFloor(line, entry) {
  const box = boxOf(line);
  if (line.outcome === "unsure_now" || box === "not_seen_may_be_live" || line.unsureEnding === "still_unsure" || line.unsureEnding === "ended_not_recorded" || line.path.includes("review")) return "High";
  if (line.outcome === "not_posted_platform_said_so" || box === "did_not_go_out" || line.everHeld || line.doubleCandidate !== null || hasLookFlag(line)) return "Medium";
  if (["me", "me_after_look", "me_after_missed"].includes(line.resentBy)) return "Medium";
  if (line.resentBy === "auto_or_me" && !(typeof entry.recordedAsAutomatic === "string" && entry.recordedAsAutomatic.trim().length >= 10)) return "Medium";
  return "Low";
}

/** @returns {string[]} problems */
export function validateIncidents(file, ledger) {
  const errors = [];
  if (!file || typeof file !== "object" || Array.isArray(file) || Object.keys(file).join() !== "entries" || !Array.isArray(file.entries)) return ["incidents.json must be { \"entries\": [ ... ] }"];
  const refs = new Map(ledger.lines.map((l) => [l.ref, l]));
  const ids = new Set();
  file.entries.forEach((e, i) => {
    const at = `incident ${i + 1}`;
    if (!e || typeof e !== "object" || Array.isArray(e)) return errors.push(`${at}: not an object`);
    const extra = Object.keys(e).filter((k) => !INCIDENT_FIELDS.includes(k) && !OPTIONAL_FIELDS.includes(k));
    const missing = INCIDENT_FIELDS.filter((k) => !Object.hasOwn(e, k));
    if (extra.length || missing.length) errors.push(`${at}: unknown fields [${extra.join(", ")}], missing fields [${missing.join(", ")}]`);
    if (typeof e.id !== "string" || !/^[a-z0-9][a-z0-9-]{2,39}$/.test(e.id)) errors.push(`${at}: id must be 3 to 40 lowercase letters, digits or dashes`);
    else if (ids.has(e.id)) errors.push(`${at}: id appears twice`);
    else ids.add(e.id);
    if (!isDay(e.date)) errors.push(`${at}: date must be a day (YYYY-MM-DD)`);
    if (!SEVERITIES.includes(e.severity)) errors.push(`${at}: severity must be High, Medium or Low`);
    if (!INCIDENT_CLASSES.includes(e.class)) errors.push(`${at}: class must be I1 to I5`);
    if (!CAUSES.includes(e.cause)) errors.push(`${at}: cause must be platform, spectravo, me or not found`);
    if (!STATUSES.includes(e.status)) errors.push(`${at}: status must be open, fixed or accepted`);
    for (const [f, max] of [["title", 140], ["whatHappened", 1500], ["whatYouWouldHaveSeen", 800], ["whatChanged", 800]]) {
      if (!text(e[f], max)) errors.push(`${at}: ${f} must be text of 1 to ${max} characters`);
      else for (const [name, re] of PRIVATE_SHAPES) if (re.test(e[f])) errors.push(`${at}: ${f} holds ${name}`);
    }
    if (e.recordedAsAutomatic !== undefined && !text(e.recordedAsAutomatic, 300)) errors.push(`${at}: recordedAsAutomatic must be one line of text`);
    if (!Array.isArray(e.evidence) || e.evidence.length < 1 || e.evidence.length > 6) errors.push(`${at}: evidence must be 1 to 6 links (a commit, a note in the repository)`);
    else e.evidence.forEach((ev) => {
      if (!ev || typeof ev !== "object" || !text(ev.label, 100) || typeof ev.href !== "string" || !isRepoHref(ev.href) || /[\s"<>]/.test(ev.href) || ev.href.length > 300) errors.push(`${at}: an evidence link must have a label and an address inside Spectravo's own repository (${REPO_COMMIT_PREFIX}...)`);
    });
    if (!Array.isArray(e.refs) || e.refs.length === 0) errors.push(`${at}: refs must name at least one ledger line`);
    else e.refs.forEach((r) => { if (!refs.has(r)) errors.push(`${at}: a ref is not in the ledger`); });
    if (e.outcomeChanges !== undefined) {
      if (!Array.isArray(e.outcomeChanges)) errors.push(`${at}: outcomeChanges must be a list`);
      else e.outcomeChanges.forEach((c) => { if (!c || typeof c.ref !== "string" || typeof c.from !== "string" || typeof c.to !== "string" || !text(c.reason, 300) || c.reason.trim().length < 10 || !Array.isArray(e.refs) || !e.refs.includes(c.ref)) errors.push(`${at}: an outcomeChanges row needs ref (one of this entry's refs), from, to and a reason of at least 10 characters`); });
    }
    // severity never lower than the facts say (6.1); the page never lowers it by itself
    if (SEVERITIES.includes(e.severity) && Array.isArray(e.refs)) {
      let floor = "Low";
      for (const r of e.refs) { const l = refs.get(r); if (l) { const f = severityFloor(l, e); if (rank[f] > rank[floor]) floor = f; } }
      if (["I1", "I2", "I5"].includes(e.class)) floor = "High";
      if (rank[e.severity] < rank[floor]) errors.push(`${at}: severity ${e.severity} is lower than the facts allow (at least ${floor}; scope 6.1)`);
    }
  });
  return errors;
}

/** Every flagged line that no incident entry names. The build fails on any (R7). */
export function uncoveredLines(ledger, incidents) {
  const covered = new Set(incidents.entries.flatMap((e) => (Array.isArray(e.refs) ? e.refs : [])));
  return ledger.lines.filter((l) => needsWriteUp(l) && !covered.has(l.ref));
}

export function outcomeChangesOf(incidents) {
  return (incidents?.entries ?? []).flatMap((e) => (Array.isArray(e.outcomeChanges) ? e.outcomeChanges : []));
}

// ---- hand tags (record-tags.json) ----
/** @returns {string[]} problems */
export function validateTags(tags, ledger) {
  if (!tags || typeof tags !== "object" || Array.isArray(tags) || Object.keys(tags).sort().join() !== "madeWhileTesting,removedByMe") return ["record-tags.json must be { \"madeWhileTesting\": [...], \"removedByMe\": [...] }"];
  const errors = [];
  const refs = new Map(ledger.lines.map((l) => [l.ref, l]));
  for (const k of ["madeWhileTesting", "removedByMe"]) {
    if (!Array.isArray(tags[k]) || !tags[k].every((r) => typeof r === "string" && /^[0-9a-f]{12}$/.test(r))) errors.push(`${k} must be a list of refs`);
    else if (new Set(tags[k]).size !== tags[k].length) errors.push(`${k} names a ref twice`);
    else for (const r of tags[k]) if (!refs.has(r)) errors.push(`${k} names a post that is not in the ledger`);
  }
  if (Array.isArray(tags.removedByMe)) for (const r of tags.removedByMe) { const l = refs.get(r); if (l && l.outcome !== "removed_by_me") errors.push("removedByMe names a post whose outcome is not removed_by_me: run the record script"); }
  return errors;
}

// ---- by-hand looks for double posts (checks.json) ----
/** @returns {string[]} problems */
export function validateChecks(file, ledger, incidents) {
  if (!file || typeof file !== "object" || Array.isArray(file) || Object.keys(file).join() !== "checks" || !Array.isArray(file.checks)) return ["checks.json must be { \"checks\": [ ... ] }"];
  const errors = [];
  const incidentIds = new Set((incidents?.entries ?? []).map((e) => e.id));
  file.checks.forEach((c, i) => {
    const at = `check ${i + 1}`;
    const fields = ["platform", "date", "method", "windowFrom", "windowTo", "n", "result", "incident"];
    if (!c || typeof c !== "object" || Object.keys(c).sort().join() !== [...fields].sort().join()) return errors.push(`${at}: the fields must be exactly ${fields.join(", ")}`);
    if (!PLATFORMS.includes(c.platform)) errors.push(`${at}: platform`);
    if (c.method !== "by_eye") errors.push(`${at}: method must be by_eye (the Bluesky list audit is not built yet)`);
    for (const f of ["date", "windowFrom", "windowTo"]) if (!isDay(c[f])) errors.push(`${at}: ${f} must be a day`);
    if (isDay(c.windowFrom) && isDay(c.windowTo) && c.windowFrom > c.windowTo) errors.push(`${at}: windowFrom is after windowTo`);
    if (isDay(c.date) && isDay(c.windowTo) && c.date < c.windowTo) errors.push(`${at}: the look cannot be dated before the window it covers`);
    if (!Number.isInteger(c.n) || c.n < 0) errors.push(`${at}: n must be a whole number`);
    else if (PLATFORMS.includes(c.platform)) {
      const inWindow = ledger.lines.filter((l) => l.platform === c.platform && isDay(c.windowFrom) && isDay(c.windowTo) && l.day >= c.windowFrom && l.day <= c.windowTo).length;
      if (c.n > inWindow) errors.push(`${at}: n (${c.n}) is more than the ${inWindow} posts the ledger has on that platform in that window: a look cannot cover posts nobody recorded`);
    }
    if (c.result !== "none_found" && c.result !== "found") errors.push(`${at}: result must be none_found or found`);
    if (c.result === "found" && !incidentIds.has(c.incident)) errors.push(`${at}: a double post found needs the id of its incident entry`);
    if (c.result === "none_found" && c.incident !== null) errors.push(`${at}: none_found has no incident`);
  });
  return errors;
}

/** The newest look per platform (by date, then by position), or null.
 * @returns {Record<string, any>} */
export function latestChecks(file) {
  const out = Object.fromEntries(PLATFORMS.map((p) => [p, null]));
  for (const c of file.checks) if (out[c.platform] === null || c.date >= out[c.platform].date) out[c.platform] = c;
  return out;
}
