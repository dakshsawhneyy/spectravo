// F15 (design 7c): no inflated reach claims anywhere in src/, website/ or the README.
// Created in slice S1 so it guards everything built after it.
import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REACH_CLAIM_PATTERN, findReachClaims } from "@/test-support/reach-wording";

const made: string[] = [];
function fakeRepo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "reach-"));
  made.push(root);
  for (const [name, body] of Object.entries(files)) {
    const full = join(root, name);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, body);
  }
  return root;
}
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("reach-wording ban", () => {
  it("the real repo has no reach claims", () => {
    expect(findReachClaims(process.cwd())).toEqual([]);
  });

  // The planted phrases are assembled from pieces so this test file never contains them in one piece.
  const planted = [
    ["maxim" + "um reach"],
    ["Maximi" + "ze reach"],
    ["maximi" + "se reach"],
    ["boost " + "reach"],
    ["boost your " + "reach"],
    ["more " + "engagement"],
    ["optimi" + "zed for reach"],
    ["Optimi" + "sed for reach"],
  ];
  it.each(planted)("fails on a planted phrase in src/: %s", (phrase) => {
    const root = fakeRepo({ "src/app/page.tsx": `export const x = "Get ${phrase} today";\n` });
    const hits = findReachClaims(root);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ file: "src/app/page.tsx", line: 1 });
  });

  it("also covers website/ and README.md, with the right line number", () => {
    const root = fakeRepo({
      "website/src/pages/index.astro": "<h1>Fine</h1>\n<p>Post anywhere, " + "more " + "engagement</p>\n",
      "README.md": "# Spectravo\n\nWe " + "boost your " + "reach.\n",
      "src/ok.ts": "export const fine = 1;\n",
    });
    expect(findReachClaims(root).map((h) => `${h.file}:${h.line}`)).toEqual(["website/src/pages/index.astro:2", "README.md:3"]);
  });

  it("does not flag honest wording", () => {
    const root = fakeRepo({ "src/a.ts": '// "We make no claim about reach."\nexport const a = "Rewrites this tab to fit the platform.";\n' });
    expect(findReachClaims(root)).toEqual([]);
    expect(REACH_CLAIM_PATTERN.test("engagement metrics are out of scope")).toBe(false);
  });

  it("a missing website/ folder is fine", () => {
    expect(findReachClaims(fakeRepo({ "README.md": "# hi\n" }))).toEqual([]);
  });
});
