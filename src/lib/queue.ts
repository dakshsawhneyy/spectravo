import { PgBoss } from "pg-boss";

// The queue is shared by web and worker, so the names and job shapes live here,
// in one place both processes import. If web sent "helo" and the worker listened
// on "hello", jobs would silently pile up; a shared constant prevents that.
export const HELLO_QUEUE = "hello";
export type HelloJobData = { message: string };

// pg-boss keeps its own tables (in a schema called "pgboss") inside the same
// Postgres as our data. That is why we do not need Redis.
//
// Three processes talk to it, with different jobs:
//   migrate: installs/upgrades pg-boss's tables (once, before web/worker start)
//   worker : runs jobs, and does housekeeping (retry timeouts, cleaning old jobs)
//   web    : only SENDS jobs. It must not run housekeeping or migrations.
export type QueueRole = "migrate" | "worker" | "web";

export function createBoss(role: QueueRole): PgBoss {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error(
      "DATABASE_URL is not set. Copy .env.example to .env (or use docker compose, which sets it for you).",
    );
  }
  const boss = new PgBoss({
    connectionString,
    application_name: `spectravo-${role}`, // shows up in pg_stat_activity
    max: role === "web" ? 2 : 5,
    migrate: role === "migrate",
    supervise: role === "worker",
    schedule: false, // cron-style schedules are not used yet
  });
  // pg-boss emits "error" for background problems. An EventEmitter with no
  // listener throws, which would crash the process.
  boss.on("error", (err) => console.error(`pg-boss (${role}) error:`, err.message));
  return boss;
}

// ---- web side: one lazily started sender per process -----------------------

const globalForQueue = globalThis as unknown as {
  spectravoBoss?: Promise<PgBoss>;
};

export function getQueueSender(): Promise<PgBoss> {
  if (!globalForQueue.spectravoBoss) {
    const starting = createBoss("web")
      .start()
      .catch((err) => {
        // Forget the failed attempt so the next request tries again,
        // instead of every request failing forever.
        globalForQueue.spectravoBoss = undefined;
        throw err;
      });
    globalForQueue.spectravoBoss = starting;
  }
  return globalForQueue.spectravoBoss;
}
