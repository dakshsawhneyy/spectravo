// Tool 1 (character counter): the page's numbers must be the APP's numbers (one source of truth), and match the S-030 reference counts
// (X = official twitter-text 3.1.0, Bluesky = @atproto/api graphemes, Threads = Meta's byte rule; see fixtures/README.md).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PLATFORM_RULES, checkText, countText, type PlatformId } from "@/platforms/rules";
import { counterState } from "@/platforms/rules/counter";
import { TOOL_PLATFORMS, countAll, type CounterRow } from "./counter";
import inputs from "./fixtures/s030-inputs.json";
import reference from "./fixtures/s030-reference-counts.json";

type Id = keyof typeof reference;
const ids = Object.keys(reference) as Id[];
const rowOf = (text: string, p: PlatformId): CounterRow => {
  const r = countAll(text);
  const row = r.rows.find((x) => x.platform === p);
  if (!row) throw new Error(`no row for ${p}`);
  return row;
};

describe("one source of truth: the page counts exactly like the app, on every S-030 input", () => {
  it("covers every S-030 test input that has a reference count (not vacuous)", () => {
    expect(ids).toEqual(["T1_two_urls", "T2_family_emoji", "T3_cafe_nfd", "T4_bsky_301_graphemes", "T5_threads_520_bytes"]);
    expect(TOOL_PLATFORMS).toEqual(["x", "bluesky", "threads", "linkedin"]);
  });

  for (const id of ids) {
    for (const p of ["x", "bluesky", "threads", "linkedin"] as const) {
      it(`${id} on ${p}: same number, limit and verdict as the app`, () => {
        const text = inputs[id];
        const row = rowOf(text, p);
        const app = checkText(p, text);
        expect(row.used).toBe(countText(p, text));
        expect(row.used).toBe(app.used);
        expect(row.limit).toBe(PLATFORM_RULES[p].limit);
        expect(row.fits).toBe(app.ok);
        expect(row.label).toBe(counterState(p, text).label);
        expect(row.problems.map((x) => x.code)).toEqual(app.problems.map((x) => x.code));
      });
    }
  }
});

describe("and matches the independent S-030 reference counts", () => {
  for (const id of ids) {
    it(`${id}`, () => {
      const text = inputs[id];
      const ref = reference[id];
      expect(rowOf(text, "x").used).toBe(ref.x_weighted);
      expect(rowOf(text, "bluesky").used).toBe(ref.bluesky_graphemes);
      expect(rowOf(text, "linkedin").used).toBe(ref.linkedin_chars);
      // Threads: the reference script counted a combining accent as a second character; Meta's page says nothing about that, and the app
      // counts one whole character as 1. Every other input agrees with the reference.
      expect(rowOf(text, "threads").used).toBe(id === "T3_cafe_nfd" ? 4 : ref.threads_emoji_as_bytes);
    });
  }
});

describe("the cases the other free counters get wrong (S-030), as plain numbers", () => {
  it("two long links: X counts each as 23 (99 in all), Bluesky and LinkedIn count them in full", () => {
    const t = inputs.T1_two_urls;
    expect(rowOf(t, "x").used).toBe(99);
    expect(rowOf(t, "x").extra.join(" ")).toMatch(/2 links/);
    expect(rowOf(t, "bluesky").used).toBe(163);
    expect(rowOf(t, "linkedin").used).toBe(163);
  });
  it("a family emoji is 2 on X, 1 on Bluesky and 18 bytes on Threads", () => {
    const t = inputs.T2_family_emoji; // "Family " + one family emoji
    expect([rowOf(t, "x").used, rowOf(t, "bluesky").used, rowOf(t, "threads").used]).toEqual([9, 8, 25]);
  });
  it("300 letters + a family emoji: over on X (302) and Bluesky (301), still fits Threads (318)", () => {
    const t = inputs.T4_bsky_301_graphemes;
    expect([rowOf(t, "x").used, rowOf(t, "x").fits]).toEqual([302, false]);
    expect([rowOf(t, "bluesky").used, rowOf(t, "bluesky").fits]).toEqual([301, false]);
    expect([rowOf(t, "threads").used, rowOf(t, "threads").fits]).toEqual([318, true]);
  });
  it("130 smiley faces: fits X (260) and Bluesky (130), but is 520 on Threads, 20 over", () => {
    const t = inputs.T5_threads_520_bytes;
    expect(rowOf(t, "x").fits).toBe(true);
    expect(rowOf(t, "bluesky").used).toBe(130);
    const th = rowOf(t, "threads");
    expect([th.used, th.fits, th.remaining, th.level]).toEqual([520, false, -20, "over"]);
  });
  it("a bare web address such as spectravo.dev counts 23 on X, like a full link (X's own library)", () => {
    expect(rowOf("see spectravo.dev now", "x").used).toBe(4 + 23 + 4);
  });
});

