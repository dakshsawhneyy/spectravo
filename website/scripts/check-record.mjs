// npm run check:record : the report card's data against its own rules (R4 to R8, R13), the ledger in git HEAD, and a search for a raw export.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkRecordDir, requireHistoryFromEnv } from "./lib/record-check.mjs";

const websiteDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { errors, warnings, notes } = checkRecordDir(websiteDir, { requireHistory: requireHistoryFromEnv() });
for (const n of notes) console.log(n);
for (const w of warnings) console.warn(`warning: ${w}`);
if (errors.length) {
  console.error(`\n${errors.length} problem(s):`);
  for (const e of errors) console.error(" - " + e);
  process.exit(1);
}
console.log("check:record OK");
