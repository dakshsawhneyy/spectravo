// 62c (2): every recorded fixture under src/providers/fixtures/** must pass assertScrubbed.
// In S2a there are no fixtures yet, so this passes on zero files by design (the harness exists before the first recording).
// A0, A2 and B1 add fixtures; from then on this test guards them. It also fails if a file there is not JSON.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { assertScrubbed } from "@/test-support/scrub";

const FIXTURES = path.resolve(__dirname, "fixtures");

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

const files = existsSync(FIXTURES) ? walk(FIXTURES) : [];

describe("62c (2) recorded fixtures are scrubbed", () => {
  it(`checks every file under src/providers/fixtures (${files.length} today)`, () => {
    expect(Array.isArray(files)).toBe(true);
  });

  for (const file of files) {
    const rel = path.relative(FIXTURES, file);
    it(`${rel} passes assertScrubbed`, () => {
      expect(file.endsWith(".json"), `${rel}: fixtures must be .json`).toBe(true);
      assertScrubbed(JSON.parse(readFileSync(file, "utf8")), rel);
    });
  }
});
