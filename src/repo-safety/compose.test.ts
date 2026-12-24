import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import yaml from "js-yaml";
import { PASSWORD_EXPR, PASSWORD_MESSAGE, lintCompose } from "./compose";
import { readRepoFile, repoRoot } from "./repo";

// ---- run `docker compose` where it exists: directly (CI, Linux, macOS), or inside WSL (a Windows developer) --------
const wslPath = (p: string) => p.replace(/^([A-Za-z]):[\\/]/, (_, d: string) => `/mnt/${d.toLowerCase()}/`).replace(/\\/g, "/");
function pickRunner(): { cmd: string; pre: string[]; conv: (p: string) => string } | null {
  const direct = spawnSync("docker", ["compose", "version"], { encoding: "utf8" });
  if (direct.status === 0) return { cmd: "docker", pre: [], conv: (p) => p };
  if (process.platform === "win32") {
    const viaWsl = spawnSync("wsl", ["-e", "docker", "compose", "version"], { encoding: "utf8" });
    if (viaWsl.status === 0) return { cmd: "wsl", pre: ["-e", "docker"], conv: wslPath };
  }
  return null;
}
const runner = pickRunner();

const composeText = readRepoFile("docker-compose.yml");
const randomPassword = () => Array.from(randomBytes(40), (b) => "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"[b % 62]).slice(0, 32).join("");

describe("62h compose lint: the real file", () => {
  it("parses as YAML, has no change-me and no :- password default, and all four places use the agreed :? message", () => {
    expect(lintCompose(composeText)).toEqual([]);
    expect(composeText.split(PASSWORD_EXPR).length - 1).toBe(4); // POSTGRES_PASSWORD + three DATABASE_URL lines
  });

  it("the message has no colon-space (that would break the YAML) and names `sh install.sh`", () => {
    expect(PASSWORD_MESSAGE).not.toMatch(/:\s/);
    expect(PASSWORD_MESSAGE).toContain("sh install.sh");
    expect(PASSWORD_MESSAGE).toContain("must NOT type a new password");
  });

  it("web publishes 127.0.0.1 only, and the image runs `node server.js`", () => {
    expect(composeText).toMatch(/- "127\.0\.0\.1:\$\{SPECTRAVO_PORT:-3000\}:3000"/);
    expect(composeText).toMatch(/command: \["node", "server\.js"\]/);
  });

  // S-185 F1: the host port reaches the app. Compose fills ${SPECTRAVO_PORT} into the port mapping from the shell or .env, but the web container
  // only gets what `environment:` (or the .env file) holds; the app's Host allow-list needs the same number to accept localhost:<host port>.
  it("web gets SPECTRAVO_PORT from the same expression as the port mapping (the other services do not need it)", () => {
    const services = (yaml.load(composeText) as { services: Record<string, { environment?: Record<string, string>; ports?: string[] }> }).services;
    expect(services.web.environment?.SPECTRAVO_PORT).toBe("${SPECTRAVO_PORT:-3000}");
    expect(services.web.ports).toEqual(['127.0.0.1:${SPECTRAVO_PORT:-3000}:3000']);
  });
});

