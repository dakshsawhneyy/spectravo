// Small helpers for the "rule of the repo" tests (no second counter, rules stay pure, no reach claims).
// They read source files as text. Nothing here is imported by the app.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const SKIP_DIRS = new Set(["node_modules", ".next", "dist", "out", "build", ".git", "coverage"]);

/** Every file under `dir` (recursive) whose name matches `pattern`. Returned paths use "/" and are relative to `root`. */
export function listFiles(root: string, dir: string, pattern: RegExp): string[] {
  const out: string[] = [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out; // a folder that does not exist on this branch (e.g. website/) is simply empty
  }
  for (const name of entries) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...listFiles(root, full, pattern));
    else if (pattern.test(name)) out.push(relative(root, full).split(sep).join("/"));
  }
  return out.sort();
}

export function readText(root: string, file: string): string {
  return readFileSync(join(root, file), "utf8");
}

/** Every module specifier a TypeScript file imports (import/export-from/require/dynamic import). Comments are ignored. */
export function importSpecifiers(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  const found: string[] = [];
  const patterns = [
    /\bimport\s+(?:type\s+)?(?:[\w*${}\s,]+?\s+from\s+)?["']([^"']+)["']/g,
    /\bexport\s+(?:type\s+)?(?:\*|\{[^}]*\})\s*(?:as\s+\w+\s*)?from\s+["']([^"']+)["']/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const re of patterns) for (const m of code.matchAll(re)) found.push(m[1]);
  return [...new Set(found)];
}
