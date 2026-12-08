// Scans EVERY committed version of package-lock.json (S-092 R3).
//
// Why a separate script: gitleaks' own built-in config (the one `useDefault = true` extends) ignores files by NAME, and
// package-lock.json is on that list. So `gitleaks git` never looks inside the lockfile, however our .gitleaks.toml is written. A
// lockfile does leak: a registry token ends up in a `resolved` URL when someone's .npmrc holds one.
//
// This script gets round the name rule instead of switching off the built-in list: it writes each distinct version of the file
// (from the whole history, every branch, merges included) to a temporary folder under a name gitleaks does not skip, and scans that
// folder with the same .gitleaks.toml. The temporary folder is deleted at the end.
//
// Usage:  GITLEAKS_BIN=/path/to/gitleaks node scripts/scan-lockfile.mjs      (run inside the repository to scan)
// Exit code 0 = no finding, 1 = a finding (the value is redacted) or the scan could not run. Nothing here prints a secret.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const config = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), ".gitleaks.toml");
const gitleaks = process.env.GITLEAKS_BIN || "gitleaks";
const LOCKFILE = "package-lock.json";
const git = (...args) => execFileSync("git", args, { encoding: "buffer", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });

const commits = git("log", "--all", "-m", "--format=%H", "--", LOCKFILE).toString("utf8").split("\n").filter(Boolean);
const tmp = mkdtempSync(path.join(tmpdir(), "spectravo-lockscan-"));
let exitCode = 1;
try {
  const seen = new Set();
  let written = 0;
  for (const sha of commits) {
    let blob;
    try {
      blob = git("rev-parse", `${sha}:${LOCKFILE}`).toString("utf8").trim(); // fails when this commit deleted the file
    } catch {
      continue;
    }
    if (seen.has(blob)) continue;
    seen.add(blob);
    writeFileSync(path.join(tmp, `${blob}.lockfile.txt`), git("cat-file", "blob", blob));
    written++;
  }
  if (written === 0) {
    console.log(`no committed version of ${LOCKFILE} found: nothing to scan`);
    exitCode = 0;
  } else {
    const r = spawnSync(gitleaks, ["dir", tmp, "--config", config, "--redact", "--no-banner"], { encoding: "utf8" });
    if (r.error) {
      console.error(`FAIL  could not run "${gitleaks}": ${r.error.message}`);
    } else {
      process.stdout.write(r.stdout || "");
      process.stderr.write(r.stderr || "");
      console.log(`${LOCKFILE}: ${written} distinct committed version(s) scanned, gitleaks exit ${r.status}`);
      exitCode = r.status === 0 ? 0 : 1;
    }
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(exitCode);