describe("62h compose lint (break-it): each bad compose file is caught", () => {
  const breakIt = (edit: (t: string) => string) => lintCompose(edit(composeText));

  it("change-me back in the POSTGRES_PASSWORD line", () => {
    const bad = breakIt((t) => t.replace(`POSTGRES_PASSWORD: ${PASSWORD_EXPR}`, "POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:-change-me}"));
    expect(bad.join("\n")).toMatch(/change-me/);
    expect(bad.join("\n")).toMatch(/postgres POSTGRES_PASSWORD does not use/);
  });

  it("change-me back in ONE of the three DATABASE_URL lines (the one the rev 2.2 design missed)", () => {
    for (const nth of [0, 1, 2]) {
      let seen = -1;
      const bad = breakIt((t) =>
        t.replace(new RegExp(`DATABASE_URL: postgres://spectravo:${PASSWORD_EXPR.replace(/[${}?]/g, "\\$&")}@`, "g"), (m) => (++seen === nth ? "DATABASE_URL: postgres://spectravo:${POSTGRES_PASSWORD:-change-me}@" : m)),
      );
      expect(bad.join("\n"), `DATABASE_URL #${nth + 1}`).toMatch(/change-me/);
    }
  });

  it("a :- default on the password with some other word than change-me", () => {
    expect(breakIt((t) => t.replace(PASSWORD_EXPR, "${POSTGRES_PASSWORD:-secret}")).join("\n")).toMatch(/":-" default/);
  });

  it("the message with a colon-space (the F3e literal) breaks the YAML and is reported", () => {
    const bad = breakIt((t) => t.replaceAll(PASSWORD_EXPR, "${POSTGRES_PASSWORD:?run sh install.sh (an existing install: do NOT type a new password)}"));
    expect(bad.join("\n")).toMatch(/does not parse as YAML/);
  });

  it("a message that forgets `sh install.sh`, or the NOT", () => {
    expect(breakIt((t) => t.replace(PASSWORD_EXPR, "${POSTGRES_PASSWORD:?password missing}")).join("\n")).toMatch(/sh install\.sh/);
    expect(breakIt((t) => t.replace(PASSWORD_EXPR, "${POSTGRES_PASSWORD:?run sh install.sh and type a password}")).join("\n")).toMatch(/must NOT type a new password/);
  });

  it("the database publishing a port, web on all interfaces", () => {
    expect(breakIt((t) => t.replace("    volumes:\n      - pgdata:/var/lib/postgresql/data", '    ports:\n      - "127.0.0.1:5432:5432"\n    volumes:\n      - pgdata:/var/lib/postgresql/data')).join("\n")).toMatch(/service "postgres" publishes ports/);
    expect(breakIt((t) => t.replace('"127.0.0.1:${SPECTRAVO_PORT:-3000}:3000"', '"${SPECTRAVO_PORT:-3000}:3000"')).join("\n")).toMatch(/must start with 127\.0\.0\.1:/);
    expect(breakIt((t) => t.replace('"127.0.0.1:${SPECTRAVO_PORT:-3000}:3000"', '"0.0.0.0:3000:3000"')).join("\n")).toMatch(/must start with 127\.0\.0\.1:/);
  });

  it("a file that is not YAML at all, and an empty one", () => {
    expect(lintCompose("services: [unclosed").join()).toMatch(/does not parse/);
    expect(lintCompose("").join()).toMatch(/no services/);
  });
});

// S-092 N3: on a developer machine without docker the 62h2 tests below skip; on CI (GitHub's runner has docker) they must RUN.
describe("62h2 a docker runner exists when CI is set", () => {
  it("fails instead of silently skipping the real compose parser tests", () => {
    if (process.env.CI) expect(runner, "CI is set but neither `docker compose` nor `wsl docker compose` works: the 62h2 tests would be skipped").not.toBeNull();
    else expect(true).toBe(true);
  });
});

