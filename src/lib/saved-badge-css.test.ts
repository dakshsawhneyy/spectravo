import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// S-130: measured in real Chrome at 390 px, the first typed letter moved everything under the text box by 20 px: the badge changed from "Nothing to save yet" to
// "Saving…", got narrower, and the sentence next to it (Drafts save as you type...) wrapped onto one line less. The badge now keeps a fixed minimum width.
const css = readFileSync("src/app/sv/composer-v3.css", "utf8");
const rule = (sel: string) => css.split("\n").find((l) => l.startsWith(sel + " {")) ?? "";

describe("the saved badge keeps its width, so the line next to it never re-wraps", () => {
  const r = rule(".sv .c3-saved");
  it("has a minimum width of at least 12em (the longest badge words are 'Not saved, retrying' and 'Nothing to save yet', in 13px type)", () => {
    const m = /min-width:\s*([0-9.]+)em/.exec(r);
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBeGreaterThanOrEqual(12);
  });
  it("still never wraps its own words", () => {
    expect(r).toContain("white-space: nowrap");
  });
});

describe("the count under the box says '1 character', not '1 characters'", () => {
  it("the word is chosen by the number", () => {
    const src = readFileSync("src/components/composer/composer.tsx", "utf8");
    expect(src).toContain('{mainChars === 1 ? "character" : "characters"}');
    expect(src).not.toMatch(/\{fmtN\(mainChars\)\} characters</);
  });
});
