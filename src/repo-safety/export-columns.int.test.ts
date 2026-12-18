import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { EXPORT_COLUMNS, classificationProblems } from "@/repo-safety/export-columns";

// M6 (S-155): the allow-list against the REAL, migrated database (the unit test compares it with schema.ts; a migration written by hand
// could still add a column that schema.ts does not show). Skipped when TEST_DATABASE_URL is not set (CI sets it).
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("export allow-list vs the migrated database", () => {
  let pool: Pool;
  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    pool = (await import("@/lib/db")).getPool();
  });
  afterAll(async () => {
    /* the shared pool is closed by the process */
  });

  async function realColumns(): Promise<Record<string, string[]>> {
    const r = await pool.query(
      `select c.table_name, c.column_name from information_schema.columns c
         join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
        where c.table_schema = 'public' and t.table_type = 'BASE TABLE' order by c.table_name, c.ordinal_position`,
    );
    const out: Record<string, string[]> = {};
    for (const x of r.rows) (out[x.table_name as string] ??= []).push(x.column_name as string);
    return out;
  }

  it("every table and column the database has is classified (and nothing classified is missing from the database)", async () => {
    const real = await realColumns();
    expect(Object.keys(real).length).toBe(Object.keys(EXPORT_COLUMNS).length);
    expect(classificationProblems(real)).toEqual([]);
  });

  it("the check sees a column added by a migration: a throwaway column on a copy of the catalog is reported", async () => {
    const real = await realColumns();
    real.known_browsers = [...real.known_browsers, "device_secret"];
    expect(classificationProblems(real)).toEqual(['column "known_browsers.device_secret" is not classified in export-columns.ts']);
  });
});
