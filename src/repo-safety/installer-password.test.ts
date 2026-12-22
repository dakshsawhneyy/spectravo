import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readRepoFile } from "./repo";

// Test 76 (S2b; design 17.5, F3b, F3c): the installer's database password.
//   * a NEW install gets a random password that is exactly 32 characters of A-Za-z0-9 (200 runs), so it is safe inside
//     the three database URLs of docker-compose.yml;
//   * an EXISTING install keeps working: a password already in .env is never replaced, and an old database volume that was
//     made with the old public default gets that same value written into the user's own .env (never a new password);
//   * the README upgrade note exists.
// The shell functions are the REAL ones from install.sh: the last line (`main "$@"`) is cut off, the rest is sourced, and
// `docker` is replaced by a shell function that answers `docker volume ls -q` from a list the test controls.

const installText = readRepoFile("install.sh");
const shell = (() => {
  const r = spawnSync("sh", ["-c", "echo ok"], { encoding: "utf8" });
  return r.status === 0 && r.stdout.trim() === "ok" ? "sh" : null;
})();

/** The generator, as text, so a test can show that pointing it at the base64 key routine is caught. */
function generatorBody(text: string): string {
  const m = text.match(/^gen_db_password\(\) \{\n([\s\S]*?)\n\}\n/m);
  return m ? m[1] : "";
}

/** Plain-words problems with the generator source (empty list = fine). */
function lintGenerator(text: string): string[] {
  const body = generatorBody(text);
  if (!body) return ["gen_db_password() is missing from install.sh"];
  const problems: string[] = [];
  // every line that produces bytes from a base64/hex routine must be filtered down to A-Za-z0-9 on the same line
  for (const line of body.split("\n")) {
    if (/openssl rand|base64|xxd|\bod -|hexdump/.test(line) && !/tr -dc 'A-Za-z0-9'/.test(line)) {
      problems.push(`unfiltered random source in the password generator: ${line.trim()}`);
    }
  }
  if (!/\*\[!A-Za-z0-9\]\*\)/.test(body)) problems.push("the generator does not reject a result that has a character outside A-Za-z0-9");
  if (!/-ne 32/.test(body) && !/-eq 32/.test(body)) problems.push("the generator does not insist on exactly 32 characters");
  if (/gen_key|ENCRYPTION_KEY/.test(body)) problems.push("the generator touches the ENCRYPTION_KEY routine");
  return problems;
}

