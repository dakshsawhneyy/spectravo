// S-193 L7: plain words. The pages are for people who write posts, not for people who read Unicode tables.
import { describe, expect, it } from "vitest";
import { countText } from "@/platforms/rules";
import avoid from "./plain-words.json";
import { PLATFORM_COPY, THREAD_COUNT_NOTE } from "./copy";
import { countAll } from "./counter";
import { TOOL_PAGES } from "./pages";
import { PRIVACY_TEXT } from "./privacy";
import { spectravoLine } from "./spectravo";

const found = (text: string) => avoid.avoid.filter((w) => new RegExp(w.replace(/\s+/g, "\\s+"), "i").test(text));

// every sentence a visitor can be shown by the counter for some text: feed it the texts that switch each extra line on
const SAMPLES = ["hello", "see https://example.com/a and https://example.org/b", "\u{1F468}\u200D\u{1F469}\u200D\u{1F467} family", "a * b _ c ~ d # e [f] (g) <h> {i} | j @ k \\ l", "\u0928\u092E\u0938\u094D\u0924\u0947 ".repeat(40), "x ".repeat(400)];

describe("no jargon without an explanation", () => {
  it("the word list is not empty and the finder finds each word (not vacuous)", () => {
    expect(avoid.avoid.length).toBeGreaterThan(5);
    for (const w of avoid.avoid) expect(found(`some ${w} here`)).toContain(w);
    expect(found("Chinese, Japanese and Korean characters")).toEqual([]);
  });

  it("the platform copy has none", () => {
    expect(found(JSON.stringify(PLATFORM_COPY))).toEqual([]);
  });

  it("the thread page's counting note, the privacy text, the page lines and descriptions have none", () => {
    const words = [THREAD_COUNT_NOTE, PRIVACY_TEXT, ...TOOL_PAGES.flatMap((p) => [p.h1, p.title, p.description, spectravoLine(p.slug)])].join("\n");
    expect(found(words)).toEqual([]);
  });

  it("the sentences the counter writes under each platform (links, bytes, length after backslashes, status) have none, for texts that switch each one on", () => {
    const seen = new Set<string>();
    for (const t of SAMPLES) {
      const r = countAll(t);
      if (r.status === "refused") continue;
      for (const row of r.rows) {
        for (const line of [...row.extra, row.status, ...row.problems.map((p) => p.message)]) seen.add(line);
      }
    }
    expect([...seen].some((l) => /backslash/.test(l)), "the LinkedIn line with backslashes was shown for a sample").toBe(true);
    expect([...seen].filter((l) => found(l).length)).toEqual([]);
  });
});

describe("the X card says which symbols count 2 (checked against the app's own X counter)", () => {
  it("names symbols that really count 2, and says plainly what else counts 2", () => {
    const x = PLATFORM_COPY.x.how.join(" ");
    expect(x).toMatch(/Chinese, Japanese or Korean/);
    for (const sym of ["\u2026", "\u2022", "\u20AC", "\u2122"]) {
      expect(x, `the card names ${sym}`).toContain(sym);
      expect(countText("x", sym), `${sym} counts 2 on X`).toBe(2);
    }
    expect(countText("x", "\u200F"), "a right-to-left mark counts 2 on X").toBe(2);
    expect(x).toMatch(/invisible marks that switch the writing direction/);
    expect(countText("x", "a")).toBe(1);
    expect(countText("x", "\u00E9")).toBe(1);
  });
});

describe("the thread page note explains what it names", () => {
  it("says Chinese, Japanese and Korean, and what the 3,000-byte limit is", () => {
    expect(THREAD_COUNT_NOTE).toMatch(/Chinese, Japanese and Korean/);
    expect(THREAD_COUNT_NOTE).toMatch(/3,000 bytes/);
    expect(THREAD_COUNT_NOTE).toMatch(/space the text takes up/);
    expect(THREAD_COUNT_NOTE).toMatch(/every link counts 23/);
  });
});

describe("plainWords changes words only", () => {
  it("turns CJK into plain words and leaves every number alone", async () => {
    const { plainWords } = await import("./counter");
    expect(plainWords("X allows 280 characters per post (emoji and CJK count 2, every link counts 23). This one is 799.")).toBe(
      "X allows 280 characters per post (emoji and Chinese, Japanese and Korean characters count 2, every link counts 23). This one is 799.",
    );
    expect(plainWords("nothing to change here 280")).toBe("nothing to change here 280");
  });
  it("a post card on the thread page shows the plain sentence too", async () => {
    const { countCards, initialThread } = await import("./thread");
    const c = countCards({ ...initialThread(), cards: [{ id: 1, text: "word ".repeat(200), gap: null, mid: false }] });
    expect(c[0].problems.map((p) => p.message).join(" ")).toMatch(/Chinese, Japanese and Korean/);
    expect(found(c[0].problems.map((p) => p.message).join(" "))).toEqual([]);
  });
});
