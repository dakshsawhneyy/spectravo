import { describe, expect, it } from "vitest";
import { PLATFORM_IDS, checkText, countText } from "./index";
import { BYTE_LIMIT, byteCount } from "./bluesky";
import { counterState } from "./counter";
import { prepareText, utf8ByteLength, countGraphemes } from "./common";

// S-051 / Skeptic S-046 R1: Bluesky's lexicon also limits the post text to 3,000 UTF-8 BYTES (maxLength),
// and R2: the counter and the publish path must count the SAME string (prepareText(body)).

const CONJUNCT = "क्षि"; // Devanagari: 1 grapheme, 12 bytes (क + ् + ष + ि)
const FAMILY = "👨‍👩‍👧‍👦"; // 1 grapheme, 25 bytes
const codes = (text: string) => checkText("bluesky", text).problems.map((p) => p.code);

describe("R1: Bluesky 3,000-byte limit", () => {
  it("the test strings are what the review says: 1 grapheme / 12 bytes and 1 grapheme / 25 bytes", () => {
    expect(countGraphemes(CONJUNCT)).toBe(1);
    expect(utf8ByteLength(CONJUNCT)).toBe(12);
    expect(countGraphemes(FAMILY)).toBe(1);
    expect(utf8ByteLength(FAMILY)).toBe(25);
  });

  it("300 Devanagari conjuncts = 300 graphemes but 3,600 bytes: REFUSED, with a message that names the bytes", () => {
    const text = CONJUNCT.repeat(300);
    const r = checkText("bluesky", text);
    expect(r.used).toBe(300); // the grapheme count alone would have said OK
    expect(r.ok).toBe(false);
    expect(codes(text)).toEqual(["too_long_bytes"]);
    expect(r.problems[0].severity).toBe("error");
    expect(r.problems[0].message).toContain("3,000 bytes");
    expect(r.problems[0].message).toContain("3,600");
    expect(byteCount(text)).toBe(3600);
  });

  it("150 ZWJ family emoji = 150 graphemes but 3,750 bytes: REFUSED", () => {
    const text = FAMILY.repeat(150);
    const r = checkText("bluesky", text);
    expect(r.used).toBe(150);
    expect(r.ok).toBe(false);
    expect(codes(text)).toEqual(["too_long_bytes"]);
  });

  it("the live counter shows the byte problem too (level 'blocked': inside the grapheme limit, refused anyway)", () => {
    const s = counterState("bluesky", CONJUNCT.repeat(300));
    expect(s).toMatchObject({ level: "blocked", ok: false, label: "300 / 300" });
    expect(s.problems[0].code).toBe("too_long_bytes");
  });

  it("the edge: 2,999 and 3,000 bytes pass, 3,001 is refused", () => {
    // 249 conjuncts = 2,988 bytes; each 'क' = 3 bytes; each 'a' = 1 byte. Always <= 300 graphemes.
    const base = CONJUNCT.repeat(249) + "कक"; // 2,994
    const at = (bytes: number) => base + "a".repeat(bytes - 2994);
    for (const [bytes, ok] of [[2999, true], [3000, true], [3001, false]] as const) {
      const text = at(bytes);
      expect(utf8ByteLength(text), `${bytes}`).toBe(bytes);
      expect(countGraphemes(text)).toBeLessThanOrEqual(300);
      expect(checkText("bluesky", text).ok, `${bytes}`).toBe(ok);
    }
    expect(BYTE_LIMIT).toBe(3000);
  });

  it("over 300 graphemes AND over 3,000 bytes: both reasons are listed", () => {
    expect(codes(CONJUNCT.repeat(301))).toEqual(["too_long", "too_long_bytes"]);
  });

  it("ordinary Latin text of 300 characters is 300 bytes and passes; ordinary Hindi near the limit passes", () => {
    expect(checkText("bluesky", "a".repeat(300)).ok).toBe(true);
    const hindi = "नमस्ते दुनिया, यह एक सामान्य हिंदी वाक्य है।".repeat(6); // a real sentence, repeated
    expect(countGraphemes(hindi)).toBeLessThanOrEqual(300);
    expect(checkText("bluesky", hindi).ok).toBe(true);
  });

  it("the byte limit is Bluesky's only: the other platforms do not get a bytes error", () => {
    for (const id of PLATFORM_IDS.filter((p) => p !== "bluesky")) {
      expect(codes(CONJUNCT.repeat(10)).includes("too_long_bytes")).toBe(false);
      expect(checkText(id, "hello").problems.map((p) => p.code)).not.toContain("too_long_bytes");
    }
  });
});

describe("R2: the counter counts prepareText(body), the same string the publish path sends", () => {
  it("300 graphemes + a trailing newline counts as 300 and is OK; 301 'a' is not", () => {
    const body = "a".repeat(300) + "\n";
    expect(countText("bluesky", body)).toBe(300);
    expect(checkText("bluesky", body).ok).toBe(true);
    expect(checkText("bluesky", "a".repeat(301)).ok).toBe(false);
  });

  it("every spelling of 'trailing whitespace' counts like the trimmed text, on every platform", () => {
    for (const id of PLATFORM_IDS) {
      for (const tail of ["\n", "\n\n", "\r\n", " ", "\t\n ", "\u00a0"]) {
        expect(countText(id, "hello" + tail), `${id} ${JSON.stringify(tail)}`).toBe(countText(id, "hello"));
      }
    }
  });

  it("prepareText is idempotent (checking an already prepared text changes nothing)", () => {
    const raw = "  line one\r\nline two\r\n\r\n";
    expect(prepareText(prepareText(raw))).toBe(prepareText(raw));
    expect(prepareText(raw)).toBe("line one\nline two");
  });
});
