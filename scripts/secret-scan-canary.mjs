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

// The history scan in CI reads its log options from .github/workflows/secret-scan.yml, and so does this self-test: the canaries are scanned
// exactly the way CI scans (including "-m", which makes gitleaks read the content of merge commits: S-092 R2).
const workflowText = readFileSync(path.join(repoRoot, ".github", "workflows", "secret-scan.yml"), "utf8");
const LOG_OPTS = /^\s*"\$GITLEAKS_BIN" git .*--log-opts="([^"]*)"/m.exec(workflowText)?.[1] ?? "";
if (!LOG_OPTS.split(/\s+/).includes("-m")) {
  console.error("FAIL  secret-scan.yml has no --log-opts with -m on the scan command (merge commits would not be scanned)");
  process.exit(1);
}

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
/** n random characters from [a-z2-7], the alphabet of a Bluesky app password. */
const base32 = (n) => Array.from(randomBytes(n), (b) => "abcdefghijklmnopqrstuvwxyz234567"[b % 32]).join("");
const blueskyPassword = () => [base32(4), base32(4), base32(4), base32(4)].join("-");
/** 32 random bytes as the app accepts them (Buffer.from(v, "base64")): padded, unpadded, or URL-safe with - and _ forced in. */
const keyPadded = () => randomBytes(32).toString("base64");
const keyUnpadded = () => keyPadded().replace(/=+$/, "");
const keyUrlSafe = () => {
  const c = alnum(43).split("");
  c[7] = "-";
  c[20] = "_";
  return c.join("");
};
const githubPat = () => `${"ghp"}_${alnum(36)}`;
/** An AI-access token of src/lib/mcp/tokens.ts: "spv" + "_" + 32 random bytes in base64url (43 characters). Joined here so no literal of this shape is in the file. */
const mcpToken = (tail = b64url(randomBytes(32))) => ["spv", "_", tail].join("");
/** 43 base64url characters whose first (or last) one is "-" or "_": a `\b` boundary would miss these, the rule's character class must not (S-270). */
const mcpTail = (edge, at) => {
  const c = b64url(randomBytes(32)).split("");
  c[at === "first" ? 0 : c.length - 1] = edge;
  return c.join("");
};

/** rule id -> a line of text that a human would recognise as that kind of secret. */
function canaries() {
  return {
    "spectravo-encryption-key": `ENCRYPTION_KEY=${keyPadded()}`,
    "spectravo-bearer-token": `Authorization: Bearer ${b64url(randomBytes(30))}`,
    "spectravo-jwt": `token = ${b64url('{"alg":"none"}')}.${b64url(`{"sub":"${alnum(12)}"}`)}.${b64url(randomBytes(24))}`,
    "spectravo-database-url-password": `DATABASE_URL=postgres://${"app"}:${alnum(20)}@db.example.com:5432/app`,
    "spectravo-mcp-token": `SPECTRAVO_AI_TOKEN=${mcpToken()}`,
    "spectravo-discord-webhook": `url = https://discord.com/api/${"webhooks"}/${digits(18)}/${alnum(68)}`,
    "spectravo-ntfy-topic": `NTFY_TOPIC=${alnum(20)}`,
    "spectravo-ntfy-url": `NTFY_URL=https://ntfy.sh/${alnum(16)}`,
    "spectravo-bluesky-app-password": `BLUESKY_APP_PASSWORD=${blueskyPassword()}`,
    "spectravo-client-secret-assignment": `client_secret: "${alnum(36)}"`,
    // A default gitleaks rule: proves `useDefault = true` still works.
    "github-pat": `GH_TOKEN=${githubPat()}`,
  };
}

