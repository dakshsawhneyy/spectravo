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
};

export function startWorker(env: Record<string, string | undefined>): WorkerProcess {
  const dir = mkdtempSync(join(tmpdir(), "spectravo-worker-"));
  const child = spawn(process.execPath, ["--import", "tsx", "src/worker/index.ts"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      WORKER_HEARTBEAT_FILE: join(dir, "alive"),
      // alerts only when a test asks for them
      DISCORD_WEBHOOK_URL: "",
      NTFY_TOPIC: "",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout?.on("data", (d) => (out += String(d)));
  child.stderr?.on("data", (d) => (out += String(d)));
  let exited = false;
  const exitPromise = new Promise<void>((r) =>
    child.once("exit", () => {
      exited = true;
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
    async stop() {
      if (!exited) child.kill("SIGTERM");
      await Promise.race([exitPromise, new Promise((r) => setTimeout(r, 30_000))]);
      if (!exited) await this.kill9();
    },
  };
}
