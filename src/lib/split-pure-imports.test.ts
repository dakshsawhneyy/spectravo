// S-210: the pure files really are pure. The website builds with ONLY its own npm install, so everything the website imports from ../src must reach
// no database, no network, no provider, no Node built-in, and no package the website does not install.
//
// The test walks the import graph (every `import`, `import type`, `export ... from` and `import()`, because tsc follows type-only imports too) from the
// pure entry files and fails on anything outside the allow-list. A second test runs the same walker on made-up sources, so a walker that stopped
// finding things would be caught.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("..", import.meta.url));

/** The files the website imports from ../src (website/src/**: `@/lib/alert-message`, `@/lib/status-words`, ...). */
const ENTRIES = ["lib/alert-message.ts", "lib/status-words.ts", "lib/scrub-shapes.ts", "lib/human-only-table.ts"];
/** Everything the entries may reach inside src/. The rules folder is the app's own pure text rules (the free tool pages use it too). */
const ALLOWED_APP_FILES = new Set([
  "lib/alert-message.ts",
  "lib/status-words.ts",
  "lib/scrub-shapes.ts",
  "lib/human-only-table.ts",
  "lib/check-by-hand-words.ts",
  "lib/platform-name.ts",
  "lib/schedule-time.ts",
]);
const ALLOWED_RULES_DIR = "platforms/rules/";
/** The one package the website installs for these files (website/package.json). */
const ALLOWED_PACKAGES = new Set(["twitter-text"]);
/** Text that would mean a hidden side effect inside a pure file. */
const FORBIDDEN_TEXT = [/process\.env/, /\bfetch\s*\(/, /\brequire\s*\(/, /node:/, /\bXMLHttpRequest\b/];

export function importsOf(source: string): string[] {
  const out: string[] = [];
  const re = /(?:^|[\s;}])(?:import|export)\s+(?:type\s+)?(?:[^"'`;]*?\s+from\s+)?["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;
  for (let m = re.exec(source); m; m = re.exec(source)) out.push(m[1] ?? m[2]);
  return out;
}

function resolveApp(spec: string, from: string): string | null {
  const base = spec.startsWith("@/") ? path.join(SRC, spec.slice(2)) : spec.startsWith(".") ? path.resolve(path.dirname(path.join(SRC, from)), spec) : null;
  if (base === null) return null;
  for (const cand of [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), base]) if (existsSync(cand) && /\.tsx?$/.test(cand)) return path.relative(SRC, cand).split(path.sep).join("/");
  return `UNRESOLVED:${spec}`;
}

export function walk(read: (file: string) => string, entries: string[]): { files: string[]; violations: string[] } {
  const seen = new Set<string>();
  const violations: string[] = [];
  const queue = [...entries];
  while (queue.length) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    const ok = ALLOWED_APP_FILES.has(file) || file.startsWith(ALLOWED_RULES_DIR);
    if (!ok) violations.push(`${file} is not an allowed pure file`);
    const source = read(file);
    for (const re of FORBIDDEN_TEXT) if (re.test(source.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, ""))) violations.push(`${file}: ${re}`);
    for (const spec of importsOf(source)) {
      const app = resolveApp(spec, file);
      if (app === null) {
        const pkg = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];
        if (!ALLOWED_PACKAGES.has(pkg)) violations.push(`${file} imports package "${spec}"`);
      } else if (app.startsWith("UNRESOLVED:")) violations.push(`${file}: cannot resolve ${spec}`);
      else queue.push(app);
    }
  }
  return { files: [...seen].sort(), violations };
}

const readReal = (file: string) => readFileSync(path.join(SRC, file), "utf8");

describe("S-210 the pure files import nothing but pure files", () => {
  it("no provider, database, queue, network helper, Node built-in or unlisted package is reachable", () => {
    const { files, violations } = walk(readReal, ENTRIES);
    expect(violations).toEqual([]);
    // the walker really went through the chain (a walker that sees nothing would also pass the line above)
    expect(files).toEqual(expect.arrayContaining(["lib/platform-name.ts", "platforms/rules/index.ts", "platforms/rules/twitter.ts", "lib/schedule-time.ts"]));
    expect(files.some((f) => f.startsWith("providers/") || f.startsWith("db/") || f === "lib/alerts.ts" || f === "lib/human-only.ts" || f === "lib/queue.ts")).toBe(false);
  });

  it("the entry files never name the app's heavy modules (even in a comment-free reading)", () => {
    for (const f of ENTRIES) {
      const specs = importsOf(readReal(f));
      for (const s of specs) expect(s).not.toMatch(/providers|@\/db|\/queue|provider-http|\/alerts$|human-only$|absent-by-user|pg|drizzle/);
    }
  });

  it("the walker catches what it must (made-up sources)", () => {
    const fake: Record<string, string> = {
      "lib/alert-message.ts": 'import { x } from "@/providers";\nimport type { Q } from "@/lib/queue";\nimport fs from "node:fs";\nimport pg from "pg";',
      "lib/status-words.ts": 'export { a } from "@/lib/alerts";\nconst h = process.env.X;\nconst r = await fetch("http://x");',
      "lib/scrub-shapes.ts": "",
      "lib/human-only-table.ts": 'const m = await import("@/db/schema");',
    };
    const { violations } = walk((f) => fake[f] ?? "", ENTRIES);
    const text = violations.join("\n");
    expect(text).toMatch(/providers/);
    expect(text).toMatch(/lib\/queue\.ts/);
    expect(text).toMatch(/node:fs/);
    expect(text).toMatch(/package "pg"/);
    expect(text).toMatch(/lib\/alerts\.ts/);
    expect(text).toMatch(/process\\\.env/);
    expect(text).toMatch(/fetch/);
    expect(text).toMatch(/db\/schema/);
  });

  it("importsOf reads every import form", () => {
    const s = 'import a from "a";\nimport type { B } from "b";\nimport { c, type D } from "c";\nexport { e } from "e";\nexport type { F } from "f";\nimport "side";\nconst x = import("g");\nimport {\n  h,\n  i,\n} from "h";';
    expect(importsOf(s).sort()).toEqual(["a", "b", "c", "e", "f", "g", "h", "side"].sort());
  });
});
