// S-193 L2 (O4): the plain-words copy on the counter page quotes numbers (limits, link weight, emoji size...). Each one is tied here to the app's own
// rule constants or to what the app's counter really returns, so a changed rule or a typo in the copy fails a test instead of staying on the page.
import { describe, expect, it } from "vitest";
import { PLATFORM_RULES, countText } from "@/platforms/rules";
import { BYTE_LIMIT } from "@/platforms/rules/bluesky";
import { RESERVED_CHARACTERS } from "@/platforms/rules/linkedin";
import { MAX_UNIQUE_LINKS } from "@/platforms/rules/threads";
import { PLATFORM_COPY } from "./copy";

const fmt = (n: number) => n.toLocaleString("en-US");
const all = (id: keyof typeof PLATFORM_COPY) => [PLATFORM_COPY[id].limit, ...PLATFORM_COPY[id].how, ...PLATFORM_COPY[id].assumes, PLATFORM_COPY[id].estimate].join("\n");
const FAMILY = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";

describe("every number in the platform copy is the app's number", () => {
  for (const id of ["x", "bluesky", "threads", "linkedin"] as const) {
    it(`${id}: the limit sentence names the rule's limit (${PLATFORM_RULES[id].limit})`, () => {
      expect(PLATFORM_COPY[id].limit).toContain(fmt(PLATFORM_RULES[id].limit));
      expect(PLATFORM_COPY[id].limit).toMatch(/^[^.]*\d/); // starts with the number, not buried
    });
  }

  it("bluesky: the second limit is the byte limit of the rules", () => {
    expect(PLATFORM_COPY.bluesky.limit).toContain(`${fmt(BYTE_LIMIT)} bytes`);
  });

  it("linkedin: the estimate repeats the same limit as the rules (3,000), not another number", () => {
    expect(PLATFORM_COPY.linkedin.estimate).toContain(fmt(PLATFORM_RULES.linkedin.limit));
    expect(PLATFORM_COPY.linkedin.assumes.join(" ")).toContain(fmt(PLATFORM_RULES.linkedin.limit));
    expect(all("linkedin")).not.toMatch(/5,000|5000/);
  });

  it("linkedin: the number of special characters and the characters themselves are the rules' list", () => {
    expect(PLATFORM_COPY.linkedin.how.join(" ")).toContain(`${RESERVED_CHARACTERS.length} special characters`);
    for (const c of RESERVED_CHARACTERS) expect(PLATFORM_COPY.linkedin.how.join(" "), `the list shows ${c}`).toContain(c);
  });

  it("x: a link counts what the copy says, however long; an emoji and a CJK character count what it says", () => {
    const n = Number(/Every link counts (\d+)/.exec(PLATFORM_COPY.x.how.join(" "))?.[1]);
    expect(n).toBe(23);
    expect(countText("x", "https://example.com/" + "a".repeat(200))).toBe(n);
    expect(countText("x", "https://t.co/x")).toBe(n);
    expect(countText("x", "\u{1F600}")).toBe(2);
    expect(countText("x", "\u65E5\u672C")).toBe(4);
    expect(PLATFORM_COPY.x.how.join(" ")).toMatch(/Emoji and Chinese, Japanese or Korean characters count 2/);
  });

  it("threads: the emoji sizes and the link maximum in the copy are what the app counts", () => {
    const t = all("threads");
    expect(t).toContain(`${MAX_UNIQUE_LINKS} different links`);
    expect(t).toMatch(/smiley counts 4/);
    expect(countText("threads", "\u{1F600}")).toBe(4);
    expect(t).toContain("(18 for a family)");
    expect(countText("threads", FAMILY)).toBe(18);
  });
});
