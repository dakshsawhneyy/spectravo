// Runs once when the website starts, before it answers anything (Next.js instrumentation hook).
//
// M5 (design 16a, test 58): a self-host build refuses SPECTRAVO_MODE=hosted, and any value it does not know, instead of starting in a
// mode it does not have. The check itself is in src/lib/deployment-mode.ts, the one file that reads the variable.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { assertBootMode } = await import("@/lib/deployment-mode");
    assertBootMode();
  }
}
