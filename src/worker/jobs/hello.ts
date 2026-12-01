import type { Job } from "pg-boss";
import { getDb } from "@/lib/db";
import { helloLog } from "@/db/schema";
import type { HelloJobData } from "@/lib/queue";

// The "hello" job: writes one row to hello_log.
// It exists only to prove the whole pipe works:
//   web (POST /api/hello) -> queue (Postgres) -> worker (this file) -> database.
// Delete it once real publishing jobs exist (M2).
//
// pg-boss hands the handler an ARRAY of jobs (it can fetch several at once).
// If this function throws, pg-boss marks the job failed and retries it later.
export async function handleHello(jobs: Job<HelloJobData>[]) {
  const db = getDb();
  for (const job of jobs) {
    await db.insert(helloLog).values({ message: job.data.message });
    console.log(`worker: hello job ${job.id} wrote a row`);
  }
}
