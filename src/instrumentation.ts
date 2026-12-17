// Runs once when the website starts, before it answers anything (Next.js instrumentation hook).
//
// M5 (design 16a, test 58): a self-host build refuses SPECTRAVO_MODE=hosted, and any value it does not know, instead of starting in a
// mode it does not have. The check itself is in src/lib/deployment-mode.ts, the one file that reads the variable.
//
// It must END the process, not just throw: Next.js catches an error thrown from register(), prints it, and keeps serving (a bare 500 on
// every page and a container that Docker calls "running"). bootOrExit() prints the sentence and exits with code 1 (S-135 F2).
// Tested by starting the real built server: scripts/check-callback-logging.mjs (step "hosted mode", run in CI).
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { bootOrExit } = await import("@/lib/boot-check");
    bootOrExit();
  }
}
