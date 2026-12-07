// Secret-scan canary self-test (section 17.1 / test 62a).
//
// Proves, with the REAL scanner, that:
//   1. every rule in .gitleaks.toml still fires on a fake secret of its shape (so a rule cannot rot silently),
//   2. a secret that was committed and then removed again is still found in the history,
//   3. clean text and the documented placeholders are NOT flagged,
//   4. the pre-commit hook blocks a staged secret, passes clean changes, and FAILS LOUDLY without the scanner.
//
// The fake secrets are built here, at run time, from random bytes and string pieces. No secret-shaped literal
// is stored in the repository, so the scanner never needs an allowlist entry for this file.
//
// Usage:  GITLEAKS_BIN=/path/to/gitleaks node scripts/secret-scan-canary.mjs      (default binary: gitleaks)
// Exit code 0 = all checks passed, 1 = something failed. Nothing here ever prints a secret value.

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const gitleaks = process.env.GITLEAKS_BIN || "gitleaks";
const config = path.join(repoRoot, ".gitleaks.toml");

// ---- fake secrets, one per rule -------------------------------------------------------------------------
const alnum = (n) => {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  for (const b of randomBytes(n * 2)) {
    if (out.length === n) break;
    out += chars[b % chars.length];
  }
  return out;
};
const digits = (n) => Array.from(randomBytes(n), (b) => b % 10).join("");
const b64url = (buf) => Buffer.from(buf).toString("base64url");

/** rule id -> a line of text that a human would recognise as that kind of secret. */
function canaries() {
  return {
    "spectravo-encryption-key": `ENCRYPTION_KEY=${randomBytes(32).toString("base64")}`,
    "spectravo-bearer-token": `Authorization: Bearer ${b64url(randomBytes(30))}`,
    "spectravo-jwt": `token = ${b64url('{"alg":"none"}')}.${b64url(`{"sub":"${alnum(12)}"}`)}.${b64url(randomBytes(24))}`,
    "spectravo-database-url-password": `DATABASE_URL=postgres://${"app"}:${alnum(20)}@db.example.com:5432/app`,
    "spectravo-discord-webhook": `url = https://discord.com/api/${"webhooks"}/${digits(18)}/${alnum(68)}`,
    "spectravo-ntfy-topic": `NTFY_TOPIC=${alnum(20)}`,
    "spectravo-client-secret-assignment": `client_secret: "${alnum(36)}"`,
    // A default gitleaks rule: proves `useDefault = true` still works.
    "github-pat": `GH_TOKEN=${"ghp"}_${alnum(36)}`,
  };
}

// ---- helpers --------------------------------------------------------------------------------------------
let failures = 0;
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

function run(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { encoding: "utf8", ...opts });
}

function git(cwd, ...args) {
  const r = run("git", ["-c", "user.name=canary", "-c", "user.email=canary@example.com", "-c", "commit.gpgsign=false", ...args], { cwd });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout;
}

function tempRepo() {
  const dir = mkdtempSync(path.join(tmpdir(), "spectravo-canary-"));
  git(dir, "init", "-q", "-b", "main");
  return dir;
}

/** Scan a repo's whole history the way CI does. Returns { status, ruleIds } (never the secrets). */
function scanHistory(dir) {
  const report = path.join(dir, "..", `${path.basename(dir)}-report.json`);
  const r = run(gitleaks, ["git", dir, "--config", config, "--redact", "--no-banner", "--ignore-gitleaks-allow", "-f", "json", "-r", report]);
  let ruleIds = [];
  try {
    ruleIds = JSON.parse(readFileSync(report, "utf8")).map((f) => f.RuleID);
  } catch {
    /* no report written when nothing was found, or the scanner failed to start */
  }
  rmSync(report, { force: true });
  return { status: r.status, ruleIds, error: r.error, stderr: r.stderr };
}

// ---- 0. the scanner itself exists -----------------------------------------------------------------------
const version = run(gitleaks, ["version"]);
if (version.error || version.status !== 0) {
  console.error(`FAIL  scanner not available: could not run "${gitleaks}" (set GITLEAKS_BIN). ${version.error?.message ?? ""}`);
  process.exit(1);
}
console.log(`scanner: gitleaks ${version.stdout.trim()}   config: .gitleaks.toml\n`);

