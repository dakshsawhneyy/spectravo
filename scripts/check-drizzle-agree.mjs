// S-142 (S-140 N3): CI's "schema.ts and the committed migrations agree" step, made to really check.
//
// The old step was `npx drizzle-kit generate` followed by `git status -- drizzle`. On a repository where two branches' snapshots collide,
// drizzle-kit prints "Error: ... are pointing to a parent snapshot ... which is a collision", writes NOTHING and EXITS 0, so `git status` was
// clean and the step passed without having checked anything. This script fails when ANY of these is true:
//   * scripts/migration-journal-check.mjs finds a problem (numbering, `when` order, files, snapshot chain);
//   * drizzle-kit exits non-zero;
//   * drizzle-kit's output mentions an error or a collision;
//   * drizzle-kit's output does not say "No schema changes" (it must say it, not merely stay quiet);
//   * drizzle-kit wrote or changed any file in the folder (schema.ts has a change nobody generated a migration for).
// Usage: node scripts/check-drizzle-agree.mjs [drizzle-folder]      (default ./drizzle; a test passes a copy)
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { checkJournal } from "./migration-journal-check.mjs";

const out = resolve(process.argv[2] ?? "drizzle");
if (!existsSync(out)) {
  console.error(`check-drizzle-agree: the folder ${out} does not exist`);
  process.exit(1);
}
const failures = [];

function fingerprint(dir) {
  const parts = [];
  const walk = (d) => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else parts.push(`${p.slice(dir.length)}:${createHash("sha256").update(readFileSync(p)).digest("hex")}`);
    }
  };
  walk(dir);
  return parts.join("\n");
}

for (const p of checkJournal(out)) failures.push(`journal: ${p}`);

// a throwaway config so the folder can be a copy; the schema is always this repository's
const tmp = mkdtempSync(join(tmpdir(), "drizzle-agree-"));
const cfg = join(tmp, "drizzle.config.mjs");
const fwd = (p) => p.replace(/\\/g, "/"); // drizzle-kit globs the schema path: backslashes (Windows) do not work in a glob
// (drizzle-kit joins `out` onto the working directory, so it must be given relative to it, not absolute)
writeFileSync(cfg, `export default ${JSON.stringify({ dialect: "postgresql", schema: fwd(resolve("src/db/schema.ts")), out: fwd(relative(process.cwd(), out)) })};\n`);
const before = fingerprint(out);
const npx = process.platform === "win32" ? "npx.cmd" : "npx";
const r = spawnSync(npx, ["drizzle-kit", "generate", "--config", cfg], { encoding: "utf8", shell: process.platform === "win32", env: { ...process.env, NO_COLOR: "1" } });
rmSync(tmp, { recursive: true, force: true });
const output = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
const after = fingerprint(out);

if (r.status !== 0) failures.push(`drizzle-kit generate exited with ${r.status}`);
if (/error|collision|pointing to a parent/i.test(output)) failures.push(`drizzle-kit generate printed an error or a collision:\n${output.split("\n").filter((l) => /error|collision|pointing to a parent/i.test(l)).join("\n")}`);
if (!/No schema changes/i.test(output)) failures.push('drizzle-kit generate did not say "No schema changes" (it must say so; staying quiet is not a pass)');
if (before !== after) failures.push("drizzle-kit generate wrote or changed files in the migrations folder: src/db/schema.ts has a change with no migration (run `npm run db:generate` and commit the result)");

if (failures.length) {
  for (const f of failures) console.error(`check-drizzle-agree: ${f}`);
  process.exit(1);
}
console.log(`check-drizzle-agree: ${out}: journal in order, drizzle-kit says "No schema changes", nothing written`);
