// npm run check:export   (after `npm run build`; set SITE_BASE_PATH / SITE_ORIGIN the same way as for the build)
// Crawls website/out for broken internal links and assets and checks the free tool pages and the docs pages. Exits 1 on any problem.
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import { checkExport } from "./lib/export-check.mjs";
import { docsExpectedPaths } from "./lib/docs-paths.mjs";
import { checkRecordPage } from "./lib/record-export-check.mjs";
import { checkRecordDir, requireHistoryFromEnv } from "./lib/record-check.mjs";
import { floorStatus } from "../src/lib/record/gate.mjs";
import { BOXES, summarize } from "../src/lib/record/summary.mjs";
import { PLATFORMS as RECORD_PLATFORMS } from "../src/lib/record/ledger-schema.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = process.argv[2] ?? path.join(here, "..", "out");
const basePath = (process.env.SITE_BASE_PATH ?? "").trim().replace(/^\/+|\/+$/g, "");
const readJson = (...p) => JSON.parse(fs.readFileSync(path.join(here, "..", ...p), "utf8"));
// the outside addresses the tools may cite (src/lib/tools/verified-sources.json; re-checked by hand with `npm run check:sources`)
const allowedExternal = readJson("src", "lib", "tools", "verified-sources.json").sources.map((s) => s.url);
const forbiddenClaims = readJson("src", "lib", "tools", "not-true-yet.json").claims.map((c) => c.phrase);
const avoidWords = readJson("src", "lib", "tools", "plain-words.json").avoid;
// the docs pages' own lists (S-276): outside addresses, phrases not true today, jargon, and the pages that must exist
const docs = {
  allowedExternal: readJson("src", "lib", "docs", "verified-links.json").sources.map((s) => s.url),
  forbiddenClaims: readJson("src", "lib", "docs", "not-true-yet.json").claims.map((c) => c.phrase),
  avoidWords: readJson("src", "lib", "docs", "plain-words.json").avoid,
  expectedPaths: docsExpectedPaths(),
  repoBlobPrefix: "https://github.com/dakshsawhneyy/spectravo/blob/main/",
};
const { errors, notes, stats } = checkExport(outDir, { basePath: basePath ? `/${basePath}` : "", origin: (process.env.SITE_ORIGIN ?? "https://dakshsawhneyy.github.io").replace(/\/+$/, ""), allowedExternal, forbiddenClaims, avoidWords, docs });
// the report card (S-301): its data files against their own rules, then the built page against the ledger
const websiteDir = path.join(here, "..");
const data = checkRecordDir(websiteDir, { requireHistory: requireHistoryFromEnv() });
const ledger = readJson("src", "data", "record-ledger.json");
const recordPage = checkRecordPage(outDir, {
  path: "/report-card/",
  basePath: basePath ? `/${basePath}` : "",
  origin: (process.env.SITE_ORIGIN ?? "https://dakshsawhneyy.github.io").replace(/\/+$/, ""),
  bannedPatterns: readJson("src", "lib", "record", "banned.json").banned,
  forbiddenClaims: [...forbiddenClaims, ...docs.forbiddenClaims],
  avoidWords: [...new Set([...avoidWords, ...docs.avoidWords])],
  expected: summarize(ledger),
  floorMet: floorStatus(ledger).met,
  sentLinks: ledger.lines.filter((l) => l.link).map((l) => l.link),
  repoPrefix: "https://github.com/dakshsawhneyy/spectravo/",
  checks: readJson("src", "data", "checks.json"),
  boxIds: BOXES.map((b) => b.id),
  platformIds: RECORD_PLATFORMS,
});
errors.push(...data.errors.map((e) => `report card data: ${e}`), ...recordPage.errors);
notes.push(...data.notes, ...recordPage.notes);
for (const w of data.warnings) notes.push(`warning: ${w}`);
for (const n of notes) console.log(n);
console.log(`tool-page code checked in ${stats.toolChunks.length} file(s): ${stats.toolChunks.join(", ")}; ${stats.docsPages} docs page(s) checked`);
if (errors.length) {
  console.error(`\n${errors.length} problem(s):`);
  for (const e of errors) console.error(" - " + e);
  process.exit(1);
}
console.log("check:export OK");
