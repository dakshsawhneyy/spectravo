import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readRepoFile } from "./repo";

// Test 76 (D11, design 4c): the installer's APP_BASE_URL, on three starting states of .env.
//   * a NEW install (APP_BASE_URL empty, as .env.example has it) gets http://127.0.0.1:<port>, and says so;
//   * an EXISTING install with the old default (http://localhost:<port>) is changed ONLY when the installer is run again, with one printed line;
//   * a value the person chose is kept byte for byte, however odd.
// The shell function is the REAL ensure_app_base_url from install.sh: its last line (`main "$@"`) is cut off, the rest is sourced.

const installText = readRepoFile("install.sh");
const shell = (() => {
  const r = spawnSync("sh", ["-c", "echo ok"], { encoding: "utf8" });
  return r.status === 0 && r.stdout.trim() === "ok" ? "sh" : null;
})();

const work = mkdtempSync(path.join(tmpdir(), "installer-base-"));
afterAll(() => rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

const lines = installText.split("\n");
const lastCode = lines.filter((l) => l.trim() !== "").at(-1);
const libFile = path.join(work, "install-lib.sh");
writeFileSync(libFile, lines.slice(0, lines.lastIndexOf(lastCode!)).join("\n") + "\n");

type Run = { status: number | null; stdout: string; stderr: string; env: string };
let n = 0;
function run(script: string, envText: string): Run {
  const dir = path.join(work, `case-${++n}`);
  mkdirSync(dir);
  writeFileSync(path.join(dir, ".env"), envText);
  const harness = path.join(dir, "harness.sh");
  writeFileSync(harness, ["set -eu", `. "${libFile.replace(/\\/g, "/")}"`, script].join("\n"));
  const r = spawnSync(shell!, ["harness.sh"], { cwd: dir, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", env: existsSync(path.join(dir, ".env")) ? readFileSync(path.join(dir, ".env"), "utf8") : "" };
}
const value = (envText: string, name: string) => envText.split(/\r?\n/).find((l) => l.startsWith(`${name}=`))?.slice(name.length + 1);
const OTHER = "ENCRYPTION_KEY=fake-key-for-the-test-only\nSPECTRAVO_PORT=3000\n";

describe("76 / D11 (static): where the installer sets the address, and what it tells the person", () => {
  it("main calls ensure_app_base_url after the port is decided and before compose up; the old localhost rewrite is gone", () => {
    const main = installText.slice(installText.indexOf("\nmain() {"));
    const i = main.indexOf("ensure_app_base_url ");
    expect(i).toBeGreaterThan(-1);
    expect(i).toBeGreaterThan(main.indexOf("set_env_var SPECTRAVO_PORT"));
    expect(i).toBeLessThan(main.indexOf("docker compose up -d --build </dev/null"));
    expect(main).not.toContain('want_base="http://localhost');
  });
  it("the last words print the address from APP_BASE_URL, not a hard-coded localhost", () => {
    const main = installText.slice(installText.indexOf("\nmain() {"));
    expect(main).toMatch(/Open Spectravo at %s/);
    expect(main).not.toMatch(/Open http:\/\/localhost/);
  });
  it("package.json starts Next on 127.0.0.1 for dev and start (S2a, test 77 a)", () => {
    const pkg = JSON.parse(readRepoFile("package.json")) as { scripts: Record<string, string> };
    expect(pkg.scripts.dev).toBe("next dev -H 127.0.0.1");
    expect(pkg.scripts.start).toBe("next start -H 127.0.0.1");
  });
});

describe.skipIf(shell === null)("76 / D11 the three starting states of APP_BASE_URL (the real ensure_app_base_url)", { timeout: 60_000 }, () => {
  it("1. a NEW install (APP_BASE_URL= empty): 127.0.0.1 at the chosen port, one line saying so; other lines untouched", () => {
    for (const port of ["3000", "3100"]) {
      const r = run(`ensure_app_base_url ${port} ""`, `APP_BASE_URL=\n${OTHER}`);
      expect(r.status, r.stderr).toBe(0);
      expect(value(r.env, "APP_BASE_URL")).toBe(`http://127.0.0.1:${port}`);
      expect(r.env).toContain(OTHER);
      expect(r.stdout).toContain(`Set APP_BASE_URL=http://127.0.0.1:${port} in .env`);
      expect(r.stdout.split("\n").filter((l) => l.includes("APP_BASE_URL"))).toHaveLength(1);
    }
  });

  it("1b. a .env with no APP_BASE_URL line at all is the same as an empty one", () => {
    const r = run('ensure_app_base_url 3000 ""', OTHER);
    expect(value(r.env, "APP_BASE_URL")).toBe("http://127.0.0.1:3000");
  });

  it("2. an EXISTING install with the old default: untouched until the installer is run again; then ONE line says it was changed", () => {
    for (const [old, port, oldPort] of [["http://localhost:3000", "3000", "3000"], ["http://localhost:3000/", "3000", "3000"], ["http://localhost:3000", "3000", ""], ["http://localhost:3001", "3002", "3001"], ["http://localhost:3005", "3005", ""]] as const) {
      const envText = `APP_BASE_URL=${old}\n${OTHER}`;
      const r = run(`ensure_app_base_url ${port} "${oldPort}"`, envText);
      expect(r.status, r.stderr).toBe(0);
      expect(value(r.env, "APP_BASE_URL"), old).toBe(`http://127.0.0.1:${port}`);
      expect(r.env).toContain(OTHER);
      const said = r.stdout.split("\n").filter((l) => l.includes("APP_BASE_URL"));
      expect(said).toHaveLength(1);
      expect(said[0]).toContain(`Changed APP_BASE_URL from ${old} to http://127.0.0.1:${port}`);
      expect(said[0]).toContain("sign in once more");
    }
  });

  it("2b. running it a second time changes nothing and says nothing (safe to run twice)", () => {
    const r = run('ensure_app_base_url 3000 ""; cp .env first.env; ensure_app_base_url 3000 ""; cmp -s .env first.env && echo SAME', "APP_BASE_URL=http://localhost:3000\n" + OTHER);
    expect(r.stdout).toContain("SAME");
    expect(r.stdout.split("\n").filter((l) => l.includes("Changed APP_BASE_URL"))).toHaveLength(1);
  });

  it("2c. the new address already there: nothing written, nothing said", () => {
    const envText = `APP_BASE_URL=http://127.0.0.1:3000\n${OTHER}`;
    const r = run('ensure_app_base_url 3000 "3000"', envText);
    expect(r.env).toBe(envText);
    expect(r.stdout).toBe("");
  });

  it("3. a CUSTOM value is kept byte for byte, with one line saying so (https domain, a LAN address, another localhost port, a value with a path)", () => {
    for (const custom of ["https://spectravo.example.com", "http://192.168.1.5:3000", "http://localhost:8080", "http://127.0.0.1:8080", "http://localhost:3000/app", "https://example.com:8443"]) {
      const envText = `APP_BASE_URL=${custom}\n${OTHER}`;
      const r = run('ensure_app_base_url 3000 "3000"', envText);
      expect(r.status, r.stderr).toBe(0);
      expect(r.env, custom).toBe(envText);
      expect(r.stdout).toContain("APP_BASE_URL is already set in .env: keeping it.");
    }
  });

  it("3b. break-it: a custom value that merely STARTS like the old default is not rewritten (http://localhost:30000, http://localhost:3000.evil.example)", () => {
    for (const custom of ["http://localhost:30000", "http://localhost:3000.evil.example", "http://localhost.evil.example:3000"]) {
      const envText = `APP_BASE_URL=${custom}\n${OTHER}`;
      const r = run('ensure_app_base_url 3000 "3000"', envText);
      expect(r.env, custom).toBe(envText);
    }
  });

  it("4. quotes and a carriage return around the old default do not hide it (get_env_var strips them), and the rewrite is clean", () => {
    const r = run('ensure_app_base_url 3000 ""', 'APP_BASE_URL="http://localhost:3000"\r\n' + OTHER);
    expect(value(r.env, "APP_BASE_URL")).toBe("http://127.0.0.1:3000");
  });

  // S-169 F2: a first run at the default port writes APP_BASE_URL=http://127.0.0.1:3000 and does NOT save SPECTRAVO_PORT (3000 is the default),
  // so on the next run the "old port" is empty. A port change must still move the address the installer itself wrote.
  it("5 (F2). a default-port install followed by a port change: the address the installer wrote follows the new port, with one 'Changed' line", () => {
    for (const [oldPort, port] of [["", "3035"], ["", "3001"], ["3000", "3035"]] as const) {
      const envText = `APP_BASE_URL=http://127.0.0.1:3000\n${oldPort ? `SPECTRAVO_PORT=${oldPort}\n` : ""}ENCRYPTION_KEY=fake-key-for-the-test-only\n`;
      const r = run(`ensure_app_base_url ${port} "${oldPort}"`, envText);
      expect(r.status, r.stderr).toBe(0);
      expect(value(r.env, "APP_BASE_URL"), `3000 -> ${port} (old port "${oldPort}")`).toBe(`http://127.0.0.1:${port}`);
      const said = r.stdout.split("\n").filter((l) => l.includes("APP_BASE_URL"));
      expect(said).toHaveLength(1);
      expect(said[0]).toContain(`Changed APP_BASE_URL from http://127.0.0.1:3000 to http://127.0.0.1:${port}`);
      expect(said[0]).not.toContain("keeping it");
    }
  });
  it("5b (F2). the chain 3000 -> 3035 -> 3000 -> 3035: every step ends on the address of the port in use (the real function, run four times on one .env)", () => {
    const script = [
      'ensure_app_base_url 3000 ""', "cp .env a.env",
      'ensure_app_base_url 3035 ""', "cp .env b.env", // the run that moves 3000 -> 3035: SPECTRAVO_PORT was never saved at 3000, so the old port is empty (F2)
      'ensure_app_base_url 3000 "3035"', "cp .env c.env",
      'ensure_app_base_url 3035 "3000"', "cp .env d.env",
    ].join("\n");
    const dir = path.join(work, `case-${n + 1}`);
    const r = run(script, "APP_BASE_URL=\n" + OTHER.replace("SPECTRAVO_PORT=3000\n", ""));
    expect(r.status, r.stderr).toBe(0);
    const read = (f: string) => value(readFileSync(path.join(dir, f), "utf8"), "APP_BASE_URL");
    expect([read("a.env"), read("b.env"), read("c.env"), read("d.env")]).toEqual(["http://127.0.0.1:3000", "http://127.0.0.1:3035", "http://127.0.0.1:3000", "http://127.0.0.1:3035"]);
  });
  it("5c (F2). a value a PERSON wrote is still never rewritten by a port change (another host, another port, a path, http://localhost:<other>)", () => {
    for (const custom of ["http://127.0.0.1:8080", "http://localhost:8080", "http://127.0.0.1:3000/app", "http://127.0.0.1:30000", "http://127.0.0.1:3000.evil.example", "https://spectravo.example.com", "http://192.168.1.5:3000"]) {
      for (const oldPort of ["", "3000"]) {
        const envText = `APP_BASE_URL=${custom}\n${OTHER}`;
        const r = run(`ensure_app_base_url 3035 "${oldPort}"`, envText);
        expect(r.env, `${custom} (old port "${oldPort}")`).toBe(envText);
        expect(r.stdout).toContain("keeping it");
      }
    }
  });
  it("5d (F2). the old localhost form follows a port change too, whether or not the old port was saved", () => {
    for (const [cur, oldPort] of [["http://localhost:3000", ""], ["http://localhost:3000/", ""], ["http://localhost:3031", "3031"]] as const) {
      const r = run(`ensure_app_base_url 3035 "${oldPort}"`, `APP_BASE_URL=${cur}\n${OTHER}`);
      expect(value(r.env, "APP_BASE_URL"), cur).toBe("http://127.0.0.1:3035");
    }
  });

  // S-169 L1: .env from .env.example has an empty `APP_BASE_URL=` (line 40); the old README told people to append `APP_BASE_URL=http://localhost:3000`
  // at the END. get_env_var reads the LAST line (that is the one that takes effect), set_env_var used to replace the FIRST: every run said
  // "Changed" and nothing changed. Reading and writing must use the same line.
  const TWO = `APP_BASE_URL=\nENCRYPTION_KEY=fake-key-for-the-test-only\n# alerts\nAPP_BASE_URL=http://localhost:3000\n`;
  it("6 (L1). two APP_BASE_URL lines (empty first, the old README line last): the LAST line is rewritten; the next runs change nothing and say nothing", () => {
    const r = run('ensure_app_base_url 3000 ""; cp .env one.env; ensure_app_base_url 3000 ""; cp .env two.env; ensure_app_base_url 3000 "3000"; cmp -s .env one.env && cmp -s .env two.env && echo SAME', TWO);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("SAME");
    expect(r.stdout.split("\n").filter((l) => l.includes("Changed APP_BASE_URL"))).toHaveLength(1);
    expect(r.stdout.split("\n").filter((l) => l.includes("APP_BASE_URL"))).toHaveLength(1);
    // the line that takes effect (the last) is the new address; the lines around it are untouched
    expect(r.env).toBe(`APP_BASE_URL=\nENCRYPTION_KEY=fake-key-for-the-test-only\n# alerts\nAPP_BASE_URL=http://127.0.0.1:3000\n`);
  });
  it("6b (L1). what set_env_var writes is what get_env_var reads back, with one, two or three copies of the name and a missing one", () => {
    for (const text of ["A=1\n", "A=1\nB=x\nA=2\n", "A=1\nA=2\nA=3\n", "B=x\n", "", "A=1", "A=1\nAB=9\n", "AB=9\nA=1\nA_X=7\n"]) {
      const r = run('set_env_var A new; printf "[%s]" "$(get_env_var A)"', text);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout, JSON.stringify(text)).toBe("[new]");
      // exactly one line changed or added: every other line is kept byte for byte, in order
      const before = text.split("\n").filter((l) => l !== "");
      const after = r.env.split("\n").filter((l) => l !== "");
      expect(after.filter((l) => !before.includes(l))).toEqual(["A=new"]);
      for (const l of before.filter((x) => !x.startsWith("A="))) expect(after, `${l} must survive in ${JSON.stringify(text)}`).toContain(l);
    }
  });
  it("6c (L1). a person's value on the LAST line is kept (no 'Changed', no rewrite), even when an empty line comes first", () => {
    const envText = `APP_BASE_URL=\n${OTHER}APP_BASE_URL=https://spectravo.example.com\n`;
    const r = run('ensure_app_base_url 3000 "3000"', envText);
    expect(r.env).toBe(envText);
    expect(r.stdout).not.toContain("Changed");
  });
  it("6d (L1). an empty LAST line after a person's first line: the effective value is empty, so it is Set once and then stable", () => {
    const r = run('ensure_app_base_url 3000 ""; cp .env one.env; ensure_app_base_url 3000 ""; cmp -s .env one.env && echo SAME', `APP_BASE_URL=http://192.168.1.5:3000\n${OTHER}APP_BASE_URL=\n`);
    expect(r.stdout).toContain("SAME");
    expect(r.stdout.split("\n").filter((l) => l.includes("APP_BASE_URL"))).toHaveLength(1);
    expect(r.env.split("\n")[0]).toBe("APP_BASE_URL=http://192.168.1.5:3000");
    expect(value(r.env.split("\n").slice(1).join("\n"), "APP_BASE_URL")).toBe("http://127.0.0.1:3000");
  });
});

// The WHOLE install.sh (not only the function), run end to end with `docker` and `curl` replaced by two tiny shims, in one folder, several times.
// This is the Skeptic's probe S5 (S-169): a first plain run, then a port change, then back. Shims: docker answers the version questions and
// does nothing else; curl says "healthy" to the health check and "connection refused" (exit 7) to the port check.
describe.skipIf(shell === null)("76 / D11 (end to end): the real install.sh run again and again in one folder", { timeout: 120_000 }, () => {
  const shimDir = path.join(work, "shims");
  mkdirSync(shimDir, { recursive: true });
  const shimDocker = [
    "#!/bin/sh",
    'case "$*" in',
    '  "version --format {{.Server.Version}}") echo 27.3.1 ;;',
    '  "compose version --short") echo 2.29.7 ;;',
    '  *"volume inspect"*|*" inspect "*) exit 1 ;;',
    "  *) : ;;",
    "esac",
    "exit 0",
    "",
  ].join("\n");
  const shimCurl = ["#!/bin/sh", 'case "$*" in', "  *-fsS*) printf '{\"ok\":true,\"db\":\"up\"}'; exit 0 ;;", "  *) exit 7 ;;", "esac", ""].join("\n");
  writeFileSync(path.join(shimDir, "docker"), shimDocker, { mode: 0o755 });
  writeFileSync(path.join(shimDir, "curl"), shimCurl, { mode: 0o755 });

  const newFolder = (envText?: string) => {
    const dir = path.join(work, `inst-${++n}`);
    mkdirSync(dir);
    for (const f of ["install.sh", "docker-compose.yml", ".env.example", "Dockerfile"]) writeFileSync(path.join(dir, f), readRepoFile(f));
    if (envText !== undefined) writeFileSync(path.join(dir, ".env"), envText);
    return dir;
  };
  const install = (dir: string, extra: Record<string, string> = {}) => {
    const env: Record<string, string | undefined> = { ...process.env, SPECTRAVO_WAIT_SECONDS: "5", ...extra };
    for (const k of Object.keys(env)) if (/^path$/i.test(k)) delete env[k];
    env.PATH = `${shimDir}${path.delimiter}${process.env.PATH ?? process.env.Path ?? ""}`;
    for (const k of ["SPECTRAVO_PORT", "COMPOSE_PROJECT_NAME"]) if (!(k in extra)) delete env[k];
    const r = spawnSync(shell!, ["install.sh"], { cwd: dir, env: env as NodeJS.ProcessEnv, encoding: "utf8", input: "" });
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    const envText = readFileSync(path.join(dir, ".env"), "utf8");
    return { status: r.status, out, envText, base: envText.split(/\r?\n/).filter((l) => l.startsWith("APP_BASE_URL=")).at(-1)?.slice("APP_BASE_URL=".length), open: /^\s*Open Spectravo at (\S+)\s*$/m.exec(out)?.[1] };
  };

  it("S5 (F2): 3000 -> 3035 -> 3000: APP_BASE_URL and the 'Open Spectravo at' line follow the port every time", () => {
    const dir = newFolder();
    const first = install(dir);
    expect(first.status, first.out).toBe(0);
    expect(first.base).toBe("http://127.0.0.1:3000");
    expect(first.open).toBe("http://127.0.0.1:3000");
    expect(value(first.envText, "SPECTRAVO_PORT") ?? "").not.toBe("3035");

    const moved = install(dir, { SPECTRAVO_PORT: "3035" });
    expect(moved.status, moved.out).toBe(0);
    expect(value(moved.envText, "SPECTRAVO_PORT")).toBe("3035");
    expect(moved.base).toBe("http://127.0.0.1:3035");
    expect(moved.open).toBe("http://127.0.0.1:3035");
    expect(moved.out).toContain("Changed APP_BASE_URL from http://127.0.0.1:3000 to http://127.0.0.1:3035");
    expect(moved.out).not.toContain("APP_BASE_URL is already set in .env: keeping it");

    const back = install(dir, { SPECTRAVO_PORT: "3000" });
    expect(back.status, back.out).toBe(0);
    expect(back.base).toBe("http://127.0.0.1:3000");
    expect(back.open).toBe("http://127.0.0.1:3000");
    // and a plain run after that changes nothing and says nothing about APP_BASE_URL
    const again = install(dir);
    expect(again.base).toBe("http://127.0.0.1:3000");
    expect(again.out.split("\n").filter((l) => l.includes("APP_BASE_URL"))).toHaveLength(0);
  });

  it("S5b: a value a person wrote survives the same port changes, and the last line then shows THEIR address", () => {
    const dir = newFolder();
    expect(install(dir).status).toBe(0);
    const text = readFileSync(path.join(dir, ".env"), "utf8").replace(/^APP_BASE_URL=.*$/m, "APP_BASE_URL=https://spectravo.example.com");
    writeFileSync(path.join(dir, ".env"), text);
    const moved = install(dir, { SPECTRAVO_PORT: "3035" });
    expect(moved.base).toBe("https://spectravo.example.com");
    expect(moved.out).toContain("APP_BASE_URL is already set in .env: keeping it.");
    expect(moved.open).toBe("https://spectravo.example.com");
  });

  it("S4 (L1): .env from .env.example plus the old README line at the END: the first run changes it and says so once; runs 2 and 3 say nothing and the last line is the new address", () => {
    const dir = newFolder(`${readRepoFile(".env.example")}\n# alerts\nAPP_BASE_URL=http://localhost:3000\n`);
    const runs = [install(dir), install(dir), install(dir)];
    for (const r of runs) {
      expect(r.status, r.out).toBe(0);
      expect(r.base).toBe("http://127.0.0.1:3000");
      expect(r.open).toBe("http://127.0.0.1:3000");
    }
    expect(runs[0].out).toContain("Changed APP_BASE_URL from http://localhost:3000 to http://127.0.0.1:3000");
    expect(runs[1].out.split("\n").filter((l) => l.includes("APP_BASE_URL"))).toHaveLength(0);
    expect(runs[2].out.split("\n").filter((l) => l.includes("APP_BASE_URL"))).toHaveLength(0);
  });

  it("S2a (L5): an install somebody has been using (a key in .env, APP_BASE_URL empty, as the old installer left it): the run says to open the NEW address and sign in once more; a brand-new install does not say it", () => {
    const used = newFolder(`${readRepoFile(".env.example")}\nENCRYPTION_KEY=fake-key-for-the-test-only-0000000000000=\n`);
    const r = install(used);
    expect(r.status, r.out).toBe(0);
    expect(r.base).toBe("http://127.0.0.1:3000");
    expect(r.out).toContain("Set APP_BASE_URL=http://127.0.0.1:3000 in .env");
    expect(r.out).toContain("open Spectravo at http://127.0.0.1:3000 from now on (not at localhost) and sign in once more");
    expect(r.open).toBe("http://127.0.0.1:3000");
    // the second run is silent about it
    expect(install(used).out).not.toContain("from now on");
    // a brand-new install has nothing to move away from
    const fresh = install(newFolder());
    expect(fresh.out).toContain("Set APP_BASE_URL=http://127.0.0.1:3000 in .env");
    expect(fresh.out).not.toContain("from now on");
    expect(fresh.out).not.toContain("sign in once more");
  });
});
