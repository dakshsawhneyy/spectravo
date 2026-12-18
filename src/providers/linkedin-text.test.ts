// Golden vectors for the LinkedIn text rules (design test 29), from what A0 proved on the real LinkedIn on 18 Dec 2026 (a0-facts.md).
// The expected strings are written out by hand, not computed with the function under test, so a change to the escaping fails here.
import { describe, expect, it } from "vitest";
import { LINKEDIN_LIMIT, LITTLE_RESERVED, fromLittle, prepareLinkedInText, toLittle } from "./linkedin-text";
import { RESERVED_CHARACTERS } from "@/platforms/rules/linkedin";

// The A0 texts, rebuilt exactly as scripts/m5-linkedin-live.mjs (branch m5-a0-live-checks) built them.
const NOTE =
  "Test post from Spectravo, an open-source post scheduler I am building. This is an automated test and the post will be deleted in a few minutes. Please ignore it.";
const withNote = (raw: string) => `${NOTE}\n\n${raw}`;

const TABLE: Array<[name: string, ch: string, escaped: string]> = [
  ["vertical bar", "|", "\\|"],
  ["left brace", "{", "\\{"],
  ["right brace", "}", "\\}"],
  ["at sign", "@", "\\@"],
  ["left square bracket", "[", "\\["],
  ["right square bracket", "]", "\\]"],
  ["left parenthesis", "(", "\\("],
  ["right parenthesis", ")", "\\)"],
  ["less-than sign", "<", "\\<"],
  ["greater-than sign", ">", "\\>"],
  ["hash", "#", "\\#"],
  ["backslash", "\\", "\\\\"],
  ["asterisk", "*", "\\*"],
  ["underscore", "_", "\\_"],
  ["tilde", "~", "\\~"],
];

describe("test 29: golden vectors for toLittle", () => {
  it("the reserved list is the 15 characters of the little text format, and the composer's list is the same one", () => {
    expect([...LITTLE_RESERVED].sort()).toEqual(TABLE.map((t) => t[1]).sort());
    expect([...RESERVED_CHARACTERS].sort()).toEqual([...LITTLE_RESERVED].sort());
    expect(LITTLE_RESERVED).toHaveLength(15);
  });

  for (const [name, ch, escaped] of TABLE) {
    it(`${name} (${ch}) alone and inside a word gets one backslash`, () => {
      expect(toLittle(ch)).toBe(escaped);
      expect(toLittle(`a${ch}b`)).toBe(`a${escaped}b`);
    });
  }

  it("L1/plain text is unchanged", () => {
    expect(toLittle("Spectravo test L1, please ignore.")).toBe("Spectravo test L1, please ignore.");
    expect(toLittle(NOTE)).toBe(NOTE); // the A0 note was written with no reserved character, on purpose
  });

  it("L2: #devlog #my_tag #coding stay RAW (all three became links in A0)", () => {
    const raw = withNote("Spectravo test L2 #devlog #my_tag #coding");
    expect(toLittle(raw)).toBe(raw);
  });

  it("L3: the fully escaped URL (A0: no backslash shows, the link is complete)", () => {
    expect(toLittle("Spectravo test L3 https://example.com/a_b~c(d)?x=1&y=2 end")).toBe(
      "Spectravo test L3 https://example.com/a\\_b\\~c\\(d\\)?x=1&y=2 end",
    );
  });

  it("L4: the 2,990-character escape-heavy text is 2,990 raw and 4,202 escaped (the numbers A0 reported)", () => {
    const raw = withNote("a_b(c) ".repeat(500)).slice(0, 2990);
    expect(raw).toHaveLength(2990);
    const escaped = toLittle(raw);
    expect(escaped).toHaveLength(4202);
    expect(fromLittle(escaped)).toBe(raw);
  });

  it("L6: every reserved character on its own line", () => {
    const raw = withNote(`Spectravo test L6 reserved characters\n${TABLE.map(([n, c]) => `${n}: ${c}`).join("\n")}`);
    const want = withNote(`Spectravo test L6 reserved characters\n${TABLE.map(([n, , e]) => `${n}: ${e}`).join("\n")}`);
    expect(toLittle(raw)).toBe(want);
  });

  it("L7: emoji, @name, C#, and a lone ( ; CRLF and the trailing newline are removed by prepareText, not by escaping", () => {
    const raw = withNote("Spectravo test L7 \u{1F600} emoji\r\nline two after a CRLF, mention @name, C# is fine, and a ( in the middle of a sentence\n");
    const c = prepareLinkedInText(raw);
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    expect(c.text).toBe(
      withNote("Spectravo test L7 \u{1F600} emoji\nline two after a CRLF, mention @name, C# is fine, and a ( in the middle of a sentence"),
    );
    expect(c.sent).toBe(
      withNote("Spectravo test L7 \u{1F600} emoji\nline two after a CRLF, mention \\@name, C\\# is fine, and a \\( in the middle of a sentence"),
    );
  });

  it("hashtag corners A0 did not test are escaped, never sent raw (LA-05)", () => {
    expect(toLittle("#123")).toBe("\\#123");
    expect(toLittle("#_x")).toBe("\\#\\_x");
    expect(toLittle("#tag_")).toBe("\\#tag\\_");
    expect(toLittle("(#tag)")).toBe("\\(\\#tag\\)");
    expect(toLittle("a#tag")).toBe("a\\#tag");
    expect(toLittle("#a#b")).toBe("#a\\#b");
    expect(toLittle("line one\n#tag")).toBe("line one\n#tag");
    expect(toLittle("#Äpfel und #日本語")).toBe("#Äpfel und #日本語");
  });

  it("a backslash typed by the person survives the round trip", () => {
    expect(toLittle("a\\b")).toBe("a\\\\b");
    expect(fromLittle("a\\\\b")).toBe("a\\b");
    expect(toLittle("\\(")).toBe("\\\\\\(");
  });
});

