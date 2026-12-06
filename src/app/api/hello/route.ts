import { desc } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { helloLog } from "@/db/schema";
import { HELLO_QUEUE, getQueueSender, type HelloJobData } from "@/lib/queue";

export const dynamic = "force-dynamic";

// M1 smoke test (delete in M2). Proves: web -> queue -> worker -> database.
//
//   POST /api/hello  -> puts a "hello" job in the queue, returns its id.
//                       The worker picks it up and writes a row to hello_log.
//   GET  /api/hello  -> shows the latest hello_log rows, so you can see the worker did it.
//
// The login is basic (no rate limiting yet), which is why docker-compose only exposes the app on 127.0.0.1.

export async function POST() {
  try {
    const boss = await getQueueSender();
    const data: HelloJobData = {
      // The random id makes each message unique, so a test can tell "my" row from old ones.
      message: `hello from web ${crypto.randomUUID()}`,
    };
    const jobId = await boss.send(HELLO_QUEUE, data);
    return Response.json({ queued: true, jobId, message: data.message }, { status: 202 });
  } catch (err) {
    console.error("hello: could not enqueue:", (err as Error).message);
    return Response.json(
      { queued: false, error: "Could not reach the job queue. Is Postgres up and migrated?" },
      { status: 503 },
    );
  }
}

export async function GET() {
  const rows = await getDb()
    .select()
    .from(helloLog)
    .orderBy(desc(helloLog.createdAt))
    .limit(5);
  return Response.json({ rows });
}
