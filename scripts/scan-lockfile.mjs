// Scans EVERY committed version of EVERY package-lock.json, at any depth, e.g. website/package-lock.json (S-092 R3, R3a).
//
// Why a separate script: gitleaks' own built-in config (the one `useDefault = true` extends) ignores files by NAME, and
// package-lock.json is on that list. So `gitleaks git` never looks inside a lockfile, however our .gitleaks.toml is written. A
// lockfile does leak: a registry token ends up in a `resolved` URL when someone's .npmrc holds one.
//
// This script gets round the name rule instead of switching off the built-in list: it finds every path called package-lock.json
// anywhere in the history (the root one, website/package-lock.json, any future one; every branch, merges included, deleted files
// included), writes each distinct version of each to a temporary folder under a name gitleaks does not skip (the name starts with the
// path, so a finding says which lockfile it is in), and scans that folder with the same .gitleaks.toml. The folder is deleted at the end.
//
// Not covered here: other file names gitleaks skips (yarn.lock, npm-shrinkwrap.json, ...). The project uses npm only, and the vitest
// gate src/repo-safety/scanner-blind-spots.test.ts refuses to let such a file be committed at HEAD (S-092 review notes, M8).
//
// Usage:  GITLEAKS_BIN=/path/to/gitleaks node scripts/scan-lockfile.mjs      (run inside the repository to scan)
// Exit code 0 = no finding, 1 = a finding (the value is redacted) or the scan could not run. Nothing here prints a secret.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const config = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), ".gitleaks.toml");
const gitleaks = process.env.GITLEAKS_BIN || "gitleaks";
const LOCKFILE_RE = /(^|\/)package-lock\.json$/;
const git = (...args) => execFileSync("git", args, { encoding: "buffer", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });

// Every path ever called package-lock.json, at any depth, in any commit of any branch (merge commits included).
// The pathspec only narrows the search; the regex is the real filter.
const lockPaths = [
  ...new Set(
    git("log", "--all", "-m", "--format=", "--name-only", "-z", "--", ":(glob)package-lock.json", ":(glob)**/package-lock.json")
      .toString("utf8")
      .split("\0")
      .filter((f) => LOCKFILE_RE.test(f)),
  ),
].sort();

const tmp = mkdtempSync(path.join(tmpdir(), "spectravo-lockscan-"));
const report = `${tmp}.report.json`; // next to the folder, not inside it, so it is never scanned itself
const nameToPath = new Map();
let exitCode = 1;
try {
  const seen = new Set();
  let written = 0;
  for (const lockPath of lockPaths) {
    const commits = git("log", "--all", "-m", "--format=%H", "--", lockPath).toString("utf8").split("\n").filter(Boolean);
    const safeName = lockPath.replace(/[^A-Za-z0-9._-]/g, "_");
    for (const sha of commits) {
      let blob;
      try {
        blob = git("rev-parse", `${sha}:${lockPath}`).toString("utf8").trim(); // fails when this commit deleted the file
      } catch {
        continue;
      }
      if (seen.has(blob)) continue;
      seen.add(blob);
      const fileName = `${safeName}.${blob.slice(0, 12)}.lockfile.txt`;
      nameToPath.set(fileName, lockPath);
      writeFileSync(path.join(tmp, fileName), git("cat-file", "blob", blob));
      written++;
    }
  }
  if (written === 0) {
    console.log("no committed package-lock.json found: nothing to scan");
    exitCode = 0;
  } else {
    const r = spawnSync(gitleaks, ["dir", tmp, "--config", config, "--redact", "--no-banner", "--report-format", "json", "--report-path", report], { encoding: "utf8" });
    if (r.error) {
      console.error(`FAIL  could not run "${gitleaks}": ${r.error.message}`);
    } else {
      process.stdout.write(r.stdout || "");
      process.stderr.write(r.stderr || "");
      const base = `package-lock.json: ${written} distinct committed version(s) in ${lockPaths.length} path(s) scanned (${lockPaths.join(", ")})`;
      console.log(`${base}, gitleaks exit ${r.status}`);
      if (r.status !== 0) {
        // Say WHICH lockfile and WHICH rule, never the value (the report is redacted and only these fields are printed).
        try {
          for (const f of JSON.parse(readFileSync(report, "utf8"))) {
            console.log(`FINDING  rule ${f.RuleID}  in ${nameToPath.get(path.basename(f.File)) ?? path.basename(f.File)}  line ${f.StartLine}`);
          }
        } catch {
          console.log("FINDING  (no readable report: see the gitleaks output above)");
        }
      }
      exitCode = r.status === 0 ? 0 : 1;
    }
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
  rmSync(report, { force: true });
}
process.exit(exitCode);
