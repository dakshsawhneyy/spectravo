import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { PLATFORM_COPY } from "./copy";
import { TOOL_PAGES } from "./pages";
import { NOT_TRUE_YET, SPECTRAVO_LINES, claimsNotTrueYet, spectravoLine, spectravoStatus } from "./spectravo";

const SRC = path.join(__dirname, "..", "..");
function files(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) files(p, out);
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.ts$/.test(e.name)) out.push(p);
  }
  return out;
}

describe("the Spectravo line", () => {
  it("every tool page has its own line, and nothing else has one", () => {
    expect(Object.keys(SPECTRAVO_LINES).sort()).toEqual(TOOL_PAGES.map((p) => p.slug).sort());
    for (const p of TOOL_PAGES) expect(spectravoLine(p.slug).length).toBeGreaterThan(20);
  });

  it("says only what the composer in the code does today, per page", () => {
    expect(spectravoLine("character-counter")).toBe("Spectravo's composer shows a count for every platform as you write.");
    expect(spectravoLine("thread-splitter")).toBe("Spectravo's composer can split a long post into a thread for you to copy. It cannot post a thread yet.");
  });

  it("the thread splitter page says plainly that Spectravo cannot post a thread (main's composer says the same)", () => {
    expect(spectravoLine("thread-splitter")).toMatch(/cannot post a thread yet/);
  });

  it("the status under it says only what the front page's own list says", async () => {
    const { PLATFORMS } = await import("~/lib/site");
    const s = spectravoStatus();
    expect(s).toMatch(/^Not released yet\./);
    for (const p of PLATFORMS.filter((x) => x.state === "live")) expect(s).toContain(`${p.name} works today`);
    for (const p of PLATFORMS.filter((x) => x.state === "wip")) expect(s).toContain(p.name);
    for (const p of PLATFORMS.filter((x) => x.state !== "live" && x.state !== "wip")) expect(s).not.toContain(p.name);
  });
});

describe("no claim that Spectravo cannot back up today (S-193 F3)", () => {
  it("the list names the phrases and why each is not true yet", () => {
    const phrases = NOT_TRUE_YET.map((c) => c.phrase);
    expect(phrases).toContain("does this for you");
    expect(phrases).toContain("one calendar");
    for (const c of NOT_TRUE_YET) expect(c.why.length).toBeGreaterThan(20);
  });

  it("the finder is case-insensitive, ignores extra spaces, and returns the phrase", () => {
    expect(claimsNotTrueYet("Spectravo does this for you, from one calendar.")).toEqual(["does this for you", "one calendar"]);
    expect(claimsNotTrueYet("SPECTRAVO  DOES   THIS FOR YOU")).toEqual(["does this for you"]);
    expect(claimsNotTrueYet("Spectravo's composer shows a count for every platform as you write.")).toEqual([]);
  });

  it("neither page's words say any of them (lines, status, titles, descriptions, every platform's copy)", () => {
    for (const p of TOOL_PAGES) {
      const words = [spectravoLine(p.slug), spectravoStatus(), p.h1, p.title, p.description, p.linkText].join("\n");
      expect(claimsNotTrueYet(words), `${p.slug} page text`).toEqual([]);
    }
    expect(claimsNotTrueYet(JSON.stringify(PLATFORM_COPY))).toEqual([]);
  });

  it("no source file of the tool pages (components, pages, words) says any of them", () => {
    const dirs = [path.join(SRC, "lib", "tools"), path.join(SRC, "components", "tools"), path.join(SRC, "app", "tools")];
    const hits: string[] = [];
    for (const f of dirs.flatMap((d) => files(d))) {
      if (path.basename(f) === "spectravo.ts") continue; // the list itself has to spell them
      const found = claimsNotTrueYet(fs.readFileSync(f, "utf8"));
      if (found.length) hits.push(`${path.relative(SRC, f)}: ${found.join(", ")}`);
    }
    expect(hits).toEqual([]);
  });
});