/** More shapes of the same rules (S-092 R5): { name, rule, file, line }. Each must be caught by the NAMED custom rule, not by luck. */
function shapeCanaries() {
  return [
    { name: "encryption key without the = padding", rule: "spectravo-encryption-key", file: "notes.txt", line: `ENCRYPTION_KEY=${keyUnpadded()}` },
    { name: "encryption key in base64url (- and _)", rule: "spectravo-encryption-key", file: "notes.txt", line: `ENCRYPTION_KEY=${keyUrlSafe()}` },
    { name: "retired encryption key ENCRYPTION_KEY_V2, quoted", rule: "spectravo-encryption-key", file: "notes.txt", line: `ENCRYPTION_KEY_V2: "${keyUnpadded()}"` },
    { name: "AI token whose 43 characters start with - (no word boundary there)", rule: "spectravo-mcp-token", file: "notes.txt", line: `SPECTRAVO_AI_TOKEN=${mcpToken(mcpTail("-", "first"))}` },
    { name: "AI token whose 43 characters end with -", rule: "spectravo-mcp-token", file: "notes.txt", line: `SPECTRAVO_AI_TOKEN=${mcpToken(mcpTail("-", "last"))}` },
    { name: "AI token whose 43 characters start with _", rule: "spectravo-mcp-token", file: "notes.txt", line: `SPECTRAVO_AI_TOKEN=${mcpToken(mcpTail("_", "first"))}` },
    { name: "AI token whose 43 characters end with _", rule: "spectravo-mcp-token", file: "notes.txt", line: `SPECTRAVO_AI_TOKEN=${mcpToken(mcpTail("_", "last"))}` },
    { name: "AI token inside a JSON client config, no Bearer word before it", rule: "spectravo-mcp-token", file: "notes.txt", line: `{ "env": { "SPECTRAVO_TOKEN": "${mcpToken()}" } }` },
    // S-289 L1 (Skeptic S-271): in JSON-serialised text (a log, a .jsonl chat transcript, an exported config) a newline is the two characters `\\n`, so the
    // letter n stands right before `spv_`; URL-encoded text has two hex digits there. The rule must still see the token. (Backslashes are doubled in this file.)
    { name: "AI token after a JSON-escaped newline (backslash, n)", rule: "spectravo-mcp-token", file: "notes.txt", line: `{"log":"first line\\n${mcpToken()}"}` },
    { name: "AI token after a JSON-escaped tab (backslash, t)", rule: "spectravo-mcp-token", file: "notes.txt", line: `token\\t${mcpToken()}` },
    { name: "AI token after a JSON-escaped carriage return (backslash, r)", rule: "spectravo-mcp-token", file: "notes.txt", line: `{"log":"line\\r${mcpToken()}"}` },
    { name: "bluesky app password in a fixture object", rule: "spectravo-bluesky-app-password", file: "notes.txt", line: `const account = { password: "${blueskyPassword()}" };` },
    // R3: the old config allowed docs/image-manifest.json by PATH, so anything inside it was invisible. (package-lock.json is a
    // different story, see below: gitleaks itself skips that file name.)
    { name: "github token inside docs/image-manifest.json signoff (no path allowlist)", rule: "github-pat", file: "docs/image-manifest.json", line: `{ "images": { "a.png": { "sha256": "${randomBytes(32).toString("hex")}", "signoff": "${githubPat()}" } } }` },
  ];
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
  const r = run(gitleaks, ["git", dir, "--config", config, "--redact", "--no-banner", "--ignore-gitleaks-allow", `--log-opts=${LOG_OPTS}`, "-f", "json", "-r", report]);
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
  const oneFile = (file, line, name, rule) => {
    const dir = tempRepo();
    cleanups.push(dir);
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), `${line}\n`);
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "add file");
    const { status, ruleIds } = scanHistory(dir);
    check(name, status === 1 && ruleIds.includes(rule), `exit ${status}, rules hit: ${[...new Set(ruleIds)].join(",") || "none"}`);
  };
  for (const [ruleId, line] of Object.entries(canaries())) oneFile("notes.txt", line, `canary fires: ${ruleId}`, ruleId);
  for (const c of shapeCanaries()) oneFile(c.file, c.line, `canary fires: ${c.name} (${c.rule})`, c.rule);

  // ---- 1b. a secret that exists ONLY in a merge commit (S-092 R2) ----------------------------------------
  // `git log` shows no diff for a merge unless asked, so without "-m" in --log-opts both of these get through.
  for (const kind of ["conflict-resolution", "file-added-during-merge"]) {
    const dir = tempRepo();
    cleanups.push(dir);
    const secret = keyPadded();
    const write = (f, text) => writeFileSync(path.join(dir, f), text);
    write("a.txt", "base\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "base");
    git(dir, "checkout", "-q", "-b", "side");
    write(kind === "conflict-resolution" ? "a.txt" : "b.txt", "side\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "side");
    git(dir, "checkout", "-q", "main");
    write(kind === "conflict-resolution" ? "a.txt" : "c.txt", "main\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "main");
    // a conflict makes `git merge` exit 1 on purpose (we resolve it by hand next), so this call must not throw
    run("git", ["-c", "user.name=canary", "-c", "user.email=canary@example.com", "-c", "commit.gpgsign=false", "merge", "-q", "--no-commit", "--no-ff", "side"], { cwd: dir });
    write(kind === "conflict-resolution" ? "a.txt" : "d.txt", `resolved\nENCRYPTION_KEY=${secret}\n`);
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "merge");
    const heads = git(dir, "rev-list", "--merges", "--count", "HEAD").trim();
    const outside = git(dir, "log", "--all", "--no-merges", "-p").includes(secret);
    check(`evil merge (${kind}): the secret is in the merge commit and in no other commit`, heads === "1" && !outside, `merge commits: ${heads}, secret in a non-merge commit: ${outside}`);
    const { status, ruleIds } = scanHistory(dir);
    check(`evil merge (${kind}): the CI scan finds it`, status === 1 && ruleIds.includes("spectravo-encryption-key"), `exit ${status}, rules hit: ${[...new Set(ruleIds)].join(",") || "none"}, log-opts: ${LOG_OPTS}`);
  }

  // ---- 1c. package-lock.json, at any depth (S-092 R3, S-103 R3a) -------------------------------------------
  // gitleaks' built-in config skips the file NAME package-lock.json, so `gitleaks git` cannot see inside it (the Skeptic's finding
  // blamed our own allowlist; removing it was not enough). scripts/scan-lockfile.mjs, which CI runs next to the history scan, scans
  // every committed version of the file under another name. Prove that it finds a secret in an old version, and that the real one is clean.
  {
    const lockScan = (dir) => run(process.execPath, [path.join(repoRoot, "scripts", "scan-lockfile.mjs")], { cwd: dir, env: { ...process.env, GITLEAKS_BIN: gitleaks } });
    const lockKey = keyPadded();
    const secretLine = `{ "note": "x", "ENCRYPTION_KEY": "${lockKey}" }`;

    const dir = tempRepo();
    cleanups.push(dir);
    writeFileSync(path.join(dir, "package-lock.json"), `${secretLine}\n`);
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "lockfile with a secret");
    writeFileSync(path.join(dir, "package-lock.json"), "{}\n");
    git(dir, "commit", "-q", "-am", "lockfile cleaned again");
    // Information only: this is gitleaks' behaviour, not ours, so a change on their side must not turn CI red by itself.
    console.log(`NOTE  the history scan alone ${scanHistory(dir).status === 0 ? "does NOT see" : "now DOES see"} a secret inside package-lock.json (gitleaks skips that file name by default)`);
    const viaScript = lockScan(dir);
    check("package-lock.json: scan-lockfile.mjs finds a secret in an OLD version of it, without printing it", viaScript.status === 1 && !(viaScript.stdout + viaScript.stderr).includes(lockKey), `exit ${viaScript.status}`);

    // S-103 (R3a): the same for a lockfile in a sub-folder (the website has its own), as an OLD version and as the CURRENT one, and for a
    // lockfile that is deleted again. Each case checks that the name rule really hides it from the history scan first, where that applies.
    for (const [kind, lockRel, stateAfter] of [
      ["website/ old version", "website/package-lock.json", "cleaned"],
      ["website/ current version", "website/package-lock.json", "kept"],
      ["deep path, deleted again", "tools/a/b/package-lock.json", "deleted"],
    ]) {
      const sub = tempRepo();
      cleanups.push(sub);
      const subKey = keyPadded();
      mkdirSync(path.dirname(path.join(sub, lockRel)), { recursive: true });
      writeFileSync(path.join(sub, lockRel), `{ "note": "x", "ENCRYPTION_KEY": "${subKey}" }\n`);
      git(sub, "add", ".");
      git(sub, "commit", "-q", "-m", `${lockRel} with a secret`);
      if (stateAfter === "cleaned") {
        writeFileSync(path.join(sub, lockRel), "{}\n");
        git(sub, "commit", "-q", "-am", "lockfile cleaned again");
      } else if (stateAfter === "deleted") {
        git(sub, "rm", "-q", lockRel);
        git(sub, "commit", "-q", "-m", "lockfile deleted again");
      }
      const viaSub = lockScan(sub);
      const out = viaSub.stdout + viaSub.stderr;
      check(`${lockRel} (${kind}): scan-lockfile.mjs finds a secret in it, without printing it`, viaSub.status === 1 && !out.includes(subKey), `exit ${viaSub.status}`);
      const named = out.includes(`rule spectravo-encryption-key  in ${lockRel}`);
      check(`${lockRel} (${kind}): the finding names the lockfile and the rule`, named, `output names ${lockRel} and the rule: ${named}`);
    }

    // Negative control for the case above: the old behaviour (root path only) really does miss a sub-folder lockfile.
    {
      const sub = tempRepo();
      cleanups.push(sub);
      mkdirSync(path.join(sub, "website"));
      writeFileSync(path.join(sub, "website", "package-lock.json"), `{ "ENCRYPTION_KEY": "${keyPadded()}" }\n`);
      git(sub, "add", ".");
      git(sub, "commit", "-q", "-m", "website lockfile with a secret");
      const rootOnly = git(sub, "log", "--all", "-m", "--format=%H", "--", "package-lock.json").trim();
      check("website/package-lock.json: a root-path-only scan would have seen nothing (negative control for the checks above)", rootOnly === "", `root-path-only log found ${rootOnly === "" ? "no commits" : "commits"}`);
    }

    const clean = tempRepo();
    cleanups.push(clean);
    copyFileSync(path.join(repoRoot, "package-lock.json"), path.join(clean, "package-lock.json"));
    git(clean, "add", ".");
    git(clean, "commit", "-q", "-m", "the real lockfile");
    const real = lockScan(clean);
    check("package-lock.json: the real lockfile is clean", real.status === 0, `exit ${real.status} ${real.stdout.trim().split("\n").pop()}`);
  }

  // ---- 1d. the real image manifest scans clean WITHOUT any path allowlist (S-092 R3) --------------------------
  {
    const dir = tempRepo();
    cleanups.push(dir);
    mkdirSync(path.join(dir, "docs"));
    copyFileSync(path.join(repoRoot, "docs", "image-manifest.json"), path.join(dir, "docs", "image-manifest.json"));
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "the real manifest");
    const { status, ruleIds } = scanHistory(dir);
    check("the real docs/image-manifest.json is clean (no allowlist needed)", status === 0 && ruleIds.length === 0, `exit ${status}, rules hit: ${ruleIds.join(",") || "none"}`);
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
      // S-289 L1: a LONGER word-like string that merely ends in n or t right before `spv_` + 43 characters is not a token (only a backslash plus n/r/t is a separator)
      `session${mcpToken()}`,
      `transport${mcpToken()}`,
      "DATABASE_URL=postgres://spectravo:YOUR_DB_PASSWORD@localhost:5432/spectravo",
      "DATABASE_URL: postgres://spectravo:${POSTGRES_PASSWORD:?run sh install.sh}@postgres:5432/spectravo",
      "ENCRYPTION_KEY=",
      "NTFY_TOPIC=",
      "NTFY_URL=https://ntfy.sh/your-topic",
      "BLUESKY_APP_PASSWORD=xxxx-xxxx-xxxx-xxxx",
      "const appPassword = \"aaaa-bbbb-cccc-dddd\";",
      "Advisory GHSA-xxxx-xxxx-xxxx is not a password.",
      "Authorization: Bearer ${token}",
      "claude mcp add --transport http spectravo http://localhost:3000/api/mcp --header \"Authorization: Bearer <token>\"",
      "AI tokens start with the prefix spv_ and are 47 characters long.",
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
