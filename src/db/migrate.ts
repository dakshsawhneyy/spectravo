// Applies database migrations. Runs ONCE per start, before web and worker.
//
// How migrations work (the short version):
//   1. You change src/db/schema.ts.
//   2. `npm run db:generate` writes a new numbered SQL file into /drizzle.
//   3. This script runs every SQL file that has not been applied yet, in order,
//      and remembers which ones it applied (in a table called drizzle.__drizzle_migrations).
// Running it twice is safe: the second time there is nothing new to apply.
//
// In Docker Compose this is its own short-lived service ("migrate"). web and
// worker wait for it to finish successfully, so they never see a half-built database.
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { assertBootMode } from "@/lib/deployment-mode";
import { assertAllMigrationsApplied } from "@/db/migration-guard";
import { getDb, getPool } from "@/lib/db";
import { HELLO_QUEUE, PUBLISH_QUEUE, createBoss } from "@/lib/queue";

async function main() {
  // M5 (design 16a): the migrate step runs before web and worker, so refusing a mode this build does not have stops the whole stack here.
  assertBootMode();
  // Where the SQL files live. In Docker this is /app/drizzle (set by the image).
  const migrationsFolder = process.env.MIGRATIONS_DIR ?? "./drizzle";

  console.log(`migrate: applying drizzle migrations from ${migrationsFolder}`);
  await migrate(getDb(), { migrationsFolder });
  // drizzle skips (without an error) a migration stamped earlier than one the database already ran: refuse to start instead (S-140 N1)
  await assertAllMigrationsApplied(getPool(), migrationsFolder);
  console.log("migrate: drizzle migrations done");

  // The job queue (pg-boss) has its own tables, created in the same database.
  // Starting pg-boss in the "migrate" role installs or upgrades them. web and
  // worker start with migrations switched off, so only this step ever changes them.
  const boss = createBoss("migrate");
  await boss.start();
  await boss.createQueue(HELLO_QUEUE); // creating an existing queue is a no-op
  await boss.createQueue(PUBLISH_QUEUE);
  await boss.stop({ graceful: true });
  console.log("migrate: queue tables ready");

  await getPool().end();
}

main().catch((err) => {
  console.error("migrate: FAILED:", err);
  process.exit(1); // non-zero exit makes docker compose stop web/worker from starting
});
