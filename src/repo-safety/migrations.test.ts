import path from "node:path";
import { describe, expect, it } from "vitest";
import { credentialCheckProblems, readMigrations, type MigrationFile } from "./migrations";

// Test 59 (second half). The real folder must pass; every way of weakening the CHECK, written as a fake migration, must be caught.
const real = readMigrations(path.resolve(__dirname, "../../drizzle"));
const withExtra = (sql: string): MigrationFile[] => [...real, { name: "0099_evil.sql", sql }];

describe("test 59: the credential_source CHECK is permanent", () => {
  it("the real migrations create it exactly once, as = 'user', and never touch it again", () => {
    expect(real.length).toBeGreaterThanOrEqual(5);
    expect(credentialCheckProblems(real)).toEqual([]);
  });

  it.each([
    ["dropping the CHECK by name", `ALTER TABLE "platform_apps" DROP CONSTRAINT "platform_apps_credential_source_user_only";`],
    ["dropping it in lower case, spread over lines", `alter table platform_apps\n  drop constraint platform_apps_credential_source_user_only;`],
    ["dropping any constraint on platform_apps", `ALTER TABLE "platform_apps" DROP CONSTRAINT "something_else";`],
    ["dropping the column", `ALTER TABLE "platform_apps" DROP COLUMN "credential_source";`],
    ["altering the column", `ALTER TABLE "platform_apps" ALTER COLUMN "credential_source" DROP DEFAULT;`],
    ["renaming the column", `ALTER TABLE "platform_apps" RENAME COLUMN "credential_source" TO "source";`],
    ["renaming the table", `ALTER TABLE "platform_apps" RENAME TO "apps";`],
    ["dropping the table", `DROP TABLE "platform_apps";`],
    ["re-adding the CHECK with a wider definition", `ALTER TABLE "platform_apps" ADD CONSTRAINT "platform_apps_credential_source_user_only" CHECK ("platform_apps"."credential_source" in ('user', 'platform'));`],
    ["adding it back NOT VALID", `ALTER TABLE "platform_apps" ADD CONSTRAINT "platform_apps_credential_source_user_only" CHECK ("platform_apps"."credential_source" = 'user') NOT VALID;`],
  ])("catches %s", (_name, sql) => {
    expect(credentialCheckProblems(withExtra(sql)).length).toBeGreaterThan(0);
  });

  it("catches 0004 itself being edited to a wider CHECK", () => {
    const edited = real.map((f) => (f.name === "0004_m5_connect.sql" ? { ...f, sql: f.sql.replace(`"platform_apps"."credential_source" = 'user'`, `"platform_apps"."credential_source" in ('user', 'platform')`) } : f));
    expect(credentialCheckProblems(edited).join("\n")).toMatch(/definition is not/);
  });

  it("catches 0004 losing the CHECK altogether", () => {
    const edited = real.map((f) => (f.name === "0004_m5_connect.sql" ? { ...f, sql: f.sql.replace(/CONSTRAINT "platform_apps_credential_source_user_only" CHECK[^\n]*\n/, "") } : f));
    expect(credentialCheckProblems(edited).join("\n")).toMatch(/exactly one place/);
  });

  it("does not flag migrations that do not touch platform_apps (a comment that names the CHECK is fine)", () => {
    expect(credentialCheckProblems(withExtra(`-- DROP CONSTRAINT platform_apps_credential_source_user_only is forbidden\nALTER TABLE "alerts" DROP CONSTRAINT "x";`))).toEqual([]);
  });
});
