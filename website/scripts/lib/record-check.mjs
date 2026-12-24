// The report card's data checks as a command: `npm run check:record` (and the first part of `npm run check:export`). Everything in src/lib/record/gate.mjs,
// compared with git HEAD for R4, plus the second line of the privacy defence (scope 3.5, rule 3c): no raw export anywhere under website/.
import path from "node:path";
import { checkRecord } from "../../src/lib/record/gate.mjs";
import { compileBanned } from "../../src/lib/record/banned.mjs";
import { findRawExports, ledgerAtHead, loadRecordFiles, realGit, repoTop } from "./record-files.mjs";

/** @returns {{ errors: string[], warnings: string[], notes: string[] }} */
export function checkRecordDir(websiteDir, { git = realGit, now = new Date() } = {}) {
  const dataDir = path.join(websiteDir, "src", "data");
  const files = loadRecordFiles(websiteDir, dataDir);
  const notes = [];
  let head = null;
  try {
    if (repoTop(websiteDir, git)) head = ledgerAtHead(dataDir, git);
  } catch {
    head = null;
  }
  notes.push(head ? "R4 compared with the ledger in git HEAD" : "R4 not compared: git HEAD has no ledger (new file, not a repository, or a shallow clone)");
  const { errors, warnings } = checkRecord({ ledger: files.ledger, incidents: files.incidents, tags: files.tags, checks: files.checks, banned: compileBanned(files.banned), headLedger: head, now });
  try {
    if (repoTop(websiteDir, git)) {
      for (const f of findRawExports(websiteDir, git, { untracked: true, pathspec: "." })) errors.push(`privacy: ${f} looks like a raw Spectravo export (it holds every post text): take it out of the repository now`);
    } else notes.push("privacy search skipped: not inside a git repository");
  } catch (e) {
    warnings.push(`privacy search did not run: ${e.message}`);
  }
  return { errors, warnings, notes };
}
