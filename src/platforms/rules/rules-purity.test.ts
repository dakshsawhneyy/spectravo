// Two rules of the repo that keep the "one rules module for browser and server" promise true (design 3, N6):
//   1. every file in src/platforms/rules/ imports ONLY other files in that folder and `twitter-text`;
//   2. no second counter: nothing outside this folder counts graphemes or X-weights by itself.
// Each rule is checked against the real tree AND against planted code, so the checker itself is proven to bite.
import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { importSpecifiers, listFiles, readText } from "@/test-support/source-scan";

const ROOT = process.cwd();
const RULES_DIR = "src/platforms/rules";

/** Imports in `source` (a file in the rules folder) that are NOT allowed. */
function forbiddenImports(source: string, siblingExists: (name: string) => boolean): string[] {
  return importSpecifiers(source).filter((spec) => {
    if (spec === "twitter-text") return false;
    if (/^\.\/[\w-]+$/.test(spec)) return !siblingExists(spec.slice(2));
    return true; // "@/lib/...", "node:fs", "pg", "../x", "twitter-text/lib/y": none of these
  });
}

/** Code that does its own counting. Only the rules folder may. */
const COUNTER_PATTERNS: Array<[string, RegExp]> = [
  ["Intl.Segmenter", /\bSegmenter\b/],
  ["twitter-text", /twitter-text/],
  ["parseTweet", /\bparseTweet\b/],
  ["getTweetLength", /\bgetTweetLength\b/],
  ["a grapheme counter", /(function|const|let)\s+count(Graphemes|CodePoints)\b/],
];
function secondCounters(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  return COUNTER_PATTERNS.filter(([, re]) => re.test(code)).map(([name]) => name);
}

describe("rules modules import only each other and twitter-text (N6)", () => {
  const files = listFiles(ROOT, join(ROOT, RULES_DIR), /\.ts$/).filter((f) => !f.endsWith(".test.ts"));

  it("finds the rules files (the check is not vacuously green)", () => {
    expect(files.map((f) => f.split("/").pop())).toEqual(expect.arrayContaining(["bluesky.ts", "x.ts", "linkedin.ts", "threads.ts", "common.ts", "index.ts", "counter.ts"]));
  });

  it.each(files)("%s imports nothing else", (file) => {
    const bad = forbiddenImports(readText(ROOT, file), (name) => existsSync(join(ROOT, RULES_DIR, `${name}.ts`)));
    expect(bad).toEqual([]);
  });

  it("the checker catches planted imports", () => {
    const ok = () => true;
    expect(forbiddenImports(`import { db } from "@/db/schema";`, ok)).toEqual(["@/db/schema"]);
    expect(forbiddenImports(`import { getPool } from "@/lib/db";`, ok)).toEqual(["@/lib/db"]);
    expect(forbiddenImports(`import fs from "node:fs";`, ok)).toEqual(["node:fs"]);
    expect(forbiddenImports(`import { Pool } from "pg";`, ok)).toEqual(["pg"]);
    expect(forbiddenImports(`const x = require("undici");`, ok)).toEqual(["undici"]);
    expect(forbiddenImports(`const m = await import("../lib/alerts");`, ok)).toEqual(["../lib/alerts"]);
    expect(forbiddenImports(`export { y } from "@/lib/y";`, ok)).toEqual(["@/lib/y"]);
    expect(forbiddenImports(`import { z } from "./missing";`, () => false)).toEqual(["./missing"]);
    expect(forbiddenImports(`import { parseTweet } from "twitter-text";\nimport { a } from "./common";`, ok)).toEqual([]);
    // an import mentioned in a comment is not an import
    expect(forbiddenImports(`// import { db } from "@/db/schema";\n/* import x from "pg" */`, ok)).toEqual([]);
  });
});

describe("no second counter (like the fetch ban of N1)", () => {
  const appFiles = listFiles(ROOT, join(ROOT, "src"), /\.(ts|tsx)$/).filter(
    (f) => !f.startsWith(`${RULES_DIR}/`) && !/\.(test|breakit\.test)\.tsx?$/.test(f) && !f.startsWith("src/test-support/"),
  );

  it("scans the real app code (not vacuous)", () => {
    expect(appFiles.length).toBeGreaterThan(20);
    expect(appFiles).toContain("src/providers/bluesky.ts");
  });

  it("nothing outside src/platforms/rules counts text by itself", () => {
    const offenders = appFiles.map((f) => [f, secondCounters(readText(ROOT, f))] as const).filter(([, hits]) => hits.length > 0);
    expect(offenders).toEqual([]);
  });

  it("the checker catches a planted second counter", () => {
    expect(secondCounters(`const n = [...new Intl.Segmenter().segment(t)].length;`)).toContain("Intl.Segmenter");
    expect(secondCounters(`import { parseTweet } from "twitter-text";`)).toEqual(expect.arrayContaining(["twitter-text", "parseTweet"]));
    expect(secondCounters(`export function countGraphemes(t: string) { return Array.from(t).length }`)).toContain("a grapheme counter");
    expect(secondCounters(`import { countGraphemes } from "@/platforms/rules/common";`)).toEqual([]);
  });
});
