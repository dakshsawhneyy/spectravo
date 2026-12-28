// The report card's data checks as a command: `npm run check:record` (and the first part of `npm run check:export`). Everything in src/lib/record/gate.mjs,
// with R4 run along the main line of the ledger's git history, and its outcome rule along every commit that reached HEAD (S-302 F1, S-318 N5, S-320 N6), plus the second line of the privacy defence (scope 3.5, rule 3c): no raw export anywhere under website/.
import path from "node:path";
import { checkRecord } from "../../src/lib/record/gate.mjs";
import { compileBanned } from "../../src/lib/record/banned.mjs";
import { findRawExports, ledgerHistory, loadRecordFiles, realGit, repoTop } from "./record-files.mjs";

/**
 * What the commands (check:record, check:export, and so the build) pass as `requireHistory`. The history is required, unless a person on their own computer
 * sets RECORD_HISTORY_OPTIONAL=1 (a downloaded zip has no history: then R4 is skipped with a warning). When the CI variable is set (any value, GitHub sets it)
 * the opt-out is ignored: a release is never built without the walk.
 */
export function requireHistoryFromEnv(env = process.env) {
  if (env.CI) return true;
  return env.RECORD_HISTORY_OPTIONAL !== "1";
}

/**
 * `requireHistory` (default TRUE, S-309 N2): where the ledger's history cannot be read (not a repository, a shallow clone) R4 cannot run, and a publish must not
 * go ahead as if it had. A caller that does not say anything gets the strict answer; only a command-line wrapper may loosen it, through requireHistoryFromEnv.
 * @returns {{ errors: string[], warnings: string[], notes: string[] }}
 */
export function checkRecordDir(websiteDir, { git = realGit, now = new Date(), requireHistory = true } = {}) {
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
    history = h.versions.map((v) => ({ label: `commit ${v.sha.slice(0, 7)}`, ledger: v.ledger, side: v.side }));
    const mainCount = history.filter((v) => !v.side).length;
    const sideCount = history.length - mainCount;
    notes.push(`R4 compared along the ledger's history: ${mainCount} commit${mainCount === 1 ? "" : "s"}${sideCount ? ` (and read ${sideCount} more on merged branches, for what each post went through)` : ""}, then the file on disk`);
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
