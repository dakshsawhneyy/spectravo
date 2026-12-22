// Test helper for src/repo-safety/installer-os.test.ts (S-172). Nothing here ships.
// It runs the REAL install.sh in a throw-away folder with FAKE `docker`, `uname`, `curl.exe`, ... in front of PATH,
// so the messages a stranger sees on macOS, Windows (WSL, Git Bash) and Linux can be checked on any machine, in CI too.
// No real Docker is started, nothing is installed, no network call is made (the fake app only listens on 127.0.0.1).
import { spawn } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { repoRoot } from "./repo";

/** The installer under test. S172_INSTALL_SH lets a mutation run point at an edited copy without touching the real file. */
export const installPath = process.env.S172_INSTALL_SH ? path.resolve(process.env.S172_INSTALL_SH) : path.join(repoRoot, "install.sh");

const fwd = (p: string) => p.replace(/\\/g, "/");

export type FakeDocker = {
  /** What `docker version --format ...` prints (default 29.0.0). */
  version?: string;
  /** If set, `docker version` fails and prints this on stderr (daemon down, permission denied, ...). */
  versionError?: string;
  /** What `docker compose version --short` prints; "none" = the plugin is missing (default 2.40.3). */
  compose?: string;
  /** `docker compose up`: "ok" (default, nothing starts), "fail" (exit 1), or "app" (starts a tiny fake Spectravo on the port). */
  up?: "ok" | "fail" | "app";
};

export type Opts = {
  /** Fake `uname`: [`uname -s`, `uname -r`]. Always set it: the real one differs per machine. */
  os: [string, string];
  /** null = no `docker` at all. */
  docker: FakeDocker | null;
  /** A separate old-style `docker-compose` command; its `--version` line. */
  oldCompose?: string;
  /**
   * A fake Windows curl, installed as `win-curl` and selected with SPECTRAVO_WINDOWS_CURL (what curl.exe is for WSL through Windows interop). probeRc = its exit code for the "is the port taken?" request
   * (7 = nobody listens, 0 = a Windows program answered); healthBody/healthRc = what it gets from /api/health after the start.
   */
  curlExe?: { probeRc: number; healthBody?: string; healthRc?: number };
  env?: Record<string, string>;
  /** Text of .env before the run (default: none, as a fresh clone). */
  envFile?: string;
  /** Extra stub files: name -> shell script text. */
  stubs?: Record<string, string>;
};

export type Result = { status: number | null; stdout: string; stderr: string; dir: string; envText: string };

let counter = 0;
const root = mkdtempSync(path.join(tmpdir(), "installer-os-run-"));
export function cleanupHarness(): void {
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

const APP = `import http from "node:http";
import { existsSync } from "node:fs";
const [port, stop] = process.argv.slice(2);
const s = http.createServer((q, r) => { r.setHeader("content-type", "application/json"); r.end(q.url === "/api/health" ? '{"ok":true,"db":"up"}' : "{}"); });
s.listen(Number(port), "127.0.0.1");
const t = setInterval(() => { if (existsSync(stop)) { clearInterval(t); s.close(); process.exit(0); } }, 200);
setTimeout(() => process.exit(0), 40000).unref?.();
`;

function dockerStub(d: FakeDocker, caseDir: string): string {
  const compose = d.compose ?? "2.40.3";
  const up =
    d.up === "fail"
      ? "echo 'fake: compose up failed' >&2; exit 1"
      : d.up === "app"
        ? `"${fwd(process.execPath)}" "${fwd(caseDir)}/fake-app.mjs" "$SPECTRAVO_PORT" "${fwd(caseDir)}/stop" >/dev/null 2>&1 </dev/null &\n      exit 0`
        : "exit 0";
  return `#!/bin/sh
# fake docker (tests only)
case "$1" in
  version)
    ${d.versionError ? `echo '${d.versionError.replace(/'/g, "'\\''")}' >&2; exit 1` : `echo '${d.version ?? "29.0.0"}'; exit 0`} ;;
  compose)
    case "$2" in
      version) ${compose === "none" ? "exit 1" : `echo '${compose}'; exit 0`} ;;
      up) ${up} ;;
      *) exit 0 ;;
    esac ;;
  volume) [ "$2" = inspect ] && exit 1; exit 0 ;;
  inspect) exit 1 ;;
  *) exit 0 ;;
