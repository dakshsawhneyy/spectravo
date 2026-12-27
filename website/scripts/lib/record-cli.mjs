// `npm run record -- path/to/spectravo-export-YYYY-MM-DD.json`  (scope 3.2): read ONE export file Daksh downloaded, merge it into the ledger, list the posts
// that need an incident entry, and print the exact `git add` line for the data files only.
// What it never does: open the network, read the database or any secret, print a post text, or print the `git add` line while a raw export is anywhere in
// the working tree. Every step that can fail refuses and leaves the ledger as it was.
import fs from "node:fs";
import path from "node:path";
import { ledgerToText } from "../../src/lib/record/ledger-schema.mjs";
import { mergeExport, RecordError } from "../../src/lib/record/merge.mjs";
import { checkRecord } from "../../src/lib/record/gate.mjs";
import { compileBanned } from "../../src/lib/record/banned.mjs";
import { needsWriteUp, outcomeChangesOf, uncoveredLines } from "../../src/lib/record/incidents.mjs";
import { findRawExports, loadRecordFiles, realGit, repoTop } from "./record-files.mjs";

const MAX_EXPORT_BYTES = 200 * 1024 * 1024;
export const USAGE = `usage: npm run record -- <path to the export .json> [--dry-run] [--unsure-evidence-from YYYY-MM-DD] [--missed-evidence-from YYYY-MM-DD]
Download the export (/api/export?format=json while signed in) to a folder OUTSIDE the repository, for example your Downloads folder.`;

function parseArgs(argv) {
  const opts = { file: null, dryRun: false, unsureEvidenceFrom: null, missedEvidenceFrom: null, dataDir: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--unsure-evidence-from") opts.unsureEvidenceFrom = argv[++i] ?? "";
    else if (a === "--missed-evidence-from") opts.missedEvidenceFrom = argv[++i] ?? "";
    else if (a === "--data-dir") opts.dataDir = argv[++i] ?? ""; // for tests: another folder with the four data files
    else if (a.startsWith("--")) throw new Error(`unknown option ${a}`);
    else if (opts.file === null) opts.file = a;
    else throw new Error("only one export file at a time");
  }
  return opts;
}

/**
 * @param {{ argv: string[], websiteDir: string, out?: (s: string) => void, err?: (s: string) => void, git?: import("./record-files.mjs").GitRunner }} input
 * @returns {number} the exit code: 0 done, 1 refused or failed, 2 usage, 3 a raw export is in the working tree
 */
