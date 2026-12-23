// The docs pages that must exist in the export, read from src/lib/docs/pages.ts (the one list) so the checker cannot drift from the site.
// A plain-text read on purpose: this script runs with Node alone, no TypeScript. scripts/export-check.test.ts proves the read finds every page.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function docsExpectedPaths(source) {
  const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "lib", "docs", "pages.ts");
  const text = source ?? fs.readFileSync(file, "utf8");
  return [...text.matchAll(/\bpath:\s*"(\/docs\/[^"]*)"/g)].map((m) => m[1]);
}
