// S-190: vitest setup file (vitest.config.mts -> setupFiles). After every integration test file it looks at the publish queue in the
// shared test database: files that add a lot get one log line, and a file that takes the number of due jobs over the budget fails
// with a sentence that names it. Why: see queue-backlog-budget.ts. Only files named *.int.test.ts are looked at (they are the ones that
// use the database), and nothing happens without TEST_DATABASE_URL.
import { afterAll, expect } from "vitest";
import { judgeFile } from "./queue-backlog-budget";

const startedAt = Date.now();

afterAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  const file = String(expect.getState().testPath ?? "").replace(/\\/g, "/").replace(/^.*\/src\//, "src/");
  if (!url || !file.includes(".int.test.")) return;
  let verdict: Awaited<ReturnType<typeof judgeFile>>;
  try {
    const { PUBLISH_QUEUE } = await import("@/lib/queue");
    verdict = await judgeFile(file, url, PUBLISH_QUEUE, Date.now() - startedAt);
  } catch (err) {
    // A database that is gone (the restart test) must not turn into a second, confusing failure.
    process.stderr.write(`[queue-backlog] could not read the queue after ${file}: ${(err as Error).message}\n`);
    return;
  }
  if (verdict.line) process.stderr.write(verdict.line + "\n");
  if (verdict.message) throw new Error(verdict.message);
});
