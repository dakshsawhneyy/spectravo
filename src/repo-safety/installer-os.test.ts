import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readRepoFile, repoRoot } from "./repo";

// S-172 (cross-OS install). What a stranger on Windows, macOS or Linux meets before the app even starts.
//   A. line endings: a CRLF checkout of install.sh breaks `sh` ("\r: not found"), so the repository must always give LF.
// Later sections of this file (added with their fixes): the plain-words errors per OS, the port and proxy checks, the README claims.

const work = mkdtempSync(path.join(tmpdir(), "installer-os-"));
afterAll(() => rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

const git = (args: string[], cwd: string, env: Record<string, string> = {}): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...env } });

const gitOk = spawnSync("git", ["--version"], { encoding: "utf8" }).status === 0;

/** The files that must stay LF whatever git settings the person has. */
const MUST_BE_LF = ["install.sh", "scripts/smoke.sh", ".githooks/pre-commit", "Dockerfile", "docker-compose.yml", ".dockerignore", ".env.example"];

describe("S-172 A: line endings stay LF (a CRLF install.sh dies with `\\r: not found`)", () => {
  const attrs = readRepoFile(".gitattributes");

  it("the wildcard is still there, and every file above is ALSO named in .gitattributes with eol=lf", () => {
    const rules = attrs
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"));
    expect(rules).toContain("* text=auto eol=lf");
    for (const pattern of ["*.sh", "install.sh", "Dockerfile", "docker-compose.yml", ".githooks/*"]) {
      expect(rules, `${pattern} must have its own eol=lf line`).toContain(`${pattern} text eol=lf`);
    }
  });

  it.skipIf(!gitOk)("git itself says eol=lf for each of those files", () => {
    const out = git(["check-attr", "eol", "--", ...MUST_BE_LF], repoRoot);
    const lines = out.trim().split(/\r?\n/);
    expect(lines).toHaveLength(MUST_BE_LF.length);
    for (const line of lines) expect(line, line).toMatch(/: eol: lf$/);
  });

  it.skipIf(!gitOk)("the committed files hold no CR (index) and a checkout with core.autocrlf=true gets none either", () => {
    // 1. what is stored
    const eol = git(["ls-files", "--eol", "--", ...MUST_BE_LF], repoRoot);
    expect(eol).not.toMatch(/i\/(crlf|mixed)/);
    // 2. what a Windows person gets: a fresh repository with OUR .gitattributes, a CRLF file added the way Notepad saves it,
    //    then a clone made with core.autocrlf=true (the Git for Windows default).
    const origin = path.join(work, "origin");
    mkdirSync(origin);
    git(["init", "-q", "-b", "main"], origin);
    writeFileSync(path.join(origin, ".gitattributes"), attrs);
    mkdirSync(path.join(origin, "scripts"));
    for (const f of ["install.sh", "scripts/smoke.sh", "Dockerfile"]) {
      writeFileSync(path.join(origin, f), readFileSync(path.join(repoRoot, f), "utf8").replace(/\r?\n/g, "\r\n"));
    }
    const id = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
    git(["-c", "core.autocrlf=true", "add", "."], origin, id);
    git(["commit", "-q", "-m", "x"], origin, id);
    const stored = git(["ls-files", "--eol"], origin);
    expect(stored).not.toMatch(/i\/(crlf|mixed)/);
    const clone = path.join(work, "clone");
    git(["-c", "core.autocrlf=true", "clone", "-q", origin, clone], work);
    for (const f of ["install.sh", "scripts/smoke.sh", "Dockerfile"]) {
      expect(readFileSync(path.join(clone, f), "utf8"), `${f} in the clone`).not.toContain("\r");
    }
  });
});