describe.skipIf(runner === null)("62h2 `docker compose config` with a test .env (the real compose parser)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "compose-lint-"));
  copyFileSync(path.join(repoRoot, "docker-compose.yml"), path.join(dir, "docker-compose.yml"));
  afterAll(() => {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      /* Windows: WSL may still hold the folder as a working directory; it is a temp folder, the OS cleans it later */
    }
  });

  function config(envLines: string[], file = "docker-compose.yml") {
    const envFile = path.join(dir, `test-${Math.random().toString(36).slice(2)}.env`);
    writeFileSync(envFile, `${envLines.join("\n")}\n`);
    const r = spawnSync(runner!.cmd, [...runner!.pre, "compose", "--env-file", runner!.conv(envFile), "-f", runner!.conv(path.join(dir, file)), "config", "--format", "json"], { cwd: dir, encoding: "utf8" });
    return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  }

  it("with a project name and a password: succeeds, the password reaches the database and all three URLs, web is on 127.0.0.1", () => {
    const pw = randomPassword();
    const r = config(["COMPOSE_PROJECT_NAME=m5s2lint", `POSTGRES_PASSWORD=${pw}`]);
    expect(r.status, r.stderr.slice(0, 300)).toBe(0);
    const cfg = JSON.parse(r.stdout) as { services: Record<string, { environment?: Record<string, string>; ports?: { host_ip?: string; target: number }[] }> };
    expect(cfg.services.postgres.environment?.POSTGRES_PASSWORD).toBe(pw);
    for (const s of ["migrate", "web", "worker"]) {
      expect(cfg.services[s].environment?.DATABASE_URL, s).toBe(`postgres://spectravo:${pw}@postgres:5432/spectravo`);
      // the URL parses and gives the password back (letters and digits survive URL parsing)
      expect(new URL(cfg.services[s].environment!.DATABASE_URL).password).toBe(pw);
    }
    expect(cfg.services.web.ports?.[0]).toMatchObject({ host_ip: "127.0.0.1", target: 3000 });
    expect(cfg.services.postgres.ports).toBeUndefined();
    expect(r.stdout).not.toContain("change-me");
  });

  it("break-it: WITHOUT a password, `docker compose config` stops and says run sh install.sh", () => {
    const r = config(["COMPOSE_PROJECT_NAME=m5s2lint"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("run sh install.sh - an existing install must NOT type a new password");
  });

  it("break-it: an EMPTY password (what a fresh `cp .env.example .env` has) stops as well", () => {
    const r = config(["COMPOSE_PROJECT_NAME=m5s2lint", "POSTGRES_PASSWORD="]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("run sh install.sh");
  });

  it("break-it: a compose file with the colon-space message does not even parse in the real parser", () => {
    writeFileSync(path.join(dir, "bad.yml"), composeText.replaceAll(PASSWORD_EXPR, "${POSTGRES_PASSWORD:?run sh install.sh (an existing install: do NOT type a new password)}"));
    const r = config(["COMPOSE_PROJECT_NAME=m5s2lint", "POSTGRES_PASSWORD=abc"], "bad.yml");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/yaml|mapping|parse/i);
  });

  // S-185 F1, in the real parser. The Skeptic's repro: SPECTRAVO_PORT=3001 given ONLY in the shell reached the port mapping but not the container.
  // Here the value must reach web's environment and its published port as ONE number, from the shell, from .env, and when both disagree (shell wins in both places).
  describe("S-185 F1: SPECTRAVO_PORT reaches the web container", () => {
    const pw = randomPassword();
    type Cfg = { services: { web: { environment?: Record<string, string>; ports?: { published?: string | number; target: number }[] } } };
    /** `docker compose config` in a folder of its own with a `.env` of `dotenv` lines and `shell` variables in the environment of the command. */
    function inFolder(dotenv: string[], shell: Record<string, string>): { published: string; seen: string | undefined } {
      const d = mkdtempSync(path.join(tmpdir(), "compose-port-"));
      try {
        copyFileSync(path.join(repoRoot, "docker-compose.yml"), path.join(d, "docker-compose.yml"));
        writeFileSync(path.join(d, ".env"), `${["COMPOSE_PROJECT_NAME=m5s2lint", `POSTGRES_PASSWORD=${pw}`, ...dotenv].join("\n")}\n`);
        const pairs = Object.entries(shell).map(([k, v]) => `${k}=${v}`);
        const args = ["compose", "-f", runner!.conv(path.join(d, "docker-compose.yml")), "--project-directory", runner!.conv(d), "config", "--format", "json"];
        const r =
          runner!.cmd === "wsl"
            ? spawnSync("wsl", ["-e", "env", ...pairs, "docker", ...args], { cwd: d, encoding: "utf8" })
            : spawnSync(runner!.cmd, [...runner!.pre, ...args], { cwd: d, encoding: "utf8", env: { ...process.env, ...shell } });
        expect(r.status, (r.stderr ?? "").slice(0, 300)).toBe(0);
        const web = (JSON.parse(r.stdout) as Cfg).services.web;
        return { published: String(web.ports?.[0]?.published), seen: web.environment?.SPECTRAVO_PORT };
      } finally {
        try {
          rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        } catch {
          /* see above */
        }
      }
    }

    it("given only in the shell: the container sees it and the host port is the same number", () => {
      expect(inFolder([], { SPECTRAVO_PORT: "3001" })).toEqual({ published: "3001", seen: "3001" });
    });
    it("given only in .env: the same", () => {
      expect(inFolder(["SPECTRAVO_PORT=3002"], {})).toEqual({ published: "3002", seen: "3002" });
    });
    it("given in both: the shell wins, in the mapping AND in the container (never two different numbers)", () => {
      expect(inFolder(["SPECTRAVO_PORT=3002"], { SPECTRAVO_PORT: "3001" })).toEqual({ published: "3001", seen: "3001" });
    });
    it("not given, or an empty line in .env (what .env.example has): 3000 in both", () => {
      expect(inFolder([], {})).toEqual({ published: "3000", seen: "3000" });
      expect(inFolder(["SPECTRAVO_PORT="], {})).toEqual({ published: "3000", seen: "3000" });
    });
  });
});
