// S-142 (S-140 N1/N3): the rules that keep the migrations of a repository with SEVERAL branches safe, as plain code that CI and a test both run.
//
// Why these rules exist: drizzle's migrator runs a migration only if its journal `when` is LATER than the `created_at` of the LAST migration the
// database has applied (node_modules/drizzle-orm/pg-core/dialect.js). Two branches that each added a migration at different times therefore
// interleave: whichever branch is merged second, a database that already ran the first one either silently SKIPS the second one's migration or
// fails halfway (S-140 N1: "0004 skipped, no oauth_states table" / "0006 fails: relation login_attempts does not exist"). Git sees none of this.
// And drizzle-kit does not stop on two snapshots with the same parent: it prints "Error: ... collision", writes nothing and EXITS 0 (S-140 N3).
//
//   checkJournal(dir)   -> a list of problems (empty = fine). `dir` is a drizzle folder (default ./drizzle).
//   node scripts/migration-journal-check.mjs [dir]   -> prints the problems, exit 1 if any.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ZERO = "00000000-0000-0000-0000-000000000000";
const pad = (n) => String(n).padStart(4, "0");

export function checkJournal(dir = "drizzle") {
  const problems = [];
  const journalPath = join(dir, "meta", "_journal.json");
  if (!existsSync(journalPath)) return [`${journalPath} does not exist`];
  const entries = JSON.parse(readFileSync(journalPath, "utf8")).entries ?? [];

  // 1. numbering: idx 0, 1, 2, ... with no gap and no repeat, and the tag starts with the same number
  entries.forEach((e, i) => {
    if (e.idx !== i) problems.push(`journal entry ${i} (${e.tag}) has idx ${e.idx}: the numbers must be 0, 1, 2, ... in order, with no gap (a gap means two branches both numbered "their" migration)`);
    if (!String(e.tag).startsWith(`${pad(e.idx)}_`)) problems.push(`journal entry ${e.tag} does not start with its own number ${pad(e.idx)}_`);
  });

  // 2. time: `when` strictly increases in journal order (THE rule that decides whether a database that is already migrated applies the next one)
  for (let i = 1; i < entries.length; i++) {
    if (!(entries[i].when > entries[i - 1].when)) {
      problems.push(
        `journal entry ${entries[i].tag} has when=${entries[i].when}, not later than ${entries[i - 1].tag} (when=${entries[i - 1].when}): a database that already ran ${entries[i - 1].tag} would silently SKIP ${entries[i].tag}. Give it a later when.`,
      );
    }
  }

  // 3. files: every entry has its .sql and its snapshot, and nothing else is lying around
  const sqlFiles = readdirSync(dir).filter((f) => f.endsWith(".sql"));
  const snapFiles = existsSync(join(dir, "meta")) ? readdirSync(join(dir, "meta")).filter((f) => f.endsWith("_snapshot.json")) : [];
  for (const e of entries) {
    if (!sqlFiles.includes(`${e.tag}.sql`)) problems.push(`${e.tag}.sql is in the journal but the file does not exist`);
    if (!snapFiles.includes(`${pad(e.idx)}_snapshot.json`)) problems.push(`${pad(e.idx)}_snapshot.json is missing for ${e.tag}`);
  }
  for (const f of sqlFiles) if (!entries.some((e) => `${e.tag}.sql` === f)) problems.push(`${f} is not in the journal (it would never run)`);
  for (const f of snapFiles) if (!entries.some((e) => `${pad(e.idx)}_snapshot.json` === f)) problems.push(`${f} belongs to no journal entry`);

  // 4. the snapshot chain is a straight line: snapshot i's prevId is snapshot i-1's id (two snapshots with the same parent = a collision)
  const snaps = [];
  for (const e of entries) {
    const p = join(dir, "meta", `${pad(e.idx)}_snapshot.json`);
    if (existsSync(p)) {
      const s = JSON.parse(readFileSync(p, "utf8"));
      snaps.push({ idx: e.idx, id: s.id, prevId: s.prevId });
    }
  }
  const seenIds = new Set();
  const byParent = new Map();
  snaps.forEach((s, i) => {
    if (seenIds.has(s.id)) problems.push(`snapshot ${pad(s.idx)} has the same id as an earlier snapshot`);
    seenIds.add(s.id);
    const want = i === 0 ? ZERO : snaps[i - 1].id;
    if (s.prevId !== want) problems.push(`snapshot ${pad(s.idx)} points to parent ${s.prevId}, but the snapshot before it is ${want}: the snapshot chain is not a straight line (a collision between two branches)`);
    byParent.set(s.prevId, [...(byParent.get(s.prevId) ?? []), pad(s.idx)]);
  });
  for (const [parent, kids] of byParent) if (kids.length > 1) problems.push(`snapshots ${kids.join(" and ")} both have parent ${parent}: drizzle-kit calls this a collision and then does nothing`);
  return problems;
}

if (process.argv[1]?.endsWith("migration-journal-check.mjs")) {
  const dir = process.argv[2] ?? "drizzle";
  const problems = checkJournal(dir);
  if (problems.length === 0) console.log(`migration-journal-check: ${dir} is in order (numbering, increasing timestamps, files, straight snapshot chain)`);
  else {
    for (const p of problems) console.error(`migration-journal-check: ${p}`);
    process.exit(1);
  }
}
