// npm run check:export   (after `npm run build`; set SITE_BASE_PATH / SITE_ORIGIN the same way as for the build)
// Crawls website/out for broken internal links and assets and checks the free tool pages. Exits 1 on any problem.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkExport } from "./lib/export-check.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = process.argv[2] ?? path.join(here, "..", "out");
const basePath = (process.env.SITE_BASE_PATH ?? "").trim().replace(/^\/+|\/+$/g, "");
const { errors, notes, stats } = checkExport(outDir, { basePath: basePath ? `/${basePath}` : "", origin: (process.env.SITE_ORIGIN ?? "https://dakshsawhneyy.github.io").replace(/\/+$/, "") });
for (const n of notes) console.log(n);
console.log(`tool-page code checked in ${stats.toolChunks.length} file(s): ${stats.toolChunks.join(", ")}`);
if (errors.length) {
  console.error(`\n${errors.length} problem(s):`);
  for (const e of errors) console.error(" - " + e);
  process.exit(1);
}
console.log("check:export OK");
