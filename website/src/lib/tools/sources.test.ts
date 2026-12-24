// S-193 F2: a source link that goes dead must not sit next to "rules last read on ..." unnoticed.
// No network here: the pages' links are compared with a short list of addresses a person opened (verified-sources.json).
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { PLATFORM_COPY, RULES_READ_ON } from "./copy";
import { VERIFIED_SOURCES, oldestCheck, plainDate, unverifiedUrls } from "./sources";

const SRC = path.join(__dirname, "..", "..");

function files(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) files(p, out);
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.ts$/.test(e.name)) out.push(p);
  }
  return out;
}

// The words of the tool pages: the lib folder, the two page folders and the tool components.
const COPY_FILES = [path.join(SRC, "lib", "tools"), path.join(SRC, "components", "tools"), path.join(SRC, "app", "tools")].flatMap((d) => files(d));
// examples.ts holds sample text a visitor can load into the box (it is typed text, never a link on the page).
const isSampleText = (f: string) => path.basename(f) === "examples.ts";

describe("every source link of the tool pages is on the verified list", () => {
  it("the four platform source links are", () => {
    for (const [id, c] of Object.entries(PLATFORM_COPY)) expect(unverifiedUrls(c.source.url), `${id} source link`).toEqual([]);
  });

  it("no outside address anywhere in the tools' words or components is missing from the list", () => {
    const seen: string[] = [];
    for (const f of COPY_FILES) {
      if (isSampleText(f)) continue;
      const bad = unverifiedUrls(fs.readFileSync(f, "utf8"));
      if (bad.length) seen.push(`${path.relative(SRC, f)}: ${bad.join(" ")}`);
    }
    expect(seen).toEqual([]);
  });

  it("the check is not vacuous: it finds the files and at least the four links", () => {
    expect(COPY_FILES.length).toBeGreaterThan(8);
    const all = COPY_FILES.map((f) => fs.readFileSync(f, "utf8")).join("\n");
    for (const s of VERIFIED_SOURCES) expect(all, s.url).toContain(s.url);
  });

  it("an address that is not on the list is reported (the old atproto address, a changed path, a plain http copy, http after a full stop)", () => {
    const old = "https://github.com/bluesky-social/atproto/blob/main/lexicons/app/bsky/feed/post.json";
    expect(unverifiedUrls(`see ${old}`)).toEqual([old]);
    expect(unverifiedUrls(`see ${old}.`)).toEqual([old]);
    expect(unverifiedUrls("https://docs.x.com/fundamentals/counting-characters-v2")).toHaveLength(1);
    expect(unverifiedUrls("http://docs.x.com/fundamentals/counting-characters")).toHaveLength(1);
    expect(unverifiedUrls(`href="${VERIFIED_SOURCES[0].url}"`)).toEqual([]);
    expect(unverifiedUrls(`${VERIFIED_SOURCES[0].url}.`)).toEqual([]);
  });

  it("the Bluesky source is the canonical bsky repository, not the atproto one that dropped the file", () => {
    expect(PLATFORM_COPY.bluesky.source.url).toBe("https://github.com/bluesky-social/bsky/blob/main/lexicons/app/bsky/feed/post.json");
    expect(VERIFIED_SOURCES.some((s) => s.url.includes("bluesky-social/atproto"))).toBe(false);
  });
});

describe("the list itself", () => {
  it("has https addresses only, no repeats, a real past date, and phrases to look for", () => {
    const urls = VERIFIED_SOURCES.map((s) => s.url);
    expect(new Set(urls).size).toBe(urls.length);
    for (const s of VERIFIED_SOURCES) {
      expect(s.url).toMatch(/^https:\/\//);
      if (s.fetchUrl) expect(s.fetchUrl).toMatch(/^https:\/\//);
      expect(s.checkedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Date.parse(`${s.checkedOn}T00:00:00Z`)).toBeLessThanOrEqual(Date.now() + 86_400_000);
      expect(s.mustContain.length).toBeGreaterThan(0);
      expect(s.says.length).toBeGreaterThan(10);
    }
  });

  it("every platform's source link is on the list, and every list entry belongs to a platform", () => {
    const shown = Object.values(PLATFORM_COPY).map((c) => c.source.url).sort();
    expect(VERIFIED_SOURCES.map((s) => s.url).sort()).toEqual(shown);
  });
});

describe('"rules last read on" is true', () => {
  it("is the date of the OLDEST check on the list: the pages never claim a fresher read than the least recently checked source", () => {
    expect(RULES_READ_ON).toBe(oldestCheck());
  });

  it("changes when one source is older (mutant: the newest date, or a hand-typed date)", () => {
    const older = VERIFIED_SOURCES.map((s, i) => (i === 0 ? { ...s, checkedOn: "2026-12-05" } : s));
    expect(oldestCheck(older)).toBe("5 Dec 2026");
    expect(oldestCheck(older)).not.toBe(oldestCheck());
  });

  it("writes dates plainly", () => {
    expect(plainDate("2026-12-22")).toBe("22 Dec 2026");
    expect(plainDate("2026-01-05")).toBe("5 Jan 2026");
    expect(() => plainDate("22 Dec 2026")).toThrow();
  });
});
