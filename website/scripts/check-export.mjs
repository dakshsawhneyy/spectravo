// npm run check:export   (after `npm run build`; set SITE_BASE_PATH / SITE_ORIGIN the same way as for the build)
// Crawls website/out for broken internal links and assets and checks the free tool pages. Exits 1 on any problem.
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import { checkExport } from "./lib/export-check.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = process.argv[2] ?? path.join(here, "..", "out");
const basePath = (process.env.SITE_BASE_PATH ?? "").trim().replace(/^\/+|\/+$/g, "");
// the outside addresses the tools may cite (src/lib/tools/verified-sources.json; re-checked by hand with `npm run check:sources`)
const allowedExternal = JSON.parse(fs.readFileSync(path.join(here, "..", "src", "lib", "tools", "verified-sources.json"), "utf8")).sources.map((s) => s.url);
const forbiddenClaims = JSON.parse(fs.readFileSync(path.join(here, "..", "src", "lib", "tools", "not-true-yet.json"), "utf8")).claims.map((c) => c.phrase);
const avoidWords = JSON.parse(fs.readFileSync(path.join(here, "..", "src", "lib", "tools", "plain-words.json"), "utf8")).avoid;
const { errors, notes, stats } = checkExport(outDir, { basePath: basePath ? `/${basePath}` : "", origin: (process.env.SITE_ORIGIN ?? "https://dakshsawhneyy.github.io").replace(/\/+$/, ""), allowedExternal, forbiddenClaims, avoidWords });
for (const n of notes) console.log(n);
console.log(`tool-page code checked in ${stats.toolChunks.length} file(s): ${stats.toolChunks.join(", ")}`);
if (errors.length) {
  console.error(`\n${errors.length} problem(s):`);
  for (const e of errors) console.error(" - " + e);
  process.exit(1);
}
console.log("check:export OK");
