// The report card's data checks as a command: `npm run check:record` (and the first part of `npm run check:export`). Everything in src/lib/record/gate.mjs,
// with R4 run along the ledger's whole git history (S-302 F1), plus the second line of the privacy defence (scope 3.5, rule 3c): no raw export anywhere under website/.
import path from "node:path";
import { checkRecord } from "../../src/lib/record/gate.mjs";
import { compileBanned } from "../../src/lib/record/banned.mjs";
import { findRawExports, ledgerHistory, loadRecordFiles, realGit, repoTop } from "./record-files.mjs";

/**
 * `requireHistory`: where the ledger's history cannot be read (not a repository, a shallow clone) R4 cannot run, and a publish must not go ahead as if it had.
 * It defaults to "this is CI" (the CI variable GitHub sets); on a person's own computer a missing history is a warning, never a stop.
 * @returns {{ errors: string[], warnings: string[], notes: string[] }}
 */
export function checkRecordDir(websiteDir, { git = realGit, now = new Date(), requireHistory = Boolean(process.env.CI) } = {}) {
  const dataDir = path.join(websiteDir, "src", "data");
  const files = loadRecordFiles(websiteDir, dataDir);
  const notes = [];
  const extraErrors = [];
  const extraWarnings = [];

  const h = ledgerHistory(dataDir, git);
  let history = null;
  if (!h.available) {
    const why = `R4: the ledger's history cannot be read (${h.reason})`;
    if (requireHistory) extraErrors.push(`${why}. A release must walk the history: check out with the full history (fetch-depth: 0).`);
    else notes.push(`R4 not run: ${h.reason}`);
  } else {
    if (h.shallow) {
      const why = "this clone is shallow, so only part of the ledger's history is here and R4 cannot compare every step";
      if (requireHistory) extraErrors.push(`R4: ${why}. Check out with the full history (actions/checkout: fetch-depth: 0).`);
      else extraWarnings.push(`${why}: run \`git fetch --unshallow\` before a release`);
    }
    extraErrors.push(...h.problems.map((p) => `R4: ${p}`));
    history = h.versions.map((v) => ({ label: `commit ${v.sha.slice(0, 7)}`, ledger: v.ledger }));
    notes.push(`R4 compared along the ledger's history: ${history.length} commit${history.length === 1 ? "" : "s"}, then the file on disk`);
  }

  const { errors, warnings } = checkRecord({ ledger: files.ledger, incidents: files.incidents, tags: files.tags, checks: files.checks, banned: compileBanned(files.banned), history, now });
  errors.push(...extraErrors);
  warnings.push(...extraWarnings);
  try {
    if (repoTop(websiteDir, git)) {
      for (const f of findRawExports(websiteDir, git, { untracked: true, pathspec: "." })) errors.push(`privacy: ${f} looks like a raw Spectravo export (it holds every post text): take it out of the repository now`);
    } else notes.push("privacy search skipped: not inside a git repository");
  } catch (e) {
    warnings.push(`privacy search did not run: ${e.message}`);
  }
  return { errors, warnings, notes };
}