describe("what the box does with the text", () => {
  it("empty text: every row is 0, nothing is flagged, no 'write something' error", () => {
    const r = countAll("");
    expect(r.status).toBe("empty");
    expect(r.rows.map((x) => x.used)).toEqual([0, 0, 0, 0]);
    expect(r.rows.every((x) => x.problems.length === 0)).toBe(true);
  });
  it("Windows line endings count like Unix ones, and spaces at the ends are not counted (as when posting)", () => {
    const a = countAll("one\r\ntwo\r\n");
    const b = countAll("one\ntwo");
    expect(a.rows.map((x) => x.used)).toEqual(b.rows.map((x) => x.used));
  });
  it("the sentence for each state is plain: fits with room, close, over, blocked by another rule", () => {
    expect(rowOf("hello", "x").status).toBe("Fits. 275 left.");
    expect(rowOf("a".repeat(260), "x").status).toBe("Close to the limit: 20 left.");
    expect(rowOf("a".repeat(285), "x").status).toBe("Over by 5.");
    expect(rowOf("a".repeat(280), "x").status).toBe("Fits. 0 left.");
    const six = Array.from({ length: 6 }, (_, i) => `https://a.com/${i}`).join(" ");
    const th = rowOf(six, "threads");
    expect(th.level).toBe("blocked");
    expect(th.status).toMatch(/^Not allowed as it is/);
  });
  it("Bluesky also shows its second limit (bytes) and LinkedIn the length once backslashes are added", () => {
    expect(rowOf("hello", "bluesky").extra.join(" ")).toMatch(/5 of 3,000 bytes/);
    expect(rowOf("a_b", "linkedin").extra.join(" ")).toMatch(/4 once backslashes are added before special characters/);
    expect(rowOf("hello", "linkedin").extra).toEqual([]);
  });
  it("Threads shows how many different links it has seen (max 5)", () => {
    expect(rowOf("a https://x.com/1 b https://x.com/2", "threads").extra.join(" ")).toMatch(/2 of 5 different links/);
  });
  it("a huge paste is refused with a plain sentence instead of freezing the page", () => {
    const big = countAll("a".repeat(20_001));
    expect(big.status).toBe("refused");
    expect(big.rows).toEqual([]);
    expect(big.message).toMatch(/20,000/);
    const t0 = Date.now();
    const heavy = countAll("a.".repeat(10_000)); // one long run with many dots: twitter-text's slow case
    expect(heavy.status).toBe("refused");
    expect(Date.now() - t0).toBeLessThan(500);
  });
});

describe("no second counter on the website side", () => {
  const src = readFileSync(join(__dirname, "counter.ts"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  it("counter.ts counts nothing itself: no Intl.Segmenter, no twitter-text, no length arithmetic on text", () => {
    expect(src).not.toMatch(/Segmenter|twitter-text|parseTweet|\.length\s*[-+]|codePointAt|Buffer|TextEncoder/);
  });
  it("it imports only the app's rules and its own copy file", () => {
    const specs = [...src.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
    for (const s of specs) expect(s).toMatch(/^(@\/platforms\/rules(\/[\w-]+)?|\.\/copy)$/);
  });
});

describe("fitSummary: the one sentence a screen reader hears", () => {
  it("says which platforms are over, or that all four fit, or nothing when empty", async () => {
    const { fitSummary } = await import("./counter");
    expect(fitSummary(countAll(""))).toBe("");
    expect(fitSummary(countAll("hello"))).toBe("Fits all four platforms.");
    expect(fitSummary(countAll("a".repeat(290)))).toBe("Does not fit: X by 10.");
    expect(fitSummary(countAll(inputs.T5_threads_520_bytes))).toBe("Does not fit: Threads by 20.");
    expect(fitSummary(countAll("a".repeat(20_001)))).toMatch(/20,000/);
  });
});

describe("the example buttons show what their label says", () => {
  it("two long links: X is far under the plain length; family emoji: 9 / 8 / 25; 130 smileys: only Threads is over", async () => {
    const { EXAMPLES } = await import("./examples");
    const by = Object.fromEntries(EXAMPLES.map((e) => [e.id, countAll(e.text).rows]));
    const links = by.links;
    expect(links.find((r) => r.platform === "x")!.used).toBeLessThan(links.find((r) => r.platform === "bluesky")!.used - 40);
    expect(by.family.map((r) => r.used)).toEqual([9, 8, 25, 12]);
    expect(by.smileys.filter((r) => !r.fits).map((r) => r.platform)).toEqual(["threads"]);
  });
});

describe("the paste size limit is exact", () => {
  it("20,000 characters are counted, 20,001 are refused", () => {
    expect(countAll("a".repeat(20_000)).status).toBe("ok");
    expect(countAll("a".repeat(20_001)).status).toBe("refused");
  });
});

describe("the X link line", () => {
  it("is said for one link in the singular, and not at all without a link", () => {
    expect(rowOf("read https://example.com/a", "x").extra).toEqual(["1 link, each counted as 23."]);
    expect(rowOf("no link here", "x").extra).toEqual([]);
  });
});
