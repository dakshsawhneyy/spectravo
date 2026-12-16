// The first thing the website and the worker do when they start (design 16a, test 58): refuse a deployment mode this build does not have.
//
// Why a function of its own: a bare `assertBootMode()` only THROWS. In the website, Next.js catches whatever `register()` throws, prints it,
// and keeps the server running: the person got "Ready" in the log and a 500 on every page (S-135 F2). So the website and the worker call this
// instead: it prints one plain sentence and ENDS THE PROCESS with exit code 1, which is what Docker shows as "exited" and what a
// restart policy or a person looking at `docker compose ps` can see.
//
// `env`, `exit` and `log` can be replaced so a test can run it without ending the test process. The two real wirings (the website's
// src/instrumentation.ts and the worker's src/worker/index.ts) are tested by starting the real processes: src/worker/boot-refusal.test.ts
// and, for the built server, scripts/check-callback-logging.mjs (run in CI).
import { assertBootMode } from "@/lib/deployment-mode";

export function bootOrExit(
  env: Record<string, string | undefined> = process.env,
  exit: (code: number) => void = (code) => process.exit(code),
  log: (line: string) => void = (line) => console.error(line),
): boolean {
  try {
    assertBootMode(env);
    return true;
  } catch (err) {
    log(`spectravo: refusing to start. ${(err as Error).message}`);
    exit(1);
    return false;
  }
}
