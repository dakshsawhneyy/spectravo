// Test 59 (second half): no migration may drop, relax or replace the permanent CHECK on platform_apps.credential_source
// (design 2, rev 2.2 M2). All databases (self-host and, later, hosted) run the SAME drizzle/ folder, so a migration that
// relaxed the CHECK for hosted use would remove the guarantee from every self-host database.
//
// A text rule over the committed SQL files. It looks at every statement that touches platform_apps and flags:
//   * DROP CONSTRAINT of the CHECK (or of any constraint on platform_apps, because a drop by another name cannot be told apart here)
//   * DROP / ALTER of the column credential_source, DROP TABLE platform_apps, RENAME of the column or the table
//   * ADD CONSTRAINT with the CHECK's name anywhere except the one place that creates it (the CREATE TABLE of 0004)
//   * the CHECK's definition not being exactly   "credential_source" = 'user'
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

export const CREDENTIAL_CHECK = "platform_apps_credential_source_user_only";

export type MigrationFile = { name: string; sql: string };

export function readMigrations(dir: string): MigrationFile[] {
  return readdirSync(dir)
    .filter((n) => /^\d{4}_.+\.sql$/.test(n))
    .sort()
    .map((name) => ({ name, sql: readFileSync(path.join(dir, name), "utf8") }));
}

const strip = (sql: string) => sql.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
const statements = (sql: string) => strip(sql).split(/;|-->\s*statement-breakpoint/i).map((s) => s.trim()).filter(Boolean);
const compact = (s: string) => s.replace(/\s+/g, " ");

/** Human-readable problems, empty when the permanent CHECK is intact. `creator` is the one migration allowed to create it. */
export function credentialCheckProblems(files: MigrationFile[], creator = "0004_m5_connect.sql"): string[] {
  const problems: string[] = [];
  let created = 0;
  for (const f of files) {
    for (const raw of statements(f.sql)) {
      const s = compact(raw);
      const touches = /\bplatform_apps\b/i.test(s);
      if (!touches) continue;
      if (/\bdrop\s+constraint\b/i.test(s)) problems.push(`${f.name}: drops a constraint on platform_apps: ${s.slice(0, 120)}`);
      if (/\bdrop\s+table\b/i.test(s)) problems.push(`${f.name}: drops the platform_apps table`);
      if (/\b(drop|alter|rename)\s+(column\s+)?"?credential_source"?/i.test(s) || /\brename\s+column\b/i.test(s) || /\brename\s+to\b/i.test(s)) {
        problems.push(`${f.name}: changes the credential_source column or renames something on platform_apps: ${s.slice(0, 120)}`);
      }
      if (/\bdisable\s+trigger\b|\bnot\s+valid\b|\bno\s+inherit\b/i.test(s)) problems.push(`${f.name}: weakens a platform_apps constraint: ${s.slice(0, 120)}`);
      if (s.includes(CREDENTIAL_CHECK)) {
        const def = s.match(/CHECK\s*\((.*)\)\s*[,)]?\s*$/i)?.[1] ?? s.match(/CONSTRAINT\s+"[^"]+"\s+CHECK\s*\(([^)]*\))\)?/i)?.[1] ?? "";
        const isCreate = /\bcreate\s+table\b/i.test(s) || /\badd\s+constraint\b/i.test(s);
        if (isCreate) {
          created += 1;
          if (f.name !== creator) problems.push(`${f.name}: (re)creates ${CREDENTIAL_CHECK}; only ${creator} may`);
          const text = compact(s);
          const m = text.match(new RegExp(`CONSTRAINT "${CREDENTIAL_CHECK}" CHECK \\((.*?)\\)(?:,| ?\\))`, "i"));
          const expr = (m?.[1] ?? def).replace(/"platform_apps"\./g, "").replace(/\s+/g, " ").trim();
          if (expr !== `"credential_source" = 'user'`) problems.push(`${f.name}: the CHECK's definition is not "credential_source" = 'user' (found: ${expr || "nothing"})`);
        }
      }
    }
  }
  if (created !== 1) problems.push(`expected exactly one place that creates ${CREDENTIAL_CHECK}, found ${created}`);
  return problems;
}
