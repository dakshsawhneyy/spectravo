// The worker: a separate process from the web app, built from the same code.
//
// Why a separate process: if a job crashes or hangs, the website keeps working,
// and if the website restarts, scheduled jobs are not lost (they live in Postgres).
//
// How it shares code with web: both import the same files (src/db/schema.ts,
// src/lib/db.ts, src/lib/queue.ts). In development you run it with `npm run worker`;
// in Docker, `npm run build:worker` bundles this file (and everything it imports)
// into one file, dist/worker.mjs, and the same image runs it with `node`.
import { writeFileSync } from "node:fs";
import { getPool } from "@/lib/db";
import { HELLO_QUEUE, PUBLISH_QUEUE, createBoss, type HelloJobData, type PublishJobData } from "@/lib/queue";
import { handleHello } from "@/worker/jobs/hello";
import { handlePublish } from "@/worker/jobs/publish";
import { resolveUnknownAttempts } from "@/worker/jobs/resolve-unknown";

// Docker's healthcheck looks at this file's age. We only touch it after a
// successful database round trip, so "file is fresh" really means
// "this process is running AND can reach Postgres".
const HEARTBEAT_FILE = process.env.WORKER_HEARTBEAT_FILE ?? "/tmp/worker-alive";
const HEARTBEAT_EVERY_MS = 10_000;
// How often we ask the platform about posts whose outcome we do not know yet.
const RESOLVE_EVERY_MS = 30_000;

async function main() {
  const boss = createBoss("worker");
  await boss.start();
  await boss.createQueue(HELLO_QUEUE); // no-op if it already exists
  await boss.work<HelloJobData>(HELLO_QUEUE, handleHello);
  await boss.createQueue(PUBLISH_QUEUE);
  await boss.work<PublishJobData>(PUBLISH_QUEUE, handlePublish);
  console.log("worker: started, waiting for jobs");

  // Resolve 'unknown' publish attempts: once at startup (this is also how a crash
  // mid-publish is cleaned up), then every RESOLVE_EVERY_MS. One run at a time.
  let resolving = false;
  async function resolveRound() {
    if (resolving) return;
    resolving = true;
    try {
      await resolveUnknownAttempts();
    } catch (err) {
      console.error("worker: resolving unknown attempts failed:", (err as Error).message);
    } finally {
      resolving = false;
    }
  }
  await resolveRound();
  const resolveTimer = setInterval(resolveRound, RESOLVE_EVERY_MS);

  async function heartbeat() {
    try {
      await getPool().query("select 1");
      writeFileSync(HEARTBEAT_FILE, new Date().toISOString());
    } catch (err) {
      console.error("worker: heartbeat failed:", (err as Error).message);
    }
  }
  await heartbeat();
  const timer = setInterval(heartbeat, HEARTBEAT_EVERY_MS);

  // `docker stop` sends SIGTERM. Finish the job in progress, then exit,
  // so a deploy or restart never cuts a job in half.
  let stopping = false;
  async function shutdown(signal: string) {
    if (stopping) return;
    stopping = true;
    console.log(`worker: ${signal} received, finishing current jobs`);
    clearInterval(timer);
    clearInterval(resolveTimer);
    // Drain = how long we wait for the job in progress. Order of the clocks:
    // provider HTTP timeout (12 s, src/lib/provider-http.ts) < this 20 s <
    // Docker's stop_grace_period (30 s, docker-compose.yml).
    // A job still running after the drain is cut by process.exit and leaves its
    // publish_attempts row in 'started'. That is handled: resolveUnknownAttempts()
    // turns such stale rows into 'unknown' and asks the platform (M2).
    await boss.stop({ graceful: true, timeout: 20_000 });
    await getPool().end();
    process.exit(0);
  }
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  console.error("worker: failed to start:", err);
  process.exit(1);
});
