import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { listRepoFiles, repoRoot } from "./repo";

// Test 65 (lint half): hostile strings (a platform username, a pasted Client ID) are rendered ESCAPED, so raw-HTML injection is banned.
// React escapes by default; `dangerouslySetInnerHTML` is the one switch that turns that off, and nothing needs it.
describe("65 no dangerouslySetInnerHTML in the source", () => {
  const files = listRepoFiles().filter((f) => f.startsWith("src/") && /\.(ts|tsx|js|jsx|mjs)$/.test(f) && !f.startsWith("src/repo-safety/"));

  it("finds source files to check", () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it("no file uses it", () => {
    const hits = files.filter((f) => readFileSync(path.join(repoRoot, f), "utf8").includes("dangerouslySetInnerHTML"));
    expect(hits).toEqual([]);
  });

  it("break-it: the check would see it", () => {
    expect('<div dangerouslySetInnerHTML={{ __html: x }} />'.includes("dangerouslySetInnerHTML")).toBe(true);
  });
});
