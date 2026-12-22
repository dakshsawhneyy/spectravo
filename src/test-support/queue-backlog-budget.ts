// S-190: the budget for publish jobs that test files leave behind in the shared test database, and the one function that judges it.
//
// Why a budget exists. Every integration test that schedules or posts something puts a job on the "publish-variant" queue, and
// almost none of them runs a worker, so the job stays `created` and due. All test files share one database, so the jobs pile up
// for the whole run (a full run of the suite ended with ~300). The test "through the real queue" (publish.int.test.ts) starts a
// real worker and waits for ITS job, and a queue is first-in-first-out: it first has to run every due job that is ahead of it.
// With one job per 0.5 s poll, 100 jobs ahead took 50 s and the 30 s wait ran out (main CI went red on 0bb8269).
// That test now drains in batches and is measured to finish with a backlog of DUE_BACKLOG_BUDGET in well under its wait
// (numbers: work/builder/s190-report.md), so this is the line a test run may not cross. A file that crosses it fails (setup file
// queue-backlog-guard.ts) with a sentence naming it, instead of a later, unrelated test timing out.
//
// To stay under it, a test file that enqueues should delete the pgboss.job rows it made in its own afterAll
// (`delete from pgboss.job where name = $1 and data->>'variantId' = any($2)`), the way a few files already do.

import pg from "pg";

/** How many due, not yet run publish jobs may be waiting in the test database after any one test file. */
export const DUE_BACKLOG_BUDGET = 1000;

/** A file that adds at least this many jobs gets one line in the log, even when the total is under the budget. */
export const ADDED_WARN_AT = 40;

export type BacklogReading = { dueTotal: number; addedByThisFile: number };

/** Reads the queue with its own connection (the test's own pool is closed by now). The database's clock is used for "added by this file". */
export async function readBacklog(url: string, queue: string, sinceMs: number): Promise<BacklogReading> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const r = await client.query(
      `select count(*) filter (where state in ('created', 'retry') and start_after <= now())::int as due_total,
              count(*) filter (where created_on >= now() - make_interval(secs => $2::float8 / 1000))::int as added
         from pgboss.job where name = $1`,
      [queue, sinceMs],
    );
    return { dueTotal: r.rows[0].due_total, addedByThisFile: r.rows[0].added };
  } finally {
    await client.end();
  }
}

/** Returns the sentence to fail the file with, or null when the backlog is within the budget. */
export function overBudgetMessage(file: string, r: BacklogReading, budget = DUE_BACKLOG_BUDGET): string | null {
  if (r.dueTotal <= budget) return null;
  return (
    `${r.dueTotal} due publish jobs are waiting in the test database after ${file} (budget ${budget}); this file added ${r.addedByThisFile}. ` +
    `Jobs a test leaves behind pile up for the whole run and the "through the real queue" test in publish.int.test.ts has to run them all ` +
    `before its own. Delete the pgboss.job rows this file made in its afterAll (see src/test-support/queue-backlog-budget.ts).`
  );
}

/** Returns the log line for a file that adds a lot, or null. */
export function heavyFileLine(file: string, r: BacklogReading): string | null {
  if (r.addedByThisFile < ADDED_WARN_AT) return null;
  return `[queue-backlog] ${file} left ${r.addedByThisFile} publish jobs behind (${r.dueTotal} due in total)`;
}

/** What the setup file does after a test file: read the queue, then say what to log and whether the file fails. */
export async function judgeFile(file: string, url: string, queue: string, sinceMs: number, budget = DUE_BACKLOG_BUDGET) {
  const reading = await readBacklog(url, queue, sinceMs);
  return { reading, line: heavyFileLine(file, reading), message: overBudgetMessage(file, reading, budget) };
}
