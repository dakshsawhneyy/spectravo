// Dependency audit gate (design 17.4, test 67).
//
//   node scripts/audit-gate.mjs          run `npm audit --omit=dev` and FAIL on any high or critical advisory
//                                        that has no unexpired line in docs/security-exceptions.md
//
// Why a script and not just `npm audit --audit-level=high`: an upstream advisory with no fix yet would turn CI red for
// everybody. An exception is allowed, but it must name the advisory, give a reason and carry an EXPIRY DATE; when the date
// passes, the gate fails again until someone looks. Dev dependencies (--omit=dev) are not part of the shipped app and are not gated.
//
// Fails closed: if npm audit cannot run or its answer cannot be read, the gate FAILS (it never passes on "no information").

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BLOCKING = new Set(["high", "critical"]);

/**
 * Parse the exception table. A line looks like:
 *   | GHSA-xxxx-xxxx-xxxx | package-name | why this is acceptable for now | 2027-01-31 |
 * Returns { entries: [{ id, packageName, reason, expires }], problems: string[] }.
 */
export function parseExceptions(text) {
  const entries = [];
  const problems = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!/^\|\s*GHSA-/i.test(line)) return;
    const cells = line.split("|").slice(1, -1).map((c) => c.trim());
    const [id, packageName, reason, expires] = cells;
    const where = `docs/security-exceptions.md line ${i + 1}`;
    if (cells.length !== 4) return void problems.push(`${where}: expected 4 columns (advisory, package, reason, expiry date)`);
    if (!/^GHSA(-[a-z0-9]{4}){3}$/i.test(id)) problems.push(`${where}: "${id}" is not a GHSA id`);
    if (!reason || reason.length < 10) problems.push(`${where}: give a real reason (at least a sentence)`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expires) || Number.isNaN(Date.parse(`${expires}T00:00:00Z`))) problems.push(`${where}: the expiry must be a date like 2027-01-31`);
    entries.push({ id: id.toUpperCase(), packageName, reason, expires });
  });
  return { entries, problems };
}

/** Every high/critical advisory in an `npm audit --json` answer: [{ id, package, severity, title }]. */
export function blockingAdvisories(audit) {
  const found = new Map();
  for (const [name, v] of Object.entries(audit.vulnerabilities ?? {})) {
    for (const via of v.via ?? []) {
      if (typeof via === "string") continue; // a chain link: the advisory itself is listed under the package it is about
      if (!BLOCKING.has(String(via.severity))) continue;
      const id = (String(via.url ?? "").match(/GHSA(?:-[a-z0-9]{4}){3}/i)?.[0] ?? `npm-advisory-${via.source}`).toUpperCase();
      if (!found.has(id)) found.set(id, { id, package: via.name ?? name, severity: via.severity, title: via.title ?? "" });
    }
  }
  return [...found.values()];
}

/** Decide. `now` is a Date. Returns { ok, failures: string[], notes: string[] }. */
export function evaluate(audit, exceptionsText, now = new Date()) {
  const failures = [];
  const notes = [];
  if (!audit || typeof audit !== "object" || audit.error || !audit.vulnerabilities) {
    return { ok: false, failures: ["npm audit gave no usable answer (fail closed)"], notes };
  }
  const { entries, problems } = parseExceptions(exceptionsText);
  failures.push(...problems);

  const today = now.toISOString().slice(0, 10);
  const limit = new Date(now.getTime() + 90 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const live = new Map();
  for (const e of entries) {
    if (e.expires < today) failures.push(`exception for ${e.id} (${e.packageName}) EXPIRED on ${e.expires}: fix the dependency, or renew it with a new reason`);
    else if (e.expires > limit) failures.push(`exception for ${e.id} (${e.packageName}) expires on ${e.expires}, more than 90 days from now: shorten it`);
    else live.set(e.id, e);
  }

  const advisories = blockingAdvisories(audit);
  for (const a of advisories) {
    if (live.has(a.id)) notes.push(`${a.severity} ${a.id} in ${a.package} is excepted until ${live.get(a.id).expires}`);
    else failures.push(`${a.severity.toUpperCase()} ${a.id} in ${a.package}: ${a.title} (no exception; update the dependency, or add a line to docs/security-exceptions.md)`);
  }
  for (const e of live.values()) if (!advisories.some((a) => a.id === e.id)) notes.push(`exception ${e.id} is no longer needed (not reported any more): remove the line`);
  return { ok: failures.length === 0, failures, notes };
}

function runAudit() {
  const r = spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", ["audit", "--omit=dev", "--json"], {
    cwd: root,
    encoding: "utf8",
    shell: process.platform === "win32",
    maxBuffer: 64 * 1024 * 1024,
  });
  try {
    return JSON.parse(r.stdout);
  } catch {
    return { error: { summary: (r.stderr || r.stdout || "no output").slice(0, 300) } };
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const audit = runAudit();
  const exceptions = readFileSync(path.join(root, "docs", "security-exceptions.md"), "utf8");
  const meta = audit.metadata?.vulnerabilities;
  if (meta) console.log(`npm audit --omit=dev: ${JSON.stringify(meta)}`);
  const { ok, failures, notes } = evaluate(audit, exceptions);
  for (const n of notes) console.log(`note: ${n}`);
  for (const f of failures) console.error(`FAIL: ${f}`);
  console.log(ok ? "audit gate: PASS" : "audit gate: FAIL");
  process.exit(ok ? 0 : 1);
}
