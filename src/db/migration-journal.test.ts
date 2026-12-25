import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
// (scripts/migration-journal-check.mjs is the same plain script CI runs)
import { checkJournal } from "../../scripts/migration-journal-check.mjs";

// S-142 (S-140 N1 + N3). Two branches that each add a migration interleave in time, and git cannot see it:
//   N1  drizzle's migrator only runs a migration whose journal `when` is LATER than the last one the database applied, so a database that
//       already ran the first branch silently skips (or half-applies) the second branch's migration;
//   N3  drizzle-kit does not fail on two snapshots with the same parent: it prints "collision", writes nothing and exits 0.
// These tests run the real checker on the real ./drizzle folder and on copies broken in each way the S-140 review found.
const copies: string[] = [];
function copyOfDrizzle(): string {
  const dir = mkdtempSync(join(tmpdir(), "journal-test-"));
  copies.push(dir);
  cpSync("drizzle", join(dir, "drizzle"), { recursive: true });
  return join(dir, "drizzle");
}
const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const writeJson = (p: string, v: unknown) => writeFileSync(p, JSON.stringify(v, null, 2) + "\n");
afterAll(() => {
  for (const d of copies) rmSync(d, { recursive: true, force: true });
});

describe("S-142 N1: the committed migrations are in an order every already-migrated database can follow", () => {
  it("./drizzle is in order: numbering, strictly increasing `when`, every file there, a straight snapshot chain", () => {
    expect(checkJournal("drizzle")).toEqual([]);
  });

  it("the merged history is what it should be: m5's 0004 comes BEFORE the three security migrations, and a database at 0004 is older than each of them", () => {
    const j = readJson("drizzle/meta/_journal.json") as { entries: { idx: number; tag: string; when: number }[] };
    expect(j.entries.map((e) => e.tag)).toEqual([
      "0000_init",
      "0001_m2_login_and_platform_key",
      "0002_m3_scheduling_and_alerts",
      "0003_m4_composer",
      "0004_m5_connect",
      "0005_s136_login_attempts",
      "0006_s136_totp",
      "0007_s139_known_browsers",
      "0008_m5b_cost",
      "0009_s283_analytics",
      "0010_s270_mcp_access",
      "0011_s297_post_ai_meta",
    ]);
    const at4 = j.entries[4].when;
    for (const e of j.entries.slice(5)) expect(e.when, e.tag).toBeGreaterThan(at4);
  });

  it("a migration stamped EARLIER than its predecessor is reported (the S-140 N1 case: 0005 at 1797400130123 while 0004 is at 1797400152137)", () => {
    const dir = copyOfDrizzle();
    const p = join(dir, "meta", "_journal.json");
    const j = readJson(p);
    j.entries[5].when = 1797400130123;
    writeJson(p, j);
    const problems = checkJournal(dir) as string[];
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("0005_s136_login_attempts");
    expect(problems[0]).toContain("silently SKIP");
  });

  it("an equal timestamp is not enough either (strictly later)", () => {
    const dir = copyOfDrizzle();
    const p = join(dir, "meta", "_journal.json");
    const j = readJson(p);
    j.entries[6].when = j.entries[5].when;
    writeJson(p, j);
    expect((checkJournal(dir) as string[]).join("\n")).toContain("0006_s136_totp");
  });

  it("a gap in the numbering (two branches both left 'their' number free) is reported", () => {
    const dir = copyOfDrizzle();
    const p = join(dir, "meta", "_journal.json");
    const j = readJson(p);
    j.entries = j.entries.filter((e: { idx: number }) => e.idx !== 4);
    writeJson(p, j);
    expect((checkJournal(dir) as string[]).join("\n")).toMatch(/idx 5: the numbers must be 0, 1, 2/);
  });

  it("two snapshots with the same parent (the S-140 N3 collision) are reported, naming both", () => {
    const dir = copyOfDrizzle();
    const s5 = readJson(join(dir, "meta", "0005_snapshot.json"));
    const s3 = readJson(join(dir, "meta", "0003_snapshot.json"));
    s5.prevId = s3.id; // what m8-security's own 0005 said before the merge
    writeJson(join(dir, "meta", "0005_snapshot.json"), s5);
    const text = (checkJournal(dir) as string[]).join("\n");
    expect(text).toContain("snapshots 0004 and 0005 both have parent");
    expect(text).toContain("not a straight line");
  });

  it("a missing snapshot, a missing .sql file and a stray .sql file are reported", () => {
    const dir = copyOfDrizzle();
    rmSync(join(dir, "meta", "0006_snapshot.json"));
    rmSync(join(dir, "0007_s139_known_browsers.sql"));
    writeFileSync(join(dir, "0099_stray.sql"), "select 1;\n");
    const text = (checkJournal(dir) as string[]).join("\n");
    expect(text).toContain("0006_snapshot.json is missing");
    expect(text).toContain("0007_s139_known_browsers.sql is in the journal but the file does not exist");
    expect(text).toContain("0099_stray.sql is not in the journal");
  });
});

describe("S-142 N3: CI's 'schema.ts and the migrations agree' step really checks", () => {
  const run = (dir: string) => spawnSync(process.execPath, ["scripts/check-drizzle-agree.mjs", dir], { encoding: "utf8", timeout: 90_000 });

  it("passes on the real, merged folder and says why", () => {
    const r = run(copyOfDrizzle());
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain('"No schema changes"');
  }, 120_000);

  it("FAILS on a snapshot collision, where plain `drizzle-kit generate` prints the error and exits 0 (S-140 N3)", () => {
    const dir = copyOfDrizzle();
    const s5 = readJson(join(dir, "meta", "0005_snapshot.json"));
    s5.prevId = readJson(join(dir, "meta", "0003_snapshot.json")).id;
    writeJson(join(dir, "meta", "0005_snapshot.json"), s5);
    const r = run(dir);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("collision");
    expect(r.stderr).toContain('did not say "No schema changes"');
  }, 120_000);

  it("FAILS when the journal is out of time order even though drizzle-kit itself is happy", () => {
    const dir = copyOfDrizzle();
    const p = join(dir, "meta", "_journal.json");
    const j = readJson(p);
    j.entries[5].when = 1797400130123;
    writeJson(p, j);
    const r = run(dir);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("silently SKIP");
  }, 120_000);

  it("FAILS when schema.ts has a change nobody generated a migration for (the newest snapshot no longer matches)", () => {
    const dir = copyOfDrizzle();
    // the NEWEST snapshot, whichever number it has (a later branch adds 0008, 0009 ...; a fixed name left this test green on a stale file)
    const newest = (readJson(join(dir, "meta", "_journal.json")) as { entries: { idx: number }[] }).entries.length - 1;
    const p = join(dir, "meta", `${String(newest).padStart(4, "0")}_snapshot.json`);
    const s = readJson(p);
    delete s.tables["public.known_browsers"]; // as if the table had just been added to schema.ts and the snapshot was never regenerated
    writeJson(p, s);
    const r = run(dir);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/wrote or changed files|did not say "No schema changes"/);
  }, 120_000);

  it("the workflow runs this script (not the bare `drizzle-kit generate` + `git status` that passed on a collision)", () => {
    const ci = readFileSync(".github/workflows/ci.yml", "utf8");
    expect(ci).toContain("run: npm run check:drizzle");
    expect(ci).not.toMatch(/npx drizzle-kit generate\s*\n\s*if \[ -n "\$\(git status/);
    expect(JSON.parse(readFileSync("package.json", "utf8")).scripts["check:drizzle"]).toBe("node scripts/check-drizzle-agree.mjs");
  });
});
