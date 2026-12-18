// After `migrate()`: make sure every migration in the journal is really recorded in the database. (S-142, S-140 N1)
//
// Why: drizzle's migrator applies a migration only if its journal `when` is LATER than the `created_at` of the LAST migration the database
// recorded. A migration stamped earlier than one the database already ran is SKIPPED, and `migrate()` still finishes without an error: the
// stack starts, and the code then fails at run time on a table that was never created (S-140 reproduced exactly this, "0004 skipped, no
// oauth_states / platform_apps"). drizzle records `created_at = the journal's when`, so "is it recorded" is "is its `when` in the table".
// scripts/migration-journal-check.mjs keeps the committed journal in order (CI); this check is the last line of defence on a real database
// whose history is not the one the repository expects: it turns the silent skip into a refusal to start.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Pool } from "pg";

export type JournalEntry = { idx: number; tag: string; when: number };

export function journalEntries(folder: string): JournalEntry[] {
  return (JSON.parse(readFileSync(join(folder, "meta", "_journal.json"), "utf8")) as { entries: JournalEntry[] }).entries;
}

/** The migrations of the journal that the database has NOT recorded (empty = every migration ran). */
export async function unappliedMigrations(pool: Pick<Pool, "query">, folder: string): Promise<JournalEntry[]> {
  const rows = (await pool.query("select created_at from drizzle.__drizzle_migrations")).rows as { created_at: string | number }[];
  const recorded = new Set(rows.map((r) => Number(r.created_at)));
  return journalEntries(folder).filter((e) => !recorded.has(e.when));
}

export function unappliedMessage(missing: JournalEntry[]): string {
  return (
    `these migrations are in the journal but this database has not recorded them: ${missing.map((e) => e.tag).join(", ")}. ` +
    "drizzle skips a migration whose timestamp is not later than one the database already ran, and says nothing. Starting would leave tables missing, " +
    "so the stack stops here on purpose. This database was migrated by a different version of the code than this one (see docs/migrations.md): " +
    "restore a backup from before that, or apply the missing files by hand in order."
  );
}

/** Throws (so migrate.ts exits 1 and docker compose does not start web and worker) when any journal migration is not recorded. */
export async function assertAllMigrationsApplied(pool: Pick<Pool, "query">, folder: string): Promise<void> {
  const missing = await unappliedMigrations(pool, folder);
  if (missing.length > 0) throw new Error(unappliedMessage(missing));
}