const work = mkdtempSync(path.join(tmpdir(), "installer-pw-"));
afterAll(() => rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

const lines = installText.split("\n");
const lastCode = lines.filter((l) => l.trim() !== "").at(-1);

/** install.sh without its last line, so sourcing it defines the functions and runs nothing. */
const lib = lines.slice(0, lines.lastIndexOf(lastCode!)).join("\n") + "\n";
const libFile = path.join(work, "install-lib.sh");
writeFileSync(libFile, lib);

type Run = { status: number | null; stdout: string; stderr: string; env: string };
let n = 0;
/**
 * Run `script` (shell text) in a fresh folder that holds a .env made from `envText`, with the real install.sh functions
 * loaded and a fake `docker`. `volumes` is what `docker volume ls -q` prints; dockerFails makes it exit 1.
 */
function run(script: string, opts: { envText?: string; volumes?: string[]; dockerFails?: boolean } = {}): Run {
  const dir = path.join(work, `case-${++n}`);
  mkdirSync(dir);
  if (opts.envText !== undefined) writeFileSync(path.join(dir, ".env"), opts.envText);
  const harness = path.join(dir, "harness.sh");
  writeFileSync(
    harness,
    [
      "set -eu",
      `. "${libFile.replace(/\\/g, "/")}"`,
      "docker() {",
      '  if [ "${1:-} ${2:-} ${3:-}" = "volume ls -q" ]; then',
      '    [ "${FAKE_DOCKER_FAILS:-no}" = no ] || return 1',
      '    for v in $FAKE_VOLUMES; do printf "%s\\n" "$v"; done',
      "    return 0",
      "  fi",
      "  return 1",
      "}",
      script,
    ].join("\n"),
  );
  const r = spawnSync(shell!, ["harness.sh"], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, FAKE_VOLUMES: (opts.volumes ?? []).join(" "), FAKE_DOCKER_FAILS: opts.dockerFails ? "yes" : "no" },
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", env: existsSync(path.join(dir, ".env")) ? readFileSync(path.join(dir, ".env"), "utf8") : "" };
}
const envValue = (envText: string, name: string) => envText.split(/\r?\n/).find((l) => l.startsWith(`${name}=`))?.slice(name.length + 1);

describe("76 (static) the generator is not the base64 key routine", () => {
  it("the real generator passes the lint, and the installer calls ensure_db_password after .env exists and before compose up", () => {
    expect(lintGenerator(installText)).toEqual([]);
    const main = installText.slice(installText.indexOf("\nmain() {"));
    const iEnsure = main.indexOf("ensure_db_password");
    expect(iEnsure).toBeGreaterThan(-1);
    expect(iEnsure).toBeGreaterThan(main.indexOf("set_env_var ENCRYPTION_KEY"));
    expect(iEnsure).toBeLessThan(main.indexOf("docker compose up -d --build </dev/null"));
  });

  it("break-it: pointing the generator at `openssl rand -base64 32` (the ENCRYPTION_KEY style) is caught", () => {
    const bad = installText.replace(/pw=\$\(LC_ALL=C tr -dc 'A-Za-z0-9' <\/dev\/urandom[^\n]*\n/, "pw=$(openssl rand -base64 32)\n");
    expect(bad).not.toBe(installText);
    expect(lintGenerator(bad).join("\n")).toMatch(/unfiltered random source/);
  });

  it("break-it: dropping the character check, or the length check, is caught", () => {
    expect(lintGenerator(installText.replace("*[!A-Za-z0-9]*) pw=\"\" ;;", "*) : ;;")).join("\n")).toMatch(/outside A-Za-z0-9/);
    expect(lintGenerator(installText.replaceAll('-ne 32', '-ne 16').replaceAll('-eq 32', '-eq 16')).join("\n")).toMatch(/exactly 32/);
  });
});

describe.skipIf(shell === null)("76 the generated password (the real install.sh function, run in sh)", { timeout: 120_000 }, () => {
  // 200 runs take a few seconds in git-bash on Windows (slow process start), under a second in Linux dash
  let cached: Run | null = null;
  const twoHundred = () => (cached ??= run('i=0; while [ "$i" -lt 200 ]; do gen_db_password; printf "\\n"; i=$((i+1)); done'));

  it("200 runs: every password matches ^[A-Za-z0-9]{32}$, and they are all different", () => {
    const r = twoHundred();
    expect(r.status, r.stderr).toBe(0);
    const pws = r.stdout.split("\n").filter(Boolean);
    expect(pws).toHaveLength(200);
    for (const pw of pws) expect(pw).toMatch(/^[A-Za-z0-9]{32}$/);
    expect(new Set(pws).size).toBe(200);
    // not only letters or only digits (a crude check that the whole alphabet is in play across 200 x 32 characters)
    const all = pws.join("");
    expect(all).toMatch(/[A-Z]/);
    expect(all).toMatch(/[a-z]/);
    expect(all).toMatch(/[0-9]/);
  });

  it("URL round trip: the three compose DATABASE_URL forms and the host form parse with Node's URL and give the password back", () => {
    const r = twoHundred();
    const compose = readRepoFile("docker-compose.yml");
    const forms = compose.match(/postgres:\/\/spectravo:\$\{POSTGRES_PASSWORD:\?[^}]*\}@postgres:5432\/spectravo/g) ?? [];
    expect(forms).toHaveLength(3); // migrate, web, worker
    for (const pw of r.stdout.split("\n").filter(Boolean)) {
      for (const form of [...forms, "postgres://spectravo:${POSTGRES_PASSWORD:?x}@localhost:5432/spectravo"]) {
        const url = new URL(form.replace(/\$\{POSTGRES_PASSWORD:\?[^}]*\}/, pw));
        expect(url.password).toBe(pw);
        expect(url.username).toBe("spectravo");
        expect(url.hostname).toMatch(/^(postgres|localhost)$/);
      }
    }
  });
});