describe("test 29: round-trip property (fromLittle(toLittle(x)) === x)", () => {
  // a small deterministic generator: no extra dependency, the same 1,000 strings on every run
  let seed = 20261218;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const pieces = [...LITTLE_RESERVED, "a", "b", "z", "0", "9", " ", " ", "\n", "\u{1F600}", "\u00e9", "#tag", " #tag", " #my_tag", "https://x.dev/a_b~c(d)", "C#", "@me", "\\", "\\\\"];
  it("holds for 1,000 random strings (all 15 characters, hashtags, URLs, emoji, newlines, backslashes)", () => {
    for (let i = 0; i < 1000; i++) {
      const n = 1 + Math.floor(rnd() * 24);
      let s = "";
      for (let j = 0; j < n; j++) s += pieces[Math.floor(rnd() * pieces.length)];
      expect(fromLittle(toLittle(s)), JSON.stringify(s)).toBe(s);
    }
  });
});

describe("prepareLinkedInText: the length is counted on the RAW text (A0 / F25), never on the escaped text", () => {
  it("2,990 raw characters (4,202 escaped) are accepted", () => {
    const raw = withNote("a_b(c) ".repeat(500)).slice(0, 2990);
    const c = prepareLinkedInText(raw);
    expect(c.ok).toBe(true);
    if (c.ok) {
      expect(c.used).toBe(2990);
      expect(c.sent.length).toBe(4202);
    }
  });
  it("exactly 3,000 raw characters are accepted even when escaping doubles them; 3,001 are refused", () => {
    const edge = prepareLinkedInText("_".repeat(LINKEDIN_LIMIT));
    expect(edge.ok).toBe(true);
    if (edge.ok) expect(edge.sent).toHaveLength(6000);
    const over = prepareLinkedInText("a".repeat(LINKEDIN_LIMIT + 1));
    expect(over).toEqual({ ok: false, code: "too_long", used: 3001 });
  });
  it("counts characters people see (code points), not UTF-16 units", () => {
    expect(prepareLinkedInText("\u{1F600}".repeat(LINKEDIN_LIMIT)).ok).toBe(true);
    expect(prepareLinkedInText("\u{1F600}".repeat(LINKEDIN_LIMIT + 1)).ok).toBe(false);
  });
  it("empty and whitespace-only are refused as empty", () => {
    expect(prepareLinkedInText("")).toEqual({ ok: false, code: "empty", used: 0 });
    expect(prepareLinkedInText(" \r\n\t ")).toEqual({ ok: false, code: "empty", used: 0 });
  });
  it("the length limit is about the trimmed, LF text (a trailing newline and CRLF do not count)", () => {
    const edge = `${"a".repeat(LINKEDIN_LIMIT - 1)}\r\n`;
    expect(prepareLinkedInText(edge).ok).toBe(true);
  });
});