esac
`;
}

export async function runInstaller(o: Opts): Promise<Result> {
  const dir = path.join(root, `case-${++counter}`);
  const bin = path.join(dir, "bin");
  const repo = path.join(dir, "repo");
  mkdirSync(bin, { recursive: true });
  mkdirSync(repo, { recursive: true });
  for (const f of ["docker-compose.yml", ".env.example", "Dockerfile"]) copyFileSync(path.join(repoRoot, f), path.join(repo, f));
  if (o.envFile !== undefined) writeFileSync(path.join(repo, ".env"), o.envFile);
  const stub = (name: string, text: string) => {
    writeFileSync(path.join(bin, name), text);
    chmodSync(path.join(bin, name), 0o755);
  };
  stub("uname", `#!/bin/sh\ncase "$1" in -r) echo '${o.os[1]}' ;; *) echo '${o.os[0]}' ;; esac\n`);
  if (o.docker) {
    stub("docker", dockerStub(o.docker, dir));
    writeFileSync(path.join(dir, "fake-app.mjs"), APP);
  }
  if (o.oldCompose) stub("docker-compose", `#!/bin/sh\necho '${o.oldCompose}'\n`);
  if (o.curlExe) {
    const body = (o.curlExe.healthBody ?? "").replace(/'/g, "'\\''");
    stub(
      "win-curl",
      `#!/bin/sh\nfor a in "$@"; do case "$a" in */api/health) printf '%s' '${body}'; exit ${o.curlExe.healthRc ?? 0} ;; esac; done\nexit ${o.curlExe.probeRc}\n`,
    );
  }
  for (const [name, text] of Object.entries(o.stubs ?? {})) stub(name, text);

  // The runner makes the PATH. With no fake docker, PATH holds ONLY wrappers for the few real tools the first steps need, so a real
  // docker on this machine (CI, a developer) cannot leak in. Otherwise the fakes come first and the real PATH follows.
  const run = `
STUBS=$(cd "$S172_STUBS" && pwd)
REAL_SH=$(command -v sh)
if [ -n "\${S172_ISOLATED:-}" ]; then
  W="$S172_DIR/wrap"; mkdir -p "$W"
  for t in curl head sed tr grep cat sort awk date sleep printf; do
    p=$(command -v $t 2>/dev/null || true)
    [ -n "$p" ] && [ ! -e "$STUBS/$t" ] && { printf '#!/bin/sh\\nexec "%s" "$@"\\n' "$p" > "$W/$t"; chmod +x "$W/$t"; }
  done
  PATH="$STUBS:$(cd "$W" && pwd)"
else
  PATH="$STUBS:$PATH"
fi
export PATH
exec "$REAL_SH" "$S172_INSTALL"
`;
  writeFileSync(path.join(dir, "run.sh"), run);

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    S172_STUBS: fwd(bin),
    S172_DIR: fwd(dir),
    S172_INSTALL: fwd(installPath),
    SPECTRAVO_WAIT_SECONDS: "3",
    // A fake Windows curl called win-curl (a file called curl.exe would also answer to plain `curl` in Git Bash); with none, point at a name that does not exist
    // so a REAL curl.exe on this machine is never asked.
    SPECTRAVO_WINDOWS_CURL: o.curlExe ? "win-curl" : "s172-no-such-windows-curl",
    ...(o.docker ? {} : { S172_ISOLATED: "1" }),
    ...(o.env ?? {}),
  };
  // A developer's own settings must not leak into the run.
  for (const k of ["COMPOSE_PROJECT_NAME", "SPECTRAVO_PORT", "http_proxy", "HTTP_PROXY", "https_proxy", "HTTPS_PROXY", "all_proxy", "ALL_PROXY"]) {
    if (!(o.env && k in o.env)) delete env[k];
  }

  const child = spawn("sh", [fwd(path.join(dir, "run.sh"))], { cwd: repo, env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d: Buffer) => (stdout += d));
  child.stderr.on("data", (d: Buffer) => (stderr += d));
  const status = await new Promise<number | null>((resolve) => child.on("close", (c: number | null) => resolve(c)));
  writeFileSync(path.join(dir, "stop"), "x"); // lets a fake app exit
  const envFile = path.join(repo, ".env");
  return { status, stdout, stderr, dir: repo, envText: existsSync(envFile) ? readFileSync(envFile, "utf8") : "" };
}