describe.skipIf(shell === null)("76 the three starting states of .env (the real ensure_db_password, fake docker)", () => {
  const KEY_LINE = "ENCRYPTION_KEY=fake-key-for-the-test-only";

  it("1. a fresh clone (empty POSTGRES_PASSWORD=, no database volume): a random 32-character password is written to .env and is not printed", () => {
    const r = run('project=m5test; ensure_db_password', { envText: `COMPOSE_PROJECT_NAME=m5test\nPOSTGRES_PASSWORD=\n${KEY_LINE}\n`, volumes: [] });
    expect(r.status, r.stderr).toBe(0);
    const pw = envValue(r.env, "POSTGRES_PASSWORD");
    expect(pw).toMatch(/^[A-Za-z0-9]{32}$/);
    expect(envValue(r.env, "ENCRYPTION_KEY")).toBe("fake-key-for-the-test-only"); // other lines untouched
    expect(r.stdout + r.stderr).not.toContain(pw!);
    expect(r.stdout).toMatch(/Generated a random database password/);
  });

  it("1b. a fresh clone whose .env has no POSTGRES_PASSWORD line at all, or still the old change-me, and no volume: random", () => {
    for (const envText of [`COMPOSE_PROJECT_NAME=m5test\n${KEY_LINE}\n`, `COMPOSE_PROJECT_NAME=m5test\nPOSTGRES_PASSWORD=change-me\n${KEY_LINE}\n`]) {
      const r = run("project=m5test; ensure_db_password", { envText, volumes: [] });
      expect(r.status, r.stderr).toBe(0);
      expect(envValue(r.env, "POSTGRES_PASSWORD")).toMatch(/^[A-Za-z0-9]{32}$/);
    }
  });

  it("2. an EXISTING install (volume <project>_pgdata exists) with no password in .env: the old default is written back, never a new password", () => {
    for (const envText of [`COMPOSE_PROJECT_NAME=m5test\n${KEY_LINE}\n`, `COMPOSE_PROJECT_NAME=m5test\nPOSTGRES_PASSWORD=\n${KEY_LINE}\n`]) {
      const r = run("project=m5test; ensure_db_password", { envText, volumes: ["other_pgdata", "m5test_pgdata", "m5test_pgdata_old"] });
      expect(r.status, r.stderr).toBe(0);
      expect(envValue(r.env, "POSTGRES_PASSWORD")).toBe("change-me");
      expect(r.stdout).toMatch(/existing database/);
      expect(r.stdout).toMatch(/Do not just type a new one/);
      expect(r.stdout).toMatch(/ALTER USER/);
    }
  });

  it("2b. a different project's volume does not count: it is a fresh install", () => {
    const r = run("project=m5test; ensure_db_password", { envText: `POSTGRES_PASSWORD=\n`, volumes: ["spectravo_pgdata", "m5test2_pgdata", "xm5test_pgdata"] });
    expect(envValue(r.env, "POSTGRES_PASSWORD")).toMatch(/^[A-Za-z0-9]{32}$/);
  });

  it("3. a password already in .env is kept byte for byte, with or without an existing volume, and never printed", () => {
    for (const volumes of [[], ["m5test_pgdata"]]) {
      const mine = "MyOwnPassword1234";
      const envText = `COMPOSE_PROJECT_NAME=m5test\nPOSTGRES_PASSWORD=${mine}\n${KEY_LINE}\n`;
      const r = run("project=m5test; ensure_db_password; ensure_db_password", { envText, volumes });
      expect(r.status, r.stderr).toBe(0);
      expect(r.env).toBe(envText);
      expect(r.stdout).not.toContain(mine);
      expect(r.stdout).toMatch(/keeping it/);
    }
  });

  it("3b. running it twice on a fresh install does not change the generated password (safe to run twice)", () => {
    const r = run('project=m5test; ensure_db_password; a=$(sed -n "s/^POSTGRES_PASSWORD=//p" .env); ensure_db_password; b=$(sed -n "s/^POSTGRES_PASSWORD=//p" .env); [ "$a" = "$b" ] && echo SAME', { envText: "POSTGRES_PASSWORD=\n", volumes: [] });
    expect(r.stdout).toContain("SAME");
  });

  it("4. break-it: when Docker cannot say which volumes exist, it stops and changes nothing (guessing could lock an install out)", () => {
    const envText = `COMPOSE_PROJECT_NAME=m5test\n${KEY_LINE}\n`;
    const r = run("project=m5test; ensure_db_password", { envText, volumes: ["m5test_pgdata"], dockerFails: true });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/Could not ask Docker/);
    expect(r.env).toBe(envText);
  });
});

describe("76 / F3c the README tells an existing install to run sh install.sh and not to type a new password", () => {
  const readme = readRepoFile("README.md");
  it("has the upgrade note, and the manual way says there is no default password", () => {
    expect(readme).toMatch(/Upgrading an install you made before the database password change/);
    expect(readme).toMatch(/Run `sh install.sh` again in the same folder/);
    expect(readme).toMatch(/Do not type a new password yourself/);
    expect(readme).toMatch(/there is no default: docker compose stops without one/);
  });
});

