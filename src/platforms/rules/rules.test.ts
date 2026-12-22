import { describe, expect, it } from "vitest";
import { PLATFORM_IDS, PLATFORM_RULES, checkText, countText, isPlatformId } from "./index";
import { counterState } from "./counter";
import { RESERVED_CHARACTERS, escapedCount } from "./linkedin";
import { uniqueLinks } from "./threads";

const FAMILY = "👨‍👩‍👧‍👦"; // 4 people joined by 3 zero-width joiners: 7 code points, ONE thing a person sees
const codes = (platform: Parameters<typeof checkText>[0], text: string) => checkText(platform, text).problems.map((p) => p.code);

describe("S1 break tests: counting", () => {
  it("ZWJ family emoji: Bluesky 1, X 2, Threads = its UTF-8 bytes (25)", () => {
    expect(countText("bluesky", FAMILY)).toBe(1);
    expect(countText("x", FAMILY)).toBe(2);
    // 4 emoji x 4 bytes + 3 joiners x 3 bytes. Over-counts on purpose: the docs do not say how ZWJ sequences count.
    expect(countText("threads", FAMILY)).toBe(25);
  });

  it("an ordinary letter is 1 on Threads, an ordinary emoji is its 4 bytes, a flag is 8", () => {
    expect(countText("threads", "hello")).toBe(5);
    expect(countText("threads", "😀")).toBe(4);
    expect(countText("threads", "🇮🇳")).toBe(8);
    expect(countText("threads", "7️⃣")).toBe(7); // keycap: 1 + 3 (variation selector) + 3 (combining keycap)
  });

  it.each([
    ["bluesky", 300],
    ["x", 280],
    ["threads", 500],
    ["linkedin", 3000],
  ] as const)("%s: exactly the limit (%i) passes, one more is refused with too_long", (platform, limit) => {
    const at = checkText(platform, "a".repeat(limit));
    expect(at.ok).toBe(true);
    expect(at.used).toBe(limit);
    expect(at.limit).toBe(limit);
    const over = checkText(platform, "a".repeat(limit + 1));
    expect(over.ok).toBe(false);
    expect(over.used).toBe(limit + 1);
    expect(over.problems.map((p) => p.code)).toContain("too_long");
    expect(over.problems[0].severity).toBe("error");
  });

  it("the Bluesky message names the real count (same wording as the old server check)", () => {
    expect(checkText("bluesky", "a".repeat(301)).problems[0].message).toBe("Bluesky allows 300 characters per post. This one is 301.");
  });

  it("CRLF and lone CR count exactly like LF on every platform (browser and server run the same function)", () => {
    const lf = "line one\n\nline two\nline three 🎉";
    const crlf = lf.replace(/\n/g, "\r\n");
    const cr = lf.replace(/\n/g, "\r");
    for (const id of PLATFORM_IDS) {
      expect(countText(id, crlf), id).toBe(countText(id, lf));
      expect(countText(id, cr), id).toBe(countText(id, lf));
      expect(checkText(id, crlf), id).toEqual(checkText(id, lf));
    }
  });

  it("leading and trailing whitespace is not counted (it is not posted)", () => {
    for (const id of PLATFORM_IDS) expect(countText(id, "  hi\n\n"), id).toBe(countText(id, "hi"));
  });

  it("NFD 'café' (e + combining accent) counts like NFC 'café' on Bluesky, X and Threads; LinkedIn over-counts by one (safe direction)", () => {
    const nfc = "caf\u00e9";
    const nfd = "cafe\u0301";
    expect(nfd).not.toBe(nfc);
    for (const id of ["bluesky", "x", "threads"] as const) {
      expect(countText(id, nfd), id).toBe(4);
      expect(countText(id, nfc), id).toBe(4);
    }
    expect(countText("linkedin", nfc)).toBe(4);
    expect(countText("linkedin", nfd)).toBe(5);
  });

  it("every URL costs 23 on X, however long, and its full length on Bluesky", () => {
    const url = "https://example.com/" + "very/long/path/".repeat(10) + "?q=1";
    expect(url.length).toBeGreaterThan(150);
    expect(countText("x", url)).toBe(23);
    expect(countText("x", `read this ${url} now`)).toBe("read this ".length + 23 + " now".length);
    expect(countText("bluesky", url)).toBe(url.length);
    // two links = 46
    expect(countText("x", `${url} ${url}x`)).toBe(23 + 1 + 23);
  });

  it("X emoji and CJK count 2", () => {
    expect(countText("x", "😀")).toBe(2);
    expect(countText("x", "日本語")).toBe(6);
  });

  it("X refuses a character it does not allow (an unassigned noncharacter), with a plain message", () => {
    const r = checkText("x", "hi \uFFFE there");
    expect(r.ok).toBe(false);
    expect(r.problems.map((p) => p.code)).toContain("invalid_characters");
  });

  it("empty or whitespace-only text is an 'empty' error on every platform, with used 0", () => {
    for (const id of PLATFORM_IDS) {
      const r = checkText(id, " \r\n\t ");
      expect(r.ok, id).toBe(false);
      expect(r.used, id).toBe(0);
      expect(codes(id, " \n "), id).toEqual(["empty"]);
    }
  });
});

