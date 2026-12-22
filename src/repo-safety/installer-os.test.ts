import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { cleanupHarness, runInstaller } from "./installer-harness";
import { readRepoFile, repoRoot } from "./repo";

// S-172 (cross-OS install). What a stranger on Windows, macOS or Linux meets before the app even starts.
//   A. line endings: a CRLF checkout of install.sh breaks `sh` ("\r: not found"), so the repository must always give LF.
// Later sections of this file (added with their fixes): the plain-words errors per OS, the port and proxy checks, the README claims.

const work = mkdtempSync(path.join(tmpdir(), "installer-os-"));
afterAll(() => {
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  cleanupHarness();
});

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

// ---------------------------------------------------------------------------------------------------------------------
// B. The first screen a stranger sees when Docker is missing, stopped, blocked or too old: the advice must fit THEIR computer.
//    The real install.sh runs with fake `uname` / `docker` (see installer-harness.ts): no Docker is needed to run these.

const MAC: [string, string] = ["Darwin", "24.1.0"];
const WSL: [string, string] = ["Linux", "6.6.87.2-microsoft-standard-WSL2"];
const GITBASH: [string, string] = ["MINGW64_NT-10.0-26100", "3.5.4.x86_64"];
const LINUX: [string, string] = ["Linux", "6.8.0-45-generic"];
const OTHER: [string, string] = ["FreeBSD", "14.1-RELEASE"];
const everyone = [
  ["macOS", MAC],
  ["WSL", WSL],
  ["Git Bash", GITBASH],
  ["Linux", LINUX],
  ["something else", OTHER],
] as const;

describe("S-172 B: plain-words errors, one per kind of computer (the real install.sh with fake tools)", { timeout: 90_000 }, () => {
  describe.each(everyone)("%s", (_name, os) => {
    it("Docker is not installed: says so, names a real next step for THIS computer, exits 1, changes nothing", async () => {
      const r = await runInstaller({ os, docker: null });
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/^ERROR: /m);
      expect(r.stderr).toMatch(/Docker is not (installed|available)|no Docker here/);
      expect(r.envText).toBe("");
      const advice: Record<string, RegExp> = {
        macOS: /Docker Desktop for Mac[\s\S]*mac-install/,
        WSL: /WSL integration[\s\S]*Docker Engine inside this Linux/,
        "Git Bash": /Git Bash[\s\S]*WSL \(Ubuntu\)[\s\S]*wsl --install/,
        Linux: /Docker Engine and the Compose plugin: https:\/\/docs\.docker\.com\/engine\/install\//,
        "something else": /macOS \/ Windows: Docker Desktop[\s\S]*Linux:/,
      };
      expect(r.stderr).toMatch(advice[_name]);
      // The old line sent Windows people to "WSL (Ubuntu) or git-bash": git-bash is not a tested way (README says use WSL).
      expect(r.stderr).not.toMatch(/or git-bash/);
    });

    it("Docker is installed but stopped: tells where to start it on THIS computer", async () => {
      const r = await runInstaller({ os, docker: { versionError: "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?" } });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("Docker is installed, but its daemon is not running.");
      const advice: Record<string, RegExp> = {
        macOS: /Open Docker Desktop and wait/,
        WSL: /sudo service docker start[\s\S]*Then run this again/,
        "Git Bash": /Git Bash/,
        Linux: /sudo systemctl start docker/,
        "something else": /macOS \/ Windows: open Docker Desktop/,
      };
      expect(r.stderr).toMatch(advice[_name]);
      expect(r.envText).toBe("");
    });
  });

  it("WSL, Docker Desktop's stand-in `docker` (WSL integration off): says to switch the integration on, not 'daemon not running'", async () => {
    // The text Docker Desktop's stand-in prints (copied from public bug reports: microsoft/WSL#9949); it is not seen on this machine.
    const standIn =
      "The command 'docker' could not be found in this WSL 2 distro.\nWe recommend to activate the WSL integration in Docker Desktop settings.";
    const r = await runInstaller({ os: WSL, docker: { versionError: standIn } });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("WSL integration is off for this Linux");
    expect(r.stderr).toContain("Settings > Resources > WSL integration");
    expect(r.stderr).not.toContain("daemon is not running");
  });

  it.each([
    ["Linux", LINUX],
    ["WSL", WSL],
  ] as const)("%s: 'permission denied' keeps the group advice", async (_n, os) => {
    const r = await runInstaller({ os, docker: { versionError: "permission denied while trying to connect to the Docker daemon socket" } });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("your user is not allowed to talk to it");
    expect(r.stderr).toContain("usermod -aG docker");
  });

  it("the Compose plugin is missing and nothing else: the fix fits the computer; the dash-command line is kept", async () => {
    for (const [os, expected] of [
      [MAC, /Update Docker Desktop/],
      [LINUX, /apt-get install docker-compose-plugin/],
      [WSL, /Update Docker Desktop[\s\S]*docker-compose-plugin/],
    ] as const) {
      const r = await runInstaller({ os, docker: { compose: "none" } });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("Docker Compose v2 is missing");
      expect(r.stderr).toMatch(expected);
      expect(r.stderr).toContain("The old 'docker-compose' command with a dash is not enough.");
    }
  });

  it("only the old `docker-compose` (dash) exists: names it, with its own version line, and says what Spectravo uses instead", async () => {
    const r = await runInstaller({ os: LINUX, docker: { compose: "none" }, oldCompose: "docker-compose version 1.29.2, build 5becea4c" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("You only have the separate 'docker-compose' command (docker-compose version 1.29.2, build 5becea4c).");
    expect(r.stderr).toContain("Spectravo uses 'docker compose' (with a space)");
    expect(r.stderr).toContain("2.24 or newer");
  });

  it("Compose too old (2.10) still stops with the same sentence as before", async () => {
    const r = await runInstaller({ os: LINUX, docker: { compose: "2.10.2" } });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("Docker Compose 2.10.2 is too old. Spectravo needs 2.24 or newer.");
  });
});
