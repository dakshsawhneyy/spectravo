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
import { configuredChannels } from "@/lib/alerts";
import { bootOrExit } from "@/lib/boot-check";
import { getPool } from "@/lib/db";
import { HELLO_QUEUE, PUBLISH_QUEUE, createBoss, type HelloJobData, type PublishJobData } from "@/lib/queue";
import { sweepExpiredStates } from "@/lib/oauth/state-store";
import { ANALYTICS_EVERY_MS, runAnalytics, stopAnalytics } from "@/worker/jobs/analytics";
import { handleHello } from "@/worker/jobs/hello";
import { HEALTH_EVERY_MS, runHealth } from "@/worker/jobs/health";
import { handlePublish } from "@/worker/jobs/publish";
import { resolveUnknownAttempts } from "@/worker/jobs/resolve-unknown";
import { ALERT_EVERY_MS, dispatchAlerts } from "@/worker/jobs/send-alerts";
import { SWEEP_EVERY_MS, sweepDue } from "@/worker/jobs/sweep-due";

// Docker's healthcheck looks at this file's age. We only touch it after a
// successful database round trip, so "file is fresh" really means
// "this process is running AND can reach Postgres".
const HEARTBEAT_FILE = process.env.WORKER_HEARTBEAT_FILE ?? "/tmp/worker-alive";
const HEARTBEAT_EVERY_MS = 10_000;
// How often we ask the platform about posts whose outcome we do not know yet.
const RESOLVE_EVERY_MS = 30_000;
const OAUTH_SWEEP_EVERY_MS = 5 * 60_000;

/**
 * Run `fn` now and then every `everyMs`, one run at a time, for as long as the worker lives.
 * An error (Postgres restarting, a platform down) is logged as its message only and the next
 * round simply tries again: nothing here may crash the process.
 */
function every(name: string, everyMs: number, fn: () => Promise<unknown>): { start(): void; stop(): void; idle(): Promise<void> } {
  let current: Promise<void> | null = null;
  function round(): Promise<void> {
    if (current) return current; // one run at a time
    current = (async () => {
      try {
        await fn();
      } catch (err) {
        console.error(`worker: ${name} failed: ${(err as Error).message}`);
      } finally {
        current = null;
      }
    })();
    return current;
  }
  let timer: NodeJS.Timeout | undefined;
  return {
    // The first round starts right away but is NOT awaited: a slow first sweep must not delay start-up.
    start() {
      void round();
      timer = setInterval(() => void round(), everyMs);
    },
    stop() {
      if (timer) clearInterval(timer);
    },
    /** Resolves when no round is running (used to let an in-flight publish finish on shutdown). */
    async idle() {
      await current;
    },
  };
}

async function main() {
  // M5 (design 16a, test 58): refuse to start in a mode this build does not have, before anything else is touched.
  // bootOrExit prints one sentence and exits 1 (test: src/worker/boot-refusal.test.ts starts this real file).
  if (!bootOrExit()) return;
  const boss = createBoss("worker");
  await boss.start();
  await boss.createQueue(HELLO_QUEUE); // no-op if it already exists
  await boss.work<HelloJobData>(HELLO_QUEUE, handleHello);
  await boss.createQueue(PUBLISH_QUEUE);
  await boss.work<PublishJobData>(PUBLISH_QUEUE, handlePublish);
  console.log("worker: started, waiting for jobs");
  const channels = configuredChannels();
  console.log(
    channels.length > 0
      ? `worker: alerts will be sent via ${channels.join(" and ")}`
      : "worker: NO alert channel configured (set DISCORD_WEBHOOK_URL or NTFY_TOPIC to be told when a post goes live or fails)",
  );

  // Three safety nets that read the DATABASE (not the queue), so they still work if the queue lost a job:
  //   resolver : 'unknown' publish attempts -> ask the platform (also how a crash mid-publish is cleaned up)
  //   sweeper  : scheduled variants that are due (or too late -> 'missed')
  //   alerts   : send the queued "it's live" / "something went wrong" messages
  const resolver = every("resolving unknown attempts", RESOLVE_EVERY_MS, () => resolveUnknownAttempts());
  const sweeper = every("sweeping due posts", SWEEP_EVERY_MS, () => sweepDue());
  const alerter = every("sending alerts", ALERT_EVERY_MS, () => dispatchAlerts());
  // M5: pending connects that nobody finished (the person closed the tab) are forgotten after their ten minutes.
  const oauthSweeper = every("forgetting expired connects", OAUTH_SWEEP_EVERY_MS, () => sweepExpiredStates(getPool()));
  // M5a A3: a login that has reached its end date pauses its posts (not lost), and a post paused for over 7 days becomes Missed.
  const health = every("checking login health", HEALTH_EVERY_MS, () => runHealth());
  // S-299: the Analytics numbers. Every 15 minutes a cheap database check; a platform is called only when a read is due (Bluesky, public, free).
  const analytics = every("reading analytics", ANALYTICS_EVERY_MS, () => runAnalytics());
  resolver.start();
  sweeper.start();
  alerter.start();
  oauthSweeper.start();
  health.start();
  analytics.start();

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
    resolver.stop();
    sweeper.stop();
    alerter.stop();
    oauthSweeper.stop();
    health.stop();
    // S-299: the analytics loop stops asking BEFORE we wait for it: the call in flight finishes (provider timeout 12 s), no new call starts.
    stopAnalytics();
    analytics.stop();
    // Drain = how long we wait for the job in progress. Order of the clocks:
    // provider HTTP timeout (12 s, src/lib/provider-http.ts) < this 20 s <
    // Docker's stop_grace_period (30 s, docker-compose.yml).
    // A job still running after the drain is cut by process.exit and leaves its
    // publish_attempts row in 'started'. That is handled: resolveUnknownAttempts()
    // turns such stale rows into 'unknown' and asks the platform (M2).
    // The sweeper publishes through the same code, so its in-flight round gets the same drain.
    const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
    await Promise.race([
      Promise.all([boss.stop({ graceful: true, timeout: 20_000 }), resolver.idle(), sweeper.idle(), alerter.idle(), health.idle(), analytics.idle()]),
      sleep(22_000),
    ]);
    await Promise.race([getPool().end(), sleep(2_000)]);
    process.exit(0);
  }
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
  // [S-305 L4] Test seam: a worker that a TEST started with an IPC channel (src/test-support/worker-process.ts) can be asked to run this same shutdown, because
  // Windows has no SIGTERM. Only when NODE_ENV is "test" AND a parent holds the channel; a worker in Docker has neither.
  if (process.env.NODE_ENV === "test" && typeof process.send === "function") {
    process.on("message", (m) => {
      if (m === "spectravo:shutdown") void shutdown("a message from the test that started it");
    });
  }
}

main().catch((err) => {
  console.error("worker: failed to start:", err);
  process.exit(1);
});