describe("S1 break tests: Threads links and tags", () => {
  const link = (n: number) => `https://example.com/${n}`;

  it("6 different links: refused (too_many_links). 5: fine", () => {
    const five = [1, 2, 3, 4, 5].map(link).join(" ");
    const six = [1, 2, 3, 4, 5, 6].map(link).join(" ");
    expect(checkText("threads", five).ok).toBe(true);
    const r = checkText("threads", six);
    expect(r.ok).toBe(false);
    expect(r.problems.map((p) => p.code)).toContain("too_many_links");
    expect(r.problems.find((p) => p.code === "too_many_links")!.message).toContain("6");
  });

  it("the same link repeated 6 times is ONE unique link", () => {
    const text = Array.from({ length: 6 }, () => `see ${link(1)}`).join(" ");
    expect(uniqueLinks(text)).toEqual([link(1)]);
    expect(checkText("threads", text).ok).toBe(true);
  });

  it("only one topic tag counts: the second is a warning, not a block", () => {
    const r = checkText("threads", "building in public #indiedev #buildinpublic");
    expect(r.ok).toBe(true);
    expect(r.problems.map((p) => [p.code, p.severity])).toEqual([["extra_tags", "warning"]]);
    expect(checkText("threads", "one tag #indiedev").problems).toEqual([]);
    // the same tag twice is still one tag
    expect(checkText("threads", "#indiedev again #IndieDev").problems).toEqual([]);
  });

  it("other platforms do not complain about links or tags", () => {
    const six = [1, 2, 3, 4, 5, 6].map(link).join(" ") + " #a #b";
    expect(checkText("bluesky", six).ok).toBe(true);
    expect(checkText("linkedin", six).ok).toBe(true);
  });
});

describe("S1 break tests: LinkedIn reserved characters", () => {
  it("lists the 15 reserved characters from LinkedIn's little-text-format page", () => {
    expect([...RESERVED_CHARACTERS].join(" ")).toBe("| { } @ [ ] ( ) < > # \\ * _ ~");
    expect(RESERVED_CHARACTERS).toHaveLength(15);
  });

  it("a normal dev post of 76 characters grows to 88 once escaped (the F11 case)", () => {
    // 76 characters, 12 of them reserved: @ ( ) # # _ _ [ ] * * \
    const text = "Shipped v2.1 @spectra (beta) #buildinpublic #dev: my_var_x [done] *fast* a\\b";
    expect(Array.from(text).length).toBe(76);
    const r = checkText("linkedin", text);
    expect(r.used).toBe(76);
    expect(r.escapedUsed).toBe(88);
    expect(r.ok).toBe(true);
    expect(r.problems).toEqual([]); // 88 is far below 3,000: shown, not warned
  });

  it("escapedCount doubles every reserved character and only those", () => {
    expect(escapedCount("plain text")).toBe(10);
    expect(escapedCount("a_b")).toBe(4);
    expect(escapedCount(RESERVED_CHARACTERS.join(""))).toBe(30);
  });

  it("a text under 3,000 that escapes to over 3,000 WARNS ('about N after escaping') and does not block", () => {
    const text = "#".repeat(2000) + "a".repeat(500); // 2,500 characters, 4,500 escaped
    const r = checkText("linkedin", text);
    expect(r.used).toBe(2500);
    expect(r.escapedUsed).toBe(4500);
    expect(r.ok).toBe(true);
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0]).toMatchObject({ code: "escaped_may_exceed", severity: "warning" });
    expect(r.problems[0].message).toContain("About 4500");
  });

  it("over 3,000 as typed is an error; emoji count as one code point each (surrogate pairs are not double counted)", () => {
    expect(checkText("linkedin", "😀".repeat(3000)).ok).toBe(true);
    expect(checkText("linkedin", "😀".repeat(3001)).ok).toBe(false);
  });
});

