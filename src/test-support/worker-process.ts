// Starts the REAL worker (src/worker/index.ts) as a separate OS process, for the break-it tests that
// need a real process: kill -9 in the middle of a publish, two workers racing, Postgres restarting
// under a running worker. Test-only.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type WorkerProcess = {
  child: ChildProcess;
  /** Everything the worker printed so far (stdout + stderr). */
  output(): string;
  /** Resolves when the output matches, rejects after `timeoutMs`. */
  waitFor(pattern: RegExp, timeoutMs?: number): Promise<void>;
  alive(): boolean;
  /** kill -9: no shutdown handler, no drain, nothing. */
  kill9(): Promise<void>;
  /** SIGTERM and wait (a normal `docker stop`). On Windows there are no signals: this is the same as kill9. */
  stop(): Promise<void>;
  /**
   * [S-305 L4] A normal stop that also works on Windows: the worker's OWN shutdown handler (the code SIGTERM runs) is started through the IPC channel, and its exit code
   * comes back (null if it did not exit within `timeoutMs`). The worker listens for the message only when NODE_ENV is "test" (src/worker/index.ts).
   */
  shutdown(timeoutMs?: number): Promise<number | null>;
};

// S-299: the worker now also READS Bluesky for the Analytics page, for every Bluesky connection in the database, and this process lives in a database that the
// other tests leave connections in. So a worker started by a test is walled in twice: (1) its Bluesky read host is a closed loopback port unless the test names
// a fake, and (2) every socket to a host that is not loopback (or the test Postgres) is refused before any lookup (loopback-only-sockets.cjs).
const GUARD = join(process.cwd(), "src", "test-support", "loopback-only-sockets.cjs").split(String.fromCharCode(92)).join("/"); // forward slashes: NODE_OPTIONS reads backslashes as escapes
const dbHost = (url: string | undefined): string => {
  try {
    return url ? new URL(url).hostname : "";
  } catch {
    return "";
  }
};

export function startWorker(env: Record<string, string | undefined>): WorkerProcess {
  const dir = mkdtempSync(join(tmpdir(), "spectravo-worker-"));
  const databaseUrl = env.DATABASE_URL ?? process.env.DATABASE_URL ?? process.env.TEST_DATABASE_URL;
  const child = spawn(process.execPath, ["--import", "tsx", "src/worker/index.ts"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      WORKER_HEARTBEAT_FILE: join(dir, "alive"),
      // alerts only when a test asks for them
      DISCORD_WEBHOOK_URL: "",
      NTFY_TOPIC: "",
      NODE_ENV: "test",
      BLUESKY_APPVIEW_URL: "http://127.0.0.1:9",
      A6_ALLOW_HOSTS: [process.env.A6_ALLOW_HOSTS, dbHost(databaseUrl)].filter(Boolean).join(","),
      NODE_OPTIONS: [process.env.NODE_OPTIONS, `--require ${GUARD}`].filter(Boolean).join(" "),
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  let out = "";
  child.stdout?.on("data", (d) => (out += String(d)));
  child.stderr?.on("data", (d) => (out += String(d)));
  let exited = false;
  let exitCode: number | null = null;
  const exitPromise = new Promise<void>((r) =>
    child.once("exit", (code) => {
      exited = true;
      exitCode = code;
      r();
    }),
  );

  return {
    child,
    output: () => out,
    alive: () => !exited,
    async waitFor(pattern, timeoutMs = 30_000) {
      const t0 = Date.now();
      while (!pattern.test(out)) {
        if (exited) throw new Error(`worker exited before printing ${pattern}. Output:\n${out}`);
        if (Date.now() - t0 > timeoutMs) throw new Error(`worker did not print ${pattern} within ${timeoutMs} ms. Output:\n${out}`);
        await new Promise((r) => setTimeout(r, 100));
      }
    },
    async kill9() {
      if (!exited) child.kill("SIGKILL");
      await exitPromise;
    },
    async shutdown(timeoutMs = 40_000) {
      if (!exited) child.send("spectravo:shutdown");
      await Promise.race([exitPromise, new Promise((r) => setTimeout(r, timeoutMs))]);
      return exited ? exitCode : null;
    },
    async stop() {
      if (!exited) child.kill("SIGTERM");
      await Promise.race([exitPromise, new Promise((r) => setTimeout(r, 30_000))]);
      if (!exited) await this.kill9();
    },
  };
}
