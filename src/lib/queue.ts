import { PgBoss, type Db, type SendOptions } from "pg-boss";

// The queue is shared by web and worker, so the names and job shapes live here,
// in one place both processes import. If web sent "helo" and the worker listened
// on "hello", jobs would silently pile up; a shared constant prevents that.
export const HELLO_QUEUE = "hello";
export type HelloJobData = { message: string };

// The real publishing job (M2). The job carries ONLY the variant id: the text, the
// account and the status are read from the database when the job runs, so a job can
// never publish stale text.
export const PUBLISH_QUEUE = "publish-variant";
export type PublishJobData = { variantId: string };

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
      .then(async (boss) => {
        // send() fails if the queue does not exist, and the worker (which also
        // creates it) may not have started yet. createQueue is a no-op if it exists.
        await boss.createQueue(PUBLISH_QUEUE);
        return boss;
      })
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

// ---- enqueue inside YOUR transaction (review finding A5) -----------------------
//
// pg-boss lives in the same Postgres as our tables, so "mark the variant as
// scheduled" and "put the publish job in the queue" can be ONE transaction:
//
//   const client = await getPool().connect();
//   try {
//     await client.query("begin");
//     await client.query("update post_variants set status='scheduled', ... where ...");
//     await sendInTransaction(boss, client, PUBLISH_QUEUE, { variantId }, { startAfter });
//     await client.query("commit");
//   } catch (e) { await client.query("rollback"); throw e; } finally { client.release(); }
//
// Either both happen or neither does, so "scheduled but no job" cannot occur and
// no reconciliation sweep is needed.
//
// DO NOT use this (or pg-boss `work({ transactional: true })`) for the worker's
// publish_attempts row: that row must be COMMITTED before the platform call, in its
// own transaction, or a rollback after the call would erase the evidence.
export type SqlClient = {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
};

export function bossDbFromClient(client: SqlClient): Db {
  return {
    executeSql: async (text, values) => {
      const result = await client.query(text, values);
      return { rows: result.rows as never[] };
    },
  };
}

export function sendInTransaction<T extends object>(
  boss: PgBoss,
  client: SqlClient,
  queue: string,
  data: T,
  options: Omit<SendOptions, "db"> = {},
): Promise<string | null> {
  return boss.send(queue, data, { ...options, db: bossDbFromClient(client) });
}