const cleanups = [];
try {
  // ---- 1. each rule fires on its canary ----------------------------------------------------------------
  for (const [ruleId, line] of Object.entries(canaries())) {
    const dir = tempRepo();
    cleanups.push(dir);
    writeFileSync(path.join(dir, "notes.txt"), `${line}\n`);
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "add file");
    const { status, ruleIds } = scanHistory(dir);
    check(`canary fires: ${ruleId}`, status === 1 && ruleIds.includes(ruleId), `exit ${status}, rules hit: ${[...new Set(ruleIds)].join(",") || "none"}`);
  }

  // ---- 2. added in one commit, removed in the next: the history still shows it ---------------------------
  {
    const dir = tempRepo();
    cleanups.push(dir);
    writeFileSync(path.join(dir, "notes.txt"), `${canaries()["spectravo-bearer-token"]}\n`);
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "oops");
    writeFileSync(path.join(dir, "notes.txt"), "all clean now\n");
    git(dir, "commit", "-q", "-am", "remove it again");
    const { status, ruleIds } = scanHistory(dir);
    check("a secret added then removed is still found in history", status === 1 && ruleIds.includes("spectravo-bearer-token"), `exit ${status}`);
  }

  // ---- 3. an inline "gitleaks:allow" comment must NOT silence the CI scan -------------------------------
  {
    const dir = tempRepo();
    cleanups.push(dir);
    writeFileSync(path.join(dir, "notes.txt"), `${canaries()["spectravo-ntfy-topic"]} # ${"gitleaks"}:allow\n`);
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "try to hide it");
    const { status } = scanHistory(dir);
    check("an inline allow-comment does not hide a secret", status === 1, `exit ${status}`);
  }

  // ---- 4. clean text and the documented placeholders are not flagged ------------------------------------
  {
    const dir = tempRepo();
    cleanups.push(dir);
    const placeholders = [
      "Just a sentence about tokens and keys, with no secret in it.",
      "DATABASE_URL=postgres://spectravo:YOUR_DB_PASSWORD@localhost:5432/spectravo",
      "DATABASE_URL: postgres://spectravo:${POSTGRES_PASSWORD:?run sh install.sh}@postgres:5432/spectravo",
      "ENCRYPTION_KEY=",
      "NTFY_TOPIC=",
      "Authorization: Bearer ${token}",
    ];
    writeFileSync(path.join(dir, "notes.txt"), `${placeholders.join("\n")}\n`);
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "placeholders");
    const { status, ruleIds } = scanHistory(dir);
    check("clean text and documented placeholders are not flagged", status === 0 && ruleIds.length === 0, `exit ${status}, rules hit: ${ruleIds.join(",") || "none"}`);
  }

  // ---- 5. the pre-commit hook ---------------------------------------------------------------------------
  {
    const dir = tempRepo();
    cleanups.push(dir);
    mkdirSync(path.join(dir, ".githooks"));
    copyFileSync(path.join(repoRoot, ".githooks", "pre-commit"), path.join(dir, ".githooks", "pre-commit"));
    copyFileSync(config, path.join(dir, ".gitleaks.toml"));
    git(dir, "config", "core.hooksPath", ".githooks");
    git(dir, "add", ".githooks", ".gitleaks.toml");
    git(dir, "commit", "-q", "--no-verify", "-m", "hook files");

    const commit = (env) => {
      git(dir, "add", "notes.txt");
      return run("git", ["-c", "user.name=canary", "-c", "user.email=canary@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "try"], {
        cwd: dir,
        env: { ...process.env, GITLEAKS_BIN: gitleaks, ...env },
      });
    };

    writeFileSync(path.join(dir, "notes.txt"), "a harmless line\n");
    const clean = commit({});
    check("hook: a clean commit passes", clean.status === 0, `exit ${clean.status} ${clean.stderr.trim().slice(0, 120)}`);

    const dirtyLine = canaries()["spectravo-jwt"];
    writeFileSync(path.join(dir, "notes.txt"), `${dirtyLine}\n`);
    const dirty = commit({});
    const headBefore = git(dir, "rev-list", "--count", "HEAD").trim();
    check("hook: a staged secret blocks the commit", dirty.status !== 0 && /secret/i.test(dirty.stderr) && headBefore === "2", `exit ${dirty.status}, commits: ${headBefore}`);
    const leak = dirtyLine.slice(-30);
    check("hook: output does not echo the secret", !dirty.stderr.includes(leak) && !dirty.stdout.includes(leak));

    // gitleaks missing: must fail and say so, not pass.
    const missing = commit({ GITLEAKS_BIN: "no-such-scanner-binary" });
    check("hook: scanner missing -> blocks loudly, never passes", missing.status !== 0 && /NOT installed/.test(missing.stderr), `exit ${missing.status}`);
    git(dir, "reset", "-q");
  }
} finally {
  for (const d of cleanups) rmSync(d, { recursive: true, force: true });
}

console.log(`\n${results.length - failures}/${results.length} checks passed`);
process.exit(failures === 0 ? 0 : 1);
