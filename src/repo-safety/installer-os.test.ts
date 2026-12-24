import { execFileSync, spawnSync } from "node:child_process";
import http from "node:http";
import net from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { cleanupHarness, installPath, runInstaller } from "./installer-harness";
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
      expect(r.stderr).toContain("Docker is installed but not running.");
      expect(r.stderr, "plain words: no 'daemon'").not.toMatch(/daemon/i);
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

  it("S-204 F6: nowhere a stranger reads (installer messages, README, docs/install.md) says 'daemon'", () => {
    const codeAndMessages = installLines.filter((l) => !l.trim().startsWith("#")).join("\n");
    expect(codeAndMessages).not.toMatch(/daemon/i);
    expect(readRepoFile("README.md")).not.toMatch(/daemon/i);
    expect(readRepoFile("docs/install.md")).not.toMatch(/daemon/i);
    // and the plain sentence is the one the docs quote
    expect(readRepoFile("docs/install.md")).toContain("`Docker is installed but not running.`");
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
      [LINUX, /apt-get install docker-compose-v2/],
      [WSL, /Docker Desktop: update it[\s\S]*docker-compose-v2/],
    ] as const) {
      const r = await runInstaller({ os, docker: { compose: "none" } });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("Docker Compose v2 is missing");
      expect(r.stderr).toMatch(expected);
      expect(r.stderr).toContain("The old 'docker-compose' command with a dash is not enough.");
    }
  });

  // S-204 F2. Executed on the test PC (Ubuntu 26.04 in WSL, Ubuntu's own `docker.io`, no Docker apt repository):
  //   apt-get install -s docker-compose-v2     -> already the newest version
  //   apt-get install -s docker-compose-plugin -> "E: Unable to locate package docker-compose-plugin"
  // (docker-compose-plugin exists only after Docker's own apt repository is added). So the advice must say which package goes with which Docker.
  it.each([
    ["Linux", LINUX],
    ["WSL", WSL],
  ] as const)("S-204 F2, %s: 'Compose is missing' names BOTH packages, each with the Docker it belongs to", async (_n, os) => {
    for (const oldCompose of [undefined, "docker-compose version 1.29.2, build 5becea4c"]) {
      const r = await runInstaller({ os, docker: { compose: "none" }, oldCompose });
      expect(r.status).toBe(1);
      const lines = r.stderr.split("\n");
      const own = lines.filter((l) => l.includes("apt-get install docker-compose-v2"));
      const dockers = lines.filter((l) => l.includes("apt-get install docker-compose-plugin"));
      expect(own, "one line for Ubuntu's own packages").toHaveLength(1);
      expect(dockers, "one line for Docker's own apt repository").toHaveLength(1);
      expect(own[0]).toContain("docker.io");
      expect(own[0]).toMatch(/Ubuntu's own packages/);
      expect(dockers[0]).toContain("docker-ce");
      expect(dockers[0]).toMatch(/Docker's own apt repository/);
      expect(own[0], "docker-compose-v2 is not the docker-ce package").not.toContain("docker-ce");
      expect(dockers[0], "docker-compose-plugin is not the docker.io package").not.toContain("docker.io");
      expect(r.stderr).toContain("dpkg -l docker.io docker-ce");
    }
  });

  it("S-204 F2: the 'Compose too old' advice names both packages too", async () => {
    const r = await runInstaller({ os: LINUX, docker: { compose: "2.10.2" } });
    expect(r.stderr).toMatch(/docker-compose-v2 with Ubuntu's own docker\.io, docker-compose-plugin with Docker's own apt repository/);
  });

  // S-204 F3. Git Bash is "not supported", but with a `docker` on the PATH (Docker Desktop adds docker.exe) the installer used to go through
  // all five steps without a word (executed in the S-194 review). Now one NOTE says it, and where the Windows steps are. It does not stop:
  // A4's installer tests run the real install.sh in Git Bash with a fake docker, and a stop would break them.
  it("S-204 F3: Git Bash with a docker on the PATH: one NOTE (not supported, use Ubuntu (WSL), where to read how), and the run goes on", async () => {
    const port = await freePort();
    const r = await runInstaller({ os: GITBASH, docker: { up: "app" }, env: { SPECTRAVO_PORT: String(port), SPECTRAVO_WAIT_SECONDS: "20" } });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout.split("NOTE: this is Git Bash on Windows.")).toHaveLength(2); // exactly once
    expect(r.stdout).toContain("not supported here");
    expect(r.stdout).toContain("Use Ubuntu (WSL) instead");
    expect(r.stdout).toContain('docs/install.md, section "Windows 11 (use WSL2)"');
    expect(r.stdout).toContain("Spectravo is running.");
  });

  it.each([
    ["macOS", MAC],
    ["Linux", LINUX],
    ["WSL", WSL],
  ] as const)("S-204 F3: %s gets no Git Bash note", async (_n, os) => {
    const port = await freePort();
    const r = await runInstaller({ os, docker: { up: "app" }, env: { SPECTRAVO_PORT: String(port), SPECTRAVO_WAIT_SECONDS: "20" } });
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain("Git Bash");
  });

  // S-204 F5 (S-194 mutant X4 survived: dropping `MSYS*` from the Git Bash pattern broke no test). The Git Bash that ships with Git for Windows
  // says MSYS_NT-... on current versions (executed here: MSYS_NT-10.0-26300), older ones MINGW64_NT-... / MINGW32_NT-...; Cygwin says CYGWIN_NT-....
  it.each(["MSYS_NT-10.0-26300", "MINGW64_NT-10.0-26100", "MINGW32_NT-6.3-9600", "CYGWIN_NT-10.0-22631"])(
    "S-204 F5: `uname -s` = %s is Git Bash / MSYS on Windows: it gets the Git Bash message, not the 'something else' one",
    async (name) => {
      const r = await runInstaller({ os: [name, "3.5.4.x86_64"], docker: null });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("This is Git Bash on Windows, and there is no Docker here.");
      expect(r.stderr).not.toContain("macOS / Windows: Docker Desktop");
    },
  );

  it("S-204 F3: the Git Bash 'no Docker' message points to docs/install.md 'Windows 11 (use WSL2)' (the README has no Windows section), and that heading exists", async () => {
    const r = await runInstaller({ os: GITBASH, docker: null });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('docs/install.md, section "Windows 11 (use WSL2)"');
    expect(r.stderr).toContain("https://github.com/dakshsawhneyy/spectravo/blob/main/docs/install.md");
    expect(r.stderr).not.toMatch(/README, section Windows/);
    expect(readRepoFile("docs/install.md")).toMatch(/^## Windows 11 \(use WSL2\)$/m);
    expect(readRepoFile("README.md")).not.toMatch(/^#+ .*Windows/m); // so a pointer to a README section would be wrong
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

// ---------------------------------------------------------------------------------------------------------------------
// C. A company or VPN proxy (http_proxy in the environment) must not decide whether Spectravo's own port is free or healthy.
//    Without `curl --noproxy '*'` the installer called a FREE port "in use" and never saw its own app answer.

/** A port nobody listens on right now. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

/** A stand-in proxy that answers every request with a 502 and counts them. */
async function startProxy(): Promise<{ url: string; hits: () => number; close: () => Promise<void> }> {
  let hits = 0;
  const srv = http.createServer((_q, r) => {
    hits++;
    r.statusCode = 502;
    r.end('{"error":"this is the proxy"}');
  });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  const { port } = srv.address() as net.AddressInfo;
  return { url: `http://127.0.0.1:${port}`, hits: () => hits, close: () => new Promise((ok) => srv.close(() => ok())) };
}

describe("S-172 C: a proxy in the environment does not fool the port check or the health check", { timeout: 90_000 }, () => {
  it("a FREE port is not called 'in use' when http_proxy answers for everything", async () => {
    const proxy = await startProxy();
    try {
      const port = await freePort();
      const r = await runInstaller({ os: LINUX, docker: { up: "ok" }, env: { http_proxy: proxy.url, SPECTRAVO_PORT: String(port) } });
      expect(r.stderr).not.toContain("is already in use");
      expect(r.stdout).toContain("4/5 Starting Spectravo"); // it went on to `compose up` (the fake ends by not answering: that is the next test's business)
      expect(proxy.hits(), "the proxy must not be asked about 127.0.0.1").toBe(0);
    } finally {
      await proxy.close();
    }
  });

  it("the final health check also skips the proxy: the (fake) app answers on its port and the run succeeds", async () => {
    const proxy = await startProxy();
    try {
      const port = await freePort();
      const r = await runInstaller({
        os: LINUX,
        docker: { up: "app" },
        env: { http_proxy: proxy.url, SPECTRAVO_PORT: String(port), SPECTRAVO_WAIT_SECONDS: "20" },
      });
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("Spectravo is running.");
      expect(r.stdout).toContain(`Open Spectravo at http://127.0.0.1:${port}`);
      expect(proxy.hits()).toBe(0);
    } finally {
      await proxy.close();
    }
  });

  it("a port that IS taken is still caught (the guard did not get weaker)", async () => {
    const taken = http.createServer((_q, r) => r.end("someone else"));
    await new Promise<void>((ok) => taken.listen(0, "127.0.0.1", ok));
    const port = (taken.address() as net.AddressInfo).port;
    try {
      const r = await runInstaller({ os: LINUX, docker: { up: "ok" }, env: { SPECTRAVO_PORT: String(port) } });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(`Port ${port} is already in use by another program.`);
      expect(r.stderr).toContain(`SPECTRAVO_PORT=${port + 1} sh install.sh`);
    } finally {
      await new Promise<void>((ok) => taken.close(() => ok()));
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// D. Ports. Inside WSL, a port held by a WINDOWS program looks free to Linux (executed on a real WSL 2: curl exit 7), so the
//    installer used to start Spectravo and print "Open Spectravo at http://127.0.0.1:<port>": a Windows browser then shows the OTHER
//    program. The installer now asks Windows too (curl.exe, reached through WSL's interop) before it starts and after it is healthy.

const HEALTH = '{"ok":true,"db":"up"}';

describe("S-172 D: the port check sees Windows programs too, and each computer gets its own 'who uses it' command", { timeout: 90_000 }, () => {
  it("WSL, a Windows program answers on the port: stop BEFORE starting, say it is a Windows program, offer the next port", async () => {
    const port = await freePort();
    const r = await runInstaller({ os: WSL, docker: { up: "ok" }, curlExe: { probeRc: 0 }, env: { SPECTRAVO_PORT: String(port) } });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`Port ${port} is already in use by a program on Windows.`);
    expect(r.stderr).toContain("THAT program, not Spectravo");
    expect(r.stderr).toContain(`findstr :${port}`);
    expect(r.stderr).toContain(`SPECTRAVO_PORT=${port + 1} sh install.sh`);
    expect(r.stdout).not.toContain("Spectravo is running");
  });

  it("WSL, Windows says nobody listens (curl exit 7) and later reaches the app: no warning", async () => {
    const port = await freePort();
    const r = await runInstaller({
      os: WSL,
      docker: { up: "app" },
      curlExe: { probeRc: 7, healthBody: HEALTH },
      env: { SPECTRAVO_PORT: String(port), SPECTRAVO_WAIT_SECONDS: "20" },
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Spectravo is running.");
    expect(r.stdout).not.toContain("WARNING");
  });

  it("WSL, Linux is healthy but Windows gets another answer: the run still ends 0, with a WARNING that names both usual reasons", async () => {
    const port = await freePort();
    const r = await runInstaller({
      os: WSL,
      docker: { up: "app" },
      curlExe: { probeRc: 7, healthBody: "<html>another program</html>" },
      env: { SPECTRAVO_PORT: String(port), SPECTRAVO_WAIT_SECONDS: "20" },
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Spectravo is running.");
    expect(r.stdout).toContain(`WARNING: Spectravo runs inside WSL, but Windows did not answer at http://127.0.0.1:${port}.`);
    expect(r.stdout).toContain("another Windows program uses port");
    expect(r.stdout).toContain("localhostForwarding");
  });

  // S-204 F5 (S-194 mutant X1 survived all 106 tests: the tests only used curl exit 0 and 7). curl.exe exit codes seen with the REAL curl.exe in the
  // S-194 review: 28 = a Windows program accepted the connection and stayed silent; 56 = it accepted and closed. Both mean "something listens".
  it.each([
    [28, "accepted the connection and stayed silent"],
    [52, "answered with nothing"],
    [56, "accepted and cut the connection"],
  ])("S-204 F5: WSL, curl.exe exit %i (a Windows program %s) still counts as 'in use by a program on Windows'", async (rc) => {
    const port = await freePort();
    const r = await runInstaller({ os: WSL, docker: { up: "ok" }, curlExe: { probeRc: rc }, env: { SPECTRAVO_PORT: String(port) } });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`Port ${port} is already in use by a program on Windows.`);
    expect(r.stdout).not.toContain("Spectravo is running");
    expect(r.envText, "stopped before saving the port in .env").not.toContain(`SPECTRAVO_PORT=${port}`);
  });

  // The other way round: an exit code that does not say "something listens" must NOT block the install (we cannot tell, so we say nothing).
  it.each([1, 2, 3, 6, 7, 35, 127])("S-204 F5: WSL, curl.exe exit %i is not taken as 'a Windows program holds the port'", async (rc) => {
    const port = await freePort();
    const r = await runInstaller({
      os: WSL,
      docker: { up: "app" },
      curlExe: { probeRc: rc, healthBody: HEALTH },
      env: { SPECTRAVO_PORT: String(port), SPECTRAVO_WAIT_SECONDS: "20" },
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Spectravo is running.");
  });

  it("WSL with no curl.exe at all (interop off): nothing extra is said, the run works as before", async () => {
    const port = await freePort();
    const r = await runInstaller({ os: WSL, docker: { up: "app" }, env: { SPECTRAVO_PORT: String(port), SPECTRAVO_WAIT_SECONDS: "20" } });
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain("WARNING");
  });

  it("not WSL: a curl.exe on the PATH is never asked", async () => {
    const port = await freePort();
    const r = await runInstaller({
      os: LINUX,
      docker: { up: "app" },
      curlExe: { probeRc: 0, healthBody: "nope" },
      env: { SPECTRAVO_PORT: String(port), SPECTRAVO_WAIT_SECONDS: "20" },
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain("WARNING");
  });

  it.each([
    ["macOS", MAC, "lsof -nP -iTCP:"],
    ["Linux", LINUX, "ss -ltnp"],
    ["WSL", WSL, "ss -ltnp"],
    ["Git Bash", GITBASH, "netstat -ano | findstr :"],
    ["something else", OTHER, "netstat or lsof"],
  ] as const)("%s: a port held by a program inside this computer gets that computer's command", async (_n, os, expected) => {
    const taken = http.createServer((_q, r) => r.end("someone else"));
    await new Promise<void>((ok) => taken.listen(0, "127.0.0.1", ok));
    const port = (taken.address() as net.AddressInfo).port;
    try {
      const r = await runInstaller({ os, docker: { up: "ok" }, env: { SPECTRAVO_PORT: String(port) } });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(`Port ${port} is already in use by another program.`);
      expect(r.stderr).toContain(`To see which program uses it`);
      expect(r.stderr).toContain(expected);
    } finally {
      await new Promise<void>((ok) => taken.close(() => ok()));
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// E. A folder on the Windows drive (/mnt/c/..., seen from WSL): works (executed), but slower and `chmod 600` does nothing there.
//    The installer says so once and goes on. The real function note_if_windows_drive is sourced from install.sh (its last line cut off).

const installText = readFileSync(installPath, "utf8");
const installLines = installText.split("\n");
const lastCodeLine = installLines.filter((l) => l.trim() !== "").at(-1);
const libFile = path.join(work, "install-lib.sh");
writeFileSync(libFile, installLines.slice(0, installLines.lastIndexOf(lastCodeLine!)).join("\n") + "\n");
const shellWorks = spawnSync("sh", ["-c", "echo ok"], { encoding: "utf8" }).stdout?.trim() === "ok";

function callWithOs(osKind: string, call: string): { status: number | null; stdout: string; stderr: string } {
  const lib = libFile.split(path.sep).join("/");
  const r = spawnSync("sh", ["-c", `set -eu; . "${lib}"; os_kind=${osKind}; ${call}`], { encoding: "utf8" });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

describe.skipIf(!shellWorks)("S-172 E: the Windows-drive note (the real note_if_windows_drive)", { timeout: 60_000 }, () => {
  it.each(["/mnt/c/Users/me/spectravo", "/mnt/d", "/mnt/C/x"])("WSL, %s: one NOTE, names the folder and the way out", (dir) => {
    const r = callWithOs("wsl", `note_if_windows_drive '${dir}'`);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`NOTE: this folder is on the Windows drive (${dir}).`);
    expect(r.stdout).toContain("chmod 600");
    expect(r.stdout).toContain("cd ~");
    expect(r.stdout.trim().split("\n")).toHaveLength(5);
  });

  // S-204 F4. The old note said "cd ~ then run it again". After the install had FINISHED on /mnt/c that ends in
  // "ERROR: Spectravo is already installed in /mnt/c/..." (executed in S-194, a-r5-note-advice.log). The advice must be complete.
  it("S-204 F4: the note says when to leave (before it finishes), warns that a second install in ~ stops, and points to the move steps", () => {
    const r = callWithOs("wsl", `note_if_windows_drive '/mnt/c/Users/me/spectravo'`);
    expect(r.stdout).toMatch(/stop now \(Ctrl-C: nothing has been started yet\), cd ~/);
    expect(r.stdout).toMatch(/do NOT start another one in ~: it would stop, because this one is already installed here/);
    expect(r.stdout).toContain('docs/install.md, section "Moving an install off the Windows drive"');
    expect(r.stdout).toContain("https://github.com/dakshsawhneyy/spectravo/blob/main/docs/install.md");
    expect(r.stdout, "the old, incomplete advice").not.toMatch(/then run it again/);
  });

  it("S-204 F4: the doc has that section, with the three steps (down without -v, same .env, install.sh from ~) and a warning against -v", () => {
    const doc = readRepoFile("docs/install.md");
    const sec = doc.slice(doc.indexOf("### Moving an install off the Windows drive"), doc.indexOf("## macOS"));
    expect(sec.length).toBeGreaterThan(300);
    expect(sec).toMatch(/docker compose down\s+#/);
    expect(sec).not.toMatch(/docker compose down -v\s+#/); // the command lines never include -v
    expect(sec).toMatch(/cp \/mnt\/c\/Users\/you\/spectravo\/\.env \.env && chmod 600 \.env/);
    expect(sec).toMatch(/sh install\.sh/);
    expect(sec).toMatch(/Never run `docker compose down -v`/);
  });

  it.each([
    ["wsl", "/home/me/spectravo"],
    ["wsl", "/mnt/wsl/x"],
    ["wsl", "/mnt/cc/x"],
    ["linux", "/mnt/c/spectravo"],
    ["macos", "/mnt/c/spectravo"],
  ])("%s, %s: silent", (kind, dir) => {
    const r = callWithOs(kind, `note_if_windows_drive '${dir}'`);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
  });

  it("main calls it right after the folder is known and before anything is written", () => {
    const main = installText.slice(installText.indexOf("\nmain() {"));
    const i = main.indexOf('note_if_windows_drive "$(pwd -P)"');
    expect(i).toBeGreaterThan(main.indexOf("dir=$(pwd)"));
    expect(i).toBeLessThan(main.indexOf("pick_project"));
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// F. First install, first screen: web and worker use the image that `migrate` builds. Compose tried to PULL it first and printed
//    "Error pull access denied for <name>" twice (executed: 2 lines on Compose 2.40.3, 0 with pull_policy: never; both installs healthy).

/** The text of one service in docker-compose.yml (from `  name:` to the next service). */
function serviceBlock(compose: string, name: string): string {
  const m = new RegExp(String.raw`^  ${name}:\n([\s\S]*?)(?=^  [a-z]+:\n|^volumes:)`, "m").exec(compose);
  return m ? m[1] : "";
}

describe("S-172 F: no scary 'pull access denied' on a first install", () => {
  const compose = readRepoFile("docker-compose.yml");
  it("web and worker never pull the image that migrate builds", () => {
    for (const s of ["web", "worker"]) {
      const block = serviceBlock(compose, s);
      expect(block, `service ${s} found`).toContain("image: ${COMPOSE_PROJECT_NAME}:local");
      expect(block, `${s} has pull_policy: never`).toMatch(/^ {4}pull_policy: never\b/m);
      expect(block, `${s} must not build (migrate builds the one image)`).not.toMatch(/^ {4}build:/m);
    }
  });
  it("migrate is the one that builds, and it must be allowed to (no pull_policy: never there)", () => {
    const block = serviceBlock(compose, "migrate");
    expect(block).toMatch(/^ {4}build: \.$/m);
    expect(block).not.toMatch(/pull_policy/);
  });
  it("postgres can still be pulled (it is not built here)", () => {
    expect(serviceBlock(compose, "postgres")).not.toMatch(/pull_policy/);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// G. The words people read before they install: README + docs/install.md must stay TRUE. What cannot be proven here (macOS, Docker
//    Desktop, a plain Linux machine) must say "untested"; every error sentence the doc quotes must exist in install.sh; every
//    SPECTRAVO_* setting the docs name must exist in the installer.

describe("S-172 G: the install docs only claim what has been run", () => {
  const readme = readRepoFile("README.md");
  const doc = readRepoFile("docs/install.md");

  /** The rows of the status table in docs/install.md, as [first cell, second cell]. */
  const statusRows = doc
    .slice(doc.indexOf("## What has been tested"), doc.indexOf("## Windows 11"))
    .split("\n")
    .filter((l) => l.startsWith("|") && !l.startsWith("|---") && !l.startsWith("| Computer"))
    .map((l) => l.split("|").map((c) => c.trim()).slice(1, 3) as [string, string]);

  it("S-204 F7: the README does not say the login has no rate limiting (failed sign-ins ARE rate limited: docs/security.md 'Login rate limiting')", () => {
    expect(readme).not.toMatch(/no rate.?limiting/i);
    expect(doc).not.toMatch(/no rate.?limiting/i);
    // the paragraph that explains why the app listens on 127.0.0.1 only says what the login does have
    const why = readme.slice(readme.indexOf("The app listens on `127.0.0.1` only"));
    expect(why.slice(0, why.indexOf("Postgres"))).toMatch(/rate limited/);
    expect(why.slice(0, 600)).toContain("docs/security.md");
    expect(readRepoFile("docs/security.md")).toMatch(/## Login rate limiting/); // so the pointer leads somewhere
  });

  it("S-204 F9: ARM always says 64-bit (arm64): a 32-bit Pi system has no Next.js compiler in the lockfile", () => {
    for (const [name, text] of [["README.md", readme], ["docs/install.md", doc]] as const) {
      expect(text, name).not.toMatch(/Linux on ARM/);
      expect(text, name).toMatch(/Linux on 64-bit ARM \(arm64/);
    }
    const lock = readRepoFile("package-lock.json");
    expect(lock).toContain("@next/swc-linux-arm64-gnu");
    expect(lock).not.toMatch(/@next\/swc-linux-arm-/); // 32-bit ARM: no such package, which is why the docs say 64-bit
  });

  it("the README points to docs/install.md and says Windows means Ubuntu in WSL, not PowerShell or Git Bash", () => {
    expect(readme).toContain("docs/install.md");
    expect(readme).toMatch(/inside Ubuntu \(WSL2\)/);
    expect(readme).toMatch(/not in PowerShell or Git Bash/);
    expect(readFileSync(path.join(repoRoot, "docs/install.md"), "utf8").length).toBeGreaterThan(1000);
  });

  it("the README never says an untested computer works", () => {
    const run = readme.slice(readme.indexOf("## Run it"), readme.indexOf("### The manual way"));
    expect(run).not.toMatch(/should work|will work|works on (macOS|mac)|git-bash[^.\n]*(is|are) tested/i);
    for (const word of ["macOS", "Docker Desktop", "Linux on a plain machine"]) expect(run, word).toContain(word);
    expect(run).toMatch(/\*\*Untested:\*\*[^]*macOS/);
  });

  it("every computer that was not run says Untested or Not supported in the status table", () => {
    const mustBeUntested = ["Docker Desktop", "Ubuntu (or another Linux)", "macOS", "64-bit ARM"];
    for (const name of mustBeUntested) {
      const row = statusRows.find(([c]) => c.includes(name));
      expect(row, `a row for ${name}`).toBeDefined();
      expect(row![1], name).toMatch(/Untested/);
    }
    const gitBash = statusRows.find(([c]) => c.includes("Git Bash"));
    expect(gitBash![1]).toMatch(/Not supported/);
    // and the only row that says Tested is the one that was run
    const tested = statusRows.filter(([, s]) => /\*\*Tested/.test(s)).map(([c]) => c);
    expect(tested).toHaveLength(2);
    expect(tested[0]).toMatch(/WSL2/);
    expect(tested[1]).toMatch(/Windows drive/);
  });

  it("the doc has a Known limits list and says how long it takes with real numbers and what was not measured", () => {
    expect(doc).toContain("## Known limits");
    expect(doc).toMatch(/\*\*How long\?\*\*[^]*118 seconds[^]*not measured/);
  });

  it("every error sentence the doc quotes in its 'You see' table is in install.sh", () => {
    const part = doc.slice(doc.indexOf("## When something goes wrong"), doc.indexOf("## Known limits"));
    const firstCells = part
      .split("\n")
      .filter((l) => l.startsWith("|") && !l.startsWith("|---") && !l.startsWith("| You see"))
      .map((l) => l.split("|")[1] ?? "");
    const quoted = firstCells.flatMap((c) => [...c.matchAll(/`([^`]+)`/g)].map((m) => m[1]));
    expect(quoted.length).toBeGreaterThanOrEqual(8);
    for (const q of quoted) {
      const asInScript = q.replace(/^Port \d+/, "Port $port");
      expect(installText, `install.sh must contain: ${q}`).toContain(asInScript);
    }
  });

  it("every SPECTRAVO_* setting named in the README or the doc exists in install.sh", () => {
    const names = new Set([...(readme + doc).matchAll(/\bSPECTRAVO_[A-Z_]+\b/g)].map((m) => m[0]));
    expect(names.has("SPECTRAVO_PORT")).toBe(true);
    for (const n of names) expect(installText, n).toContain(n);
  });

  it("the commands the doc tells people to copy name real files and use the real repository address", () => {
    expect(doc).toContain("https://raw.githubusercontent.com/dakshsawhneyy/spectravo/main/install.sh");
    expect(readme).toContain("https://raw.githubusercontent.com/dakshsawhneyy/spectravo/main/install.sh");
    expect(installText).toContain("https://github.com/dakshsawhneyy/spectravo.git");
    expect(readRepoFile("docker-compose.yml")).toContain("restart: unless-stopped"); // the doc mentions it
  });

  it("S-204 F2: the docs pair each Compose package with the Docker it belongs to, and the docker.com route is labelled untested", () => {
    for (const [name, text] of [["docs/install.md", doc], ["README.md", readme]] as const) {
      for (const l of text.split("\n")) {
        if (l.includes("apt-get install docker-compose-v2")) expect(l, `${name}: docker-compose-v2 goes with docker.io`).toContain("docker.io");
        if (l.includes("apt-get install docker-compose-plugin")) expect(l, `${name}: docker-compose-plugin goes with docker-ce`).toContain("docker-ce");
      }
    }
    expect(doc).not.toMatch(/the tested way/i);
    const step2 = doc.slice(doc.indexOf("2. **Get Docker inside it.**"), doc.indexOf("3. **Open a new Ubuntu window"));
    const bullets = step2.split("\n   - ").slice(1);
    const own = bullets.find((b) => b.includes("Ubuntu's own packages")) ?? "";
    const dockerCom = bullets.find((b) => b.includes("docs.docker.com/engine/install/ubuntu")) ?? "";
    expect(own, "a bullet for Ubuntu's own packages").not.toBe("");
    expect(dockerCom, "a bullet for the docker.com route").not.toBe("");
    expect(own).toMatch(/this is the setup that was tested/);
    expect(own).toContain("apt-get install docker.io docker-compose-v2");
    expect(dockerCom).toMatch(/\*\*Untested\.\*\*/);
    expect(dockerCom).not.toMatch(/\*\*Tested|this is the setup that was tested/);
    // the status table has a row for it, and it says Untested
    const row = statusRows.find(([c]) => c.includes("docker-ce"));
    expect(row, "a status row for Docker's own apt repository").toBeDefined();
    expect(row![1]).toMatch(/Untested/);
    expect(readme).toMatch(/docker-ce[^\n]*\*\*untested\*\*/);
  });

  it("install.sh does not claim a computer it never ran on, and is executable in git", () => {
    expect(installText).not.toMatch(/works with dash \(Ubuntu\/WSL\), bash\/zsh in sh mode \(macOS\) and git-bash/);
    expect(installText).toMatch(/macOS[^\n]*has not been run/);
    const mode = git(["ls-files", "-s", "--", "install.sh"], repoRoot);
    expect(mode.startsWith("100755")).toBe(true);
  });
});

describe("S-172 H: install.sh stays plain POSIX sh (dash on Ubuntu/WSL is the strictest shell it must run in)", () => {
  const code = installText
    .split("\n")
    .filter((l) => !l.trim().startsWith("#"))
    .join("\n");

  it("starts with #!/bin/sh, has set -eu, and runs main only on the last line (a cut-off download never runs half a script)", () => {
    expect(installLines[0]).toBe("#!/bin/sh");
    expect(installText).toMatch(/^set -eu$/m);
    expect(lastCodeLine).toBe('main "$@"');
  });

  it("uses no bash-only syntax", () => {
    const banned: [string, RegExp][] = [
      ["[[ ]]", /\[\[/],
      ["local", /^\s*local\s/m],
      ["echo -e", /\becho\s+-e\b/],
      ["$'...'", /\$'/],
      ["<<<", /<<</],
      ["function keyword", /^\s*function\s+\w+/m],
      ["source", /^\s*source\s/m],
      ["== inside [ ]", /\[\s[^\]\n]*\s==\s/],
      ["arrays", /\w+=\(/],
      ["process substitution", /<\(|>\(/],
    ];
    for (const [name, re] of banned) expect(code, name).not.toMatch(re);
  });

  it.skipIf(!shellWorks)("the script parses under sh -n", () => {
    const r = spawnSync("sh", ["-n", installPath.split(path.sep).join("/")], { encoding: "utf8" });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// I. S-204 F1. A test must never ask the REAL Windows. On Linux inside WSL, install.sh runs `curl.exe` (the Windows curl) to see whether
//    a Windows program holds the port; with Spectravo itself running on Windows port 3000, A4's unedited installer tests then saw
//    "Port 3000 is already in use by a program on Windows" (4 of 23 failed, executed in WSL). vitest.config.mts now sets
//    SPECTRAVO_WINDOWS_CURL to a name that is no command, for every test. The harness still sets its own per test.

describe.skipIf(!shellWorks)("S-204 I (F1): no test can reach the real Windows curl.exe", { timeout: 60_000 }, () => {
  const stubDir = path.join(work, "winstub");
  const marker = path.join(stubDir, "asked-windows");
  mkdirSync(stubDir, { recursive: true });
  // A stand-in for curl.exe that leaves a mark and says "a Windows program answered" (exit 0). If a test ever reached the real
  // curl.exe, the real Windows would answer in just this way on a PC where something holds the port.
  writeFileSync(path.join(stubDir, "curl.exe"), `#!/bin/sh\necho asked > "${marker.split(path.sep).join("/")}"\nexit 0\n`, { mode: 0o755 });

  /** install.sh's own windows_side_answers, as on WSL, with the stand-in curl.exe first on PATH. `env` replaces the settings of this test process. */
  function askWindows(env: NodeJS.ProcessEnv): number | null {
    rmSync(marker, { force: true });
    const lib = libFile.split(path.sep).join("/");
    const stubs = stubDir.split(path.sep).join("/");
    const r = spawnSync("sh", ["-c", `set -eu; . "${lib}"; os_kind=wsl; STUBS=$(cd "${stubs}" && pwd); PATH="$STUBS:$PATH"; windows_side_answers 3000`], { encoding: "utf8", env });
    return r.status;
  }

  it("control: with the installer's own default (curl.exe), the stand-in IS asked and says the port is taken", () => {
    const env = { ...process.env };
    delete env.SPECTRAVO_WINDOWS_CURL;
    expect(askWindows(env)).toBe(0);
    expect(existsSync(marker)).toBe(true);
  });

  it("with the settings every test gets from vitest, the stand-in curl.exe is never asked", () => {
    expect(askWindows({ ...process.env })).toBe(1);
    expect(existsSync(marker), "a test run reached curl.exe").toBe(false);
  });

  it("the name vitest sets is not a command on this machine, and not curl.exe", () => {
    const name = process.env.SPECTRAVO_WINDOWS_CURL;
    expect(name, "SPECTRAVO_WINDOWS_CURL is set for tests (test.env in vitest.config.mts)").toBeTruthy();
    expect(name).not.toBe("curl.exe");
    const r = spawnSync("sh", ["-c", 'command -v "$SPECTRAVO_WINDOWS_CURL"'], { encoding: "utf8", env: { ...process.env } });
    expect(r.status, `\`command -v ${name}\` must fail`).not.toBe(0);
  });

  it("the installer harness gives every run its own Windows-curl setting: a fake one, or a name that does not exist", () => {
    const h = readRepoFile("src/repo-safety/installer-harness.ts");
    expect(h).toMatch(/SPECTRAVO_WINDOWS_CURL: o\.curlExe \? "win-curl" : "s172-no-such-windows-curl"/);
  });
});