export function runRecord({ argv, websiteDir, out = console.log, err = console.error, git = realGit }) {
  let o;
  try {
    o = parseArgs(argv);
  } catch (e) {
    err(`${e.message}\n${USAGE}`);
    return 2;
  }
  if (!o.file) {
    err(USAGE);
    return 2;
  }
  const dataDir = o.dataDir ? path.resolve(o.dataDir) : path.join(websiteDir, "src", "data");
  const file = path.resolve(o.file);

  // rule 1 (scope 3.5): never read an export that sits inside a git working tree: it could be committed by a careless `git add`
  try {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error("that file does not exist");
    const top = repoTop(path.dirname(file), git);
    if (top) {
      err(`Refused: ${file} is inside a git repository (${top}). An export holds every post text and account name; a careless "git add" would publish it for good.\nMove the file to a folder outside every repository (your Downloads folder) and run this again.`);
      return 1;
    }
    if (fs.statSync(file).size > MAX_EXPORT_BYTES) throw new Error("that file is larger than 200 MB: it is not an export");
  } catch (e) {
    err(`Refused: ${e.message}`);
    return 1;
  }

  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    err("Refused: the file is not valid JSON.");
    return 1;
  }

  let files;
  try {
    files = loadRecordFiles(websiteDir, dataDir);
  } catch (e) {
    err(`Could not read the data files in ${dataDir}: ${e.message}`);
    return 1;
  }

  let merged;
  try {
    merged = mergeExport(files.ledger, doc, {
      removedRefs: files.tags.removedByMe,
      outcomeChanges: outcomeChangesOf(files.incidents),
      unsureEvidenceFrom: o.unsureEvidenceFrom,
      missedEvidenceFrom: o.missedEvidenceFrom,
    });
  } catch (e) {
    if (e instanceof RecordError) {
      err(`Refused, nothing was written:\n - ${e.problems.join("\n - ")}`);
      return 1;
    }
    throw e;
  }

  // every rule except R7 must hold for a ledger the script writes; R7 (a flagged post with no entry yet) is the to-do list this run hands back
  const { errors, warnings } = checkRecord({ ledger: merged.ledger, incidents: files.incidents, tags: files.tags, checks: files.checks, banned: compileBanned(files.banned), headLedger: files.ledger, now: new Date(doc.exportedAt) });
  const hard = errors.filter((e) => !e.startsWith("R7:"));
  if (hard.length) {
    err(`Refused, nothing was written:\n - ${hard.join("\n - ")}`);
    return 1;
  }

  const ledgerPath = path.join(dataDir, "record-ledger.json");
  const text = ledgerToText(merged.ledger);
  const changed = !fs.existsSync(ledgerPath) || fs.readFileSync(ledgerPath, "utf8") !== text;
  const s = merged.stats;
  out(`Export of ${merged.ledger.asOf}: ${merged.ledger.lines.length} platform posts in the ledger.`);
  out(`  ${s.added} new, ${s.changed} changed, ${s.unchanged} unchanged, ${s.gone} no longer in the app (kept), ${s.back} back in the app, ${s.removedByMe} marked removed by me.`);
  for (const w of warnings) out(`  note: ${w}`);
  if (o.dryRun) {
    out("Dry run: nothing was written.");
  } else if (changed) {
    const tmp = `${ledgerPath}.tmp`;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, ledgerPath);
    out(`Wrote ${ledgerPath}`);
  } else {
    out("The ledger is already up to date: nothing to write.");
  }

  const todo = uncoveredLines(merged.ledger, files.incidents);
  if (todo.length) {
    out(`\n${todo.length} post(s) need an entry in src/data/incidents.json before the site will build (every post with a flag is written up, no exception):`);
    for (const l of todo) out(`  ref ${l.ref}  ${l.platform}  ${l.day}  ${l.outcome}  ${flagNames(l)}`);
  }
  const candidates = merged.ledger.lines.filter(needsWriteUp).length;
  out(`\n${candidates} of ${merged.ledger.lines.length} posts carry an event flag in total.`);

  // rule 3b (scope 3.5): the last point before a commit. A raw export anywhere in the working tree, tracked or not, stops here.
  if (o.dryRun) return 0;
  let top;
  try {
    top = repoTop(dataDir, git);
    if (top) {
      const found = findRawExports(top, git);
      if (found.length) {
        err(`\nNOT printing the git add line: ${found.length} file(s) in this working tree look like a raw export:\n - ${found.join("\n - ")}\nMove them out of the repository (and delete the copy in git if it was added), then run the search again.`);
        return 3;
      }
    }
  } catch (e) {
    err(`\nNOT printing the git add line: ${e.message}`);
    return 3;
  }
  // real paths on both sides: Windows may hand out the 8.3 short form (STORMB~1) for one and the long form for the other
  const rel = (f) => (top ? path.relative(fs.realpathSync.native(top), fs.realpathSync.native(path.join(dataDir, f))).split(path.sep).join("/") : f);
  const names = ["record-ledger.json", "record-tags.json", "incidents.json", "checks.json"].filter((f) => fs.existsSync(path.join(dataDir, f)));
  out(top ? `\nNext: read the diff, then commit ONLY the data files (never "git add -A"):\n  git add ${names.map(rel).join(" ")}` : "\n(This folder is not in a git repository, so there is no git add line.)");
  return 0;
}

function flagNames(l) {
  const names = [];
  for (const f of ["everFailed", "everMissed", "everUnsure", "everHeld", "lookedNotSeen", "maybeLive"]) if (l[f]) names.push(f);
  if (l.doubleCandidate) names.push(`doubleCandidate:${l.doubleCandidate}`);
  if (l.path.includes("review")) names.push("unknown-code");
  return names.join(",");
}
