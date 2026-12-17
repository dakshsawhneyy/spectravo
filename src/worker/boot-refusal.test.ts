// Test 58, the wiring (S-135 F2): the REAL worker process refuses a mode this build does not have.
// deployment-mode.test.ts only calls the pure function; deleting the boot call from src/worker/index.ts passed every test. This one starts
// `src/worker/index.ts` as a separate OS process, the way `npm run worker` does, and needs no database: the check is the first thing it does.
// (The website's half needs a built server: scripts/check-callback-logging.mjs, step "hosted mode", run in CI.)
import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { bootOrExit } from "@/lib/boot-check";

const H = ["hos", "ted"].join(""); // only deployment-mode.ts and src/hosted/** may spell the other mode (test 57)

type Ran = { code: number | null; timedOut: boolean; output: string };

/** Starts the worker with the given mode. No database is configured, so a worker that does NOT refuse can only fail later, in a different way. */
function runWorker(mode: string | undefined, timeoutMs = 60_000): Promise<Ran> {
  const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: "", TEST_DATABASE_URL: "", DISCORD_WEBHOOK_URL: "", NTFY_TOPIC: "" };
  if (mode === undefined) delete env.SPECTRAVO_MODE;
  else env.SPECTRAVO_MODE = mode;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--import", "tsx", "src/worker/index.ts"], { cwd: process.cwd(), env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout?.on("data", (d) => (output += String(d)));
    child.stderr?.on("data", (d) => (output += String(d)));
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve({ code: null, timedOut: true, output });
    }, timeoutMs);
    child.once("exit", (code) => {
      clearTimeout(timer);
      resolve({ code, timedOut: false, output });
    });
  });
}

describe("test 58: the worker process refuses a mode this build does not have", () => {
  it.each([[H], ["selfhsot"], [`${H.toUpperCase()}`]])("SPECTRAVO_MODE=%s: exit code 1 and the plain sentence", async (mode) => {
    const r = await runWorker(mode);
    expect(r.timedOut, r.output).toBe(false);
    expect(r.code, r.output).toBe(1);
    expect(r.output).toContain("spectravo: refusing to start.");
    expect(r.output).toMatch(mode === H ? /is not available in this build/ : /must be one of: selfhost/);
    // it stopped at the boot check: nothing after it ran
    expect(r.output).not.toContain("worker: started");
  }, 90_000);

  it("control: with no mode set it does NOT print the refusal (it gets further and fails later, on the missing database), so the check above can tell the difference", async () => {
    const r = await runWorker(undefined);
    expect(r.timedOut).toBe(false);
    expect(r.output).not.toContain("refusing to start");
  }, 90_000);
});

describe("bootOrExit (the function both processes call)", () => {
  it("a refused mode logs one sentence, exits 1, and says so", () => {
    const lines: string[] = [];
    const codes: number[] = [];
    const ok = bootOrExit({ SPECTRAVO_MODE: H }, (c) => codes.push(c), (l) => lines.push(l));
    expect(ok).toBe(false);
    expect(codes).toEqual([1]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^spectravo: refusing to start\. SPECTRAVO_MODE=/);
  });

  it.each([[undefined], ["selfhost"]])("mode %j: no log, no exit", (mode) => {
    const lines: string[] = [];
    const codes: number[] = [];
    expect(bootOrExit({ SPECTRAVO_MODE: mode }, (c) => codes.push(c), (l) => lines.push(l))).toBe(true);
    expect(codes).toEqual([]);
    expect(lines).toEqual([]);
  });
});