describe("S1 break tests: a long paste stays responsive", () => {
  it("50,000 characters: every platform answers in well under a second", () => {
    const sentence = "Shipping small things every day beats shipping big things never. See https://example.com/x for more 🎉 #dev ";
    const big = sentence.repeat(Math.ceil(50_000 / sentence.length)).slice(0, 50_000);
    expect(big.length).toBe(50_000);
    for (const id of PLATFORM_IDS) {
      const t0 = performance.now();
      const r = checkText(id, big);
      const ms = performance.now() - t0;
      expect(r.ok, id).toBe(false); // way over every limit
      expect(ms, `${id} took ${ms.toFixed(0)} ms`).toBeLessThan(1000);
    }
  });

  it("50,000 characters of one unbroken string and of emoji do not blow up either", () => {
    for (const text of ["a".repeat(50_000), "😀".repeat(25_000), FAMILY.repeat(7_000)]) {
      for (const id of PLATFORM_IDS) {
        const t0 = performance.now();
        checkText(id, text);
        expect(performance.now() - t0, id).toBeLessThan(1500);
      }
    }
  });
});

describe("the registry", () => {
  it("has exactly the four platforms, each with its documented limit", () => {
    expect(Object.fromEntries(PLATFORM_IDS.map((id) => [id, PLATFORM_RULES[id].limit]))).toEqual({ bluesky: 300, x: 280, linkedin: 3000, threads: 500 });
    expect(isPlatformId("x")).toBe(true);
    expect(isPlatformId("mastodon")).toBe(false);
    expect(isPlatformId(undefined)).toBe(false);
  });
});

describe("live counter logic", () => {
  it("empty / ok / near / over / blocked", () => {
    expect(counterState("x", "").level).toBe("empty");
    expect(counterState("x", "hello")).toMatchObject({ level: "ok", used: 5, limit: 280, remaining: 275, label: "5 / 280", ok: true });
    expect(counterState("x", "a".repeat(252)).level).toBe("near"); // 90% of 280
    expect(counterState("x", "a".repeat(251)).level).toBe("ok");
    expect(counterState("x", "a".repeat(281))).toMatchObject({ level: "over", remaining: -1, ok: false });
    const links = [1, 2, 3, 4, 5, 6].map((n) => `https://example.com/${n}`).join(" ");
    expect(counterState("threads", links)).toMatchObject({ level: "blocked", ok: false });
  });

  it("errors are listed before warnings", () => {
    const s = counterState("threads", [1, 2, 3, 4, 5, 6].map((n) => `https://e.com/${n}`).join(" ") + " #a #b");
    expect(s.problems.map((p) => p.severity)).toEqual(["error", "warning"]);
  });

  it("gives the same numbers as the server check for the same text", () => {
    const text = "Ship it 🎉\r\nsecond line https://spectravo.dev";
    for (const id of PLATFORM_IDS) {
      const c = counterState(id, text);
      const s = checkText(id, text);
      expect([c.used, c.limit, c.ok]).toEqual([s.used, s.limit, s.ok]);
    }
  });
});
