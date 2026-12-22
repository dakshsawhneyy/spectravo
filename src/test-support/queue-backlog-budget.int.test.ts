import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { judgeFile } from "./queue-backlog-budget";
import { PUBLISH_QUEUE } from "@/lib/queue";

// S-190: the reading half of the publish-queue backlog guard, against a real Postgres (TEST_DATABASE_URL, already migrated):
// it counts DUE jobs that have not run (a job that is completed, or due later, does not count) and the jobs added by this file.
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("queue backlog guard: the reading (Postgres)", () => {
  const pool = new pg.Pool({ connectionString: url, max: 2 });
  const marker = `s190-${randomUUID()}`;
  const queue = PUBLISH_QUEUE;
  const insert = (n: number, state: string, startAfter: string) =>
    pool.query(
      "insert into pgboss.job (name, data, state, start_after) select $1, jsonb_build_object('s190', $2::text), $3::pgboss.job_state, now() + $4::interval from generate_series(1, $5::int)",
      [queue, marker, state, startAfter, n],
    );
  afterAll(async () => {
    await pool.query("delete from pgboss.job where name = $1 and data->>'s190' = $2", [queue, marker]);
    await pool.end();
  });

  it("counts due created jobs, ignores completed ones and ones due later; fails the file once the total passes the budget and says how many it added", async () => {
    const before = await judgeFile("src/lib/x.int.test.ts", url!, queue, 60_000, 1_000_000);
    const startedAt = Date.now();
    await insert(12, "created", "-1 minute"); // due, not run: counts
    await insert(5, "completed", "-1 minute"); // already run: does not count
    await insert(7, "created", "1 hour"); // due later: does not count
    const after = await judgeFile("src/lib/x.int.test.ts", url!, queue, Date.now() - startedAt + 2_000, 1_000_000);
    expect(after.reading.dueTotal - before.reading.dueTotal).toBe(12);
    expect(after.reading.addedByThisFile).toBeGreaterThanOrEqual(24); // all three inserts were made inside the window
    expect(after.message).toBeNull();
    // the same reading against a budget that is one lower than the total: the file fails, the sentence has the numbers
    const tight = await judgeFile("src/lib/x.int.test.ts", url!, queue, Date.now() - startedAt + 2_000, after.reading.dueTotal - 1);
    expect(tight.message).toContain(`${after.reading.dueTotal} due publish jobs`);
    expect(tight.message).toContain("src/lib/x.int.test.ts");
    // a window that starts after the inserts does not count them as added by this file
    await new Promise((r) => setTimeout(r, 1_100));
    const later = await judgeFile("src/lib/x.int.test.ts", url!, queue, 500, 1_000_000);
    expect(later.reading.addedByThisFile).toBe(0);
  });
});
