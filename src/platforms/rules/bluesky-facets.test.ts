import { describe, expect, it } from "vitest";
import {
  FACET_LINK, FACET_MAX_CHARS, FACET_MENTION, FACET_TAG, MAX_MENTION_LOOKUPS, buildFacets, byteOffsets, findSpans, mentionHandles, previewRanges, type Facet,
} from "./bluesky-facets";
import { facetProblem } from "@/test-support/fake-bluesky";

// M4 S4b: the pure part of Bluesky links, @mentions and #tags. A facet is a range of UTF-8 BYTES of the text. Every expectation here is checked in two
// independent ways: numbers worked out by hand (what the docs describe), and by cutting the real bytes with Node's Buffer (which shares no code with
// the module): the bytes between byteStart and byteEnd must be exactly the link / tag / mention as written in the post.

const cut = (text: string, f: Facet) => Buffer.from(text, "utf8").subarray(f.index.byteStart, f.index.byteEnd).toString("utf8");
const DIDS = new Map([["alice.bsky.social", "did:plc:alice0000000000000000000"], ["bob.example.com", "did:web:bob.example.com"]]);
const range = (text: string, dids = DIDS) => buildFacets(text, dids).map((f) => [f.index.byteStart, f.index.byteEnd, cut(text, f), f.features[0].$type.split("#")[1]] as const);

describe("golden vectors: the byte numbers are the ones worked out by hand", () => {
  it("plain ASCII: 'Go to ' is 6 bytes, the address is 19", () => {
    expect(range("Go to https://example.com now")).toEqual([[6, 25, "https://example.com", "link"]]);
  });
  it("after an emoji: the emoji is 2 string pieces but 4 bytes, so the link starts at byte 5, not 3", () => {
    expect(range("😀 https://a.co")).toEqual([[5, 17, "https://a.co", "link"]]);
  });
  it("after Chinese/Japanese text: 3 characters of 3 bytes, then a space: byte 10", () => {
    expect(range("日本語 https://a.co")).toEqual([[10, 22, "https://a.co", "link"]]);
  });
  it("after a ZWJ family emoji (7 pieces joined, 25 bytes, ONE character on screen): byte 26", () => {
    const fam = "👨‍👩‍👧‍👦";
    expect(Buffer.byteLength(fam)).toBe(25); // 4 emoji x 4 bytes + 3 joiners x 3 bytes
    expect(range(`${fam} https://a.co`)).toEqual([[26, 38, "https://a.co", "link"]]);
  });
  it("after an accented letter: é is 2 bytes", () => {
    expect(range("café https://a.co")).toEqual([[6, 18, "https://a.co", "link"]]);
  });
  it("a link inside parentheses: the ')' is not part of the link (and not of the range)", () => {
    expect(range("(see https://example.com/a)")).toEqual([[5, 26, "https://example.com/a", "link"]]);
    expect(range("(https://example.com)")).toEqual([[1, 20, "https://example.com", "link"]]);
    const f = buildFacets("(see https://example.com/a).", DIDS);
    expect((f[0].features[0] as { uri: string }).uri).toBe("https://example.com/a");
  });
  it("a link that really contains a balanced pair of parentheses keeps it (Wikipedia style)", () => {
    expect(range("wiki https://en.wikipedia.org/wiki/Foo_(bar) ok")).toEqual([[5, 44, "https://en.wikipedia.org/wiki/Foo_(bar)", "link"]]);
  });
  it("closing punctuation after a link is not part of it", () => {
    for (const end of [".", ",", "!", "?", ";", ":"]) expect(range(`go https://a.co/x${end}`), end).toEqual([[3, 17, "https://a.co/x", "link"]]);
  });
  it("a bare domain is a link to https://domain (the text is not changed)", () => {
    const f = buildFacets("try spectravo.dev today", DIDS);
    expect(f).toEqual([{ index: { byteStart: 4, byteEnd: 17 }, features: [{ $type: FACET_LINK, uri: "https://spectravo.dev" }] }]);
  });
  it("#tag: the range includes the #, the value does not", () => {
    const f = buildFacets("ship it #build", DIDS);
    expect(f).toEqual([{ index: { byteStart: 8, byteEnd: 14 }, features: [{ $type: FACET_TAG, tag: "build" }] }]);
  });
  it("a tag in Japanese after an emoji; the full-width ＃ also starts a tag (3 bytes)", () => {
    expect(range("🎉 #日本")).toEqual([[5, 12, "#日本", "tag"]]);
    expect(range("＃全角")).toEqual([[0, 9, "＃全角", "tag"]]);
  });
  it("a tag drops closing punctuation; a tag of only digits, only punctuation, or inside parentheses/words is not a tag", () => {
    expect(range("nice #wow!!")).toEqual([[5, 9, "#wow", "tag"]]);
    for (const t of ["#2024", "#1", "#!!", "(#no)", "a#b", "email#x", "#", "# space"]) expect(buildFacets(t, DIDS), t).toEqual([]);
    expect(range("#2024election")).toEqual([[0, 13, "#2024election", "tag"]]);
  });
  it("@mention with a known account: range includes the @, the value is the did; without a known account: plain text", () => {
    const f = buildFacets("hi @alice.bsky.social!", DIDS);
    expect(f).toEqual([{ index: { byteStart: 3, byteEnd: 21 }, features: [{ $type: FACET_MENTION, did: "did:plc:alice0000000000000000000" }] }]);
    expect(buildFacets("hi @nobody.example.com!", DIDS)).toEqual([]);
    expect(buildFacets("hi @alice.bsky.social!", new Map())).toEqual([]);
  });
  it("@mention after an emoji and in parentheses; a handle's final dot is not part of it", () => {
    expect(range("👋 (@bob.example.com).")).toEqual([[6, 22, "@bob.example.com", "mention"]]);
    expect(range("hey @bob.example.com.")).toEqual([[4, 20, "@bob.example.com", "mention"]]);
  });
  it("handles are matched without regard to capital letters", () => {
    expect(range("hi @Alice.Bsky.Social")).toEqual([[3, 21, "@Alice.Bsky.Social", "mention"]]);
  });
  it("all three in one post, in order, none overlapping; a post with none gets no facets", () => {
    const t = "🚀 launch #build with @alice.bsky.social at https://a.co/x (docs)";
    const r = range(t);
    expect(r.map((x) => x[3])).toEqual(["tag", "mention", "link"]);
    expect(r.map((x) => x[2])).toEqual(["#build", "@alice.bsky.social", "https://a.co/x"]);
    expect(buildFacets("just words, no links.", DIDS)).toEqual([]);
    expect(buildFacets("", DIDS)).toEqual([]);
  });
  it("a link with Chinese/Japanese in its address stays whole (a Wikipedia page in Japanese): the bytes go to the end of the address, not to the first non-ASCII letter", () => {
    const t = "読む https://ja.wikipedia.org/wiki/日本 まで";
    const f = buildFacets(t, DIDS);
    expect(f).toHaveLength(1);
    expect(cut(t, f[0])).toBe("https://ja.wikipedia.org/wiki/日本");
    expect((f[0].features[0] as { uri: string }).uri).toBe("https://ja.wikipedia.org/wiki/日本");
    expect(f[0].index.byteStart).toBe(7); // 読む = 6 bytes + a space
    expect(range("https://a.com/?q=日本")).toEqual([[0, 23, "https://a.com/?q=日本", "link"]]);
  });
  it("Chinese/Japanese closing punctuation, an emoji or a quote stuck to the end of a link is not part of it", () => {
    expect(range("詳しくは https://a.co/x。")).toEqual([[13, 27, "https://a.co/x", "link"]]);
    expect(range("go https://a.co/x🔥🔥")).toEqual([[3, 17, "https://a.co/x", "link"]]);
    expect(range("go https://a.co/x👨‍👩‍👧‍👦")).toEqual([[3, 17, "https://a.co/x", "link"]]);
    expect(range("“https://a.co/x”")).toEqual([[3, 17, "https://a.co/x", "link"]]);
    expect(range("[https://a.co/x]")).toEqual([[1, 15, "https://a.co/x", "link"]]);
    expect(range("a https://a.co/x?y=1&z=2#top!")).toEqual([[2, 28, "https://a.co/x?y=1&z=2#top", "link"]]);
  });
  it("a bare domain may have a hyphen and a path; one with no real ending (or glued to letters or an @) is not a link", () => {
    expect(range("my-site.dev/docs?x=1 ok")).toEqual([[0, 20, "my-site.dev/docs?x=1", "link"]]);
    for (const t of ["node.js is fine", "foo.rsनमस्ते", "see foo.rs@nobody.test", "v1.2.3", "a.b", "e.g. this", "1.5 times", "3.14.15"]) expect(buildFacets(t, DIDS), t).toEqual([]);
  });
  it("things that look like links but are not: an e-mail address, a version number, 'e.g.', other schemes", () => {
    for (const t of ["mail me at user@example.com", "version v1.2.3 is out", "use e.g. this", "javascript:alert(1)", "ftp://a.com/x", "file:///etc/passwd", "see data:text/html,hi"]) {
      expect(buildFacets(t, DIDS), t).toEqual([]);
    }
  });
  it("@word without a dot is not a handle (so not looked up); a number is not either", () => {
    expect(findSpans("hi @word and @2 and @a")).toEqual([]);
  });
});

describe("break it: what must never produce a facet, or never a wrong one", () => {
  it("a broken string (half an emoji) gets no facets at all: its bytes are not defined", () => {
    expect(buildFacets("hi \ud83d https://a.co", DIDS)).toEqual([]);
    expect(buildFacets("hi \ude00 https://a.co", DIDS)).toEqual([]);
    expect(buildFacets("hi 😀 https://a.co", DIDS)).toHaveLength(1); // a whole emoji is fine
  });
  it("a text longer than the 3,000-byte limit is not worked on (it cannot be posted anyway)", () => {
    expect(buildFacets("https://a.co " + "x".repeat(FACET_MAX_CHARS), DIDS)).toEqual([]);
    expect(buildFacets("https://a.co " + "x".repeat(FACET_MAX_CHARS - 13), DIDS)).toHaveLength(1);
  });
  it("a tag of 64 characters is allowed, 65 is not (lexicon limit); the limit counts what a person sees as a character", () => {
    expect(buildFacets(`#${"a".repeat(64)}`, DIDS)).toHaveLength(1);
    expect(buildFacets(`#${"a".repeat(65)}`, DIDS)).toEqual([]);
    expect(buildFacets(`#${"😀".repeat(64)}`, DIDS)).toHaveLength(1); // 64 emoji = 64 characters (256 bytes, 128 string pieces)
    expect(buildFacets(`#${"😀".repeat(65)}`, DIDS)).toEqual([]);
    expect(buildFacets("#👨‍👩‍👧‍👦", DIDS)).toEqual([]); // a ZWJ family inside a tag holds invisible joiners: left as plain text, like the official parser
  });
  it("a tag is also at most 640 UTF-8 BYTES (lexicon maxLength): 640 is allowed, 641 is not, even when it is far under 64 characters (S-131 F1)", () => {
    const conj = "क्षि"; // one character a person sees, 12 bytes
    const t640 = conj.repeat(53) + "😀"; // 53 x 12 + 4 = 640 bytes, 54 characters
    const t641 = conj.repeat(53) + "😀" + "a"; // 641 bytes, 55 characters
    expect(Buffer.byteLength(t640)).toBe(640);
    expect(Buffer.byteLength(t641)).toBe(641);
    const f640 = buildFacets(`Launch day! #${t640}`, DIDS);
    expect(f640).toHaveLength(1);
    expect(f640[0].features[0]).toEqual({ $type: FACET_TAG, tag: t640 });
    expect(buildFacets(`Launch day! #${t641}`, DIDS)).toEqual([]);
    // the Skeptic's own example: 54 conjuncts = 648 bytes, 54 characters
    expect(buildFacets(`Launch day! #${conj.repeat(54)}`, DIDS)).toEqual([]);
    expect(buildFacets(`ok #${conj.repeat(53)}`, DIDS)).toHaveLength(1); // 636 bytes
    // stacked marks: 12 characters, 672 bytes
    expect(buildFacets(`#h${"\u0335\u0321\u0322".repeat(110)}`, DIDS)).toEqual([]);
    // a long tag does not stop the other facets of the post
    expect(range(`#${t641} and https://a.co/x`)).toEqual([[Buffer.byteLength(`#${t641} and `), Buffer.byteLength(`#${t641} and https://a.co/x`), "https://a.co/x", "link"]]);
  });
  it("the fake's own check (the lexicon's 640 bytes and 64 characters) refuses what the app now never sends", () => {
    const rec = (tag: string) => {
      const text = `#${tag}`;
      return { text, facets: [{ index: { byteStart: 0, byteEnd: Buffer.byteLength(text) }, features: [{ $type: FACET_TAG, tag }] }] };
    };
    const conj = "क्षि";
    expect(facetProblem(rec(conj.repeat(53) + "😀"))).toBeNull(); // 640 bytes
    expect(facetProblem(rec(conj.repeat(53) + "😀a"))).toMatch(/640/);
    expect(facetProblem(rec("a".repeat(64)))).toBeNull();
    expect(facetProblem(rec("a".repeat(65)))).toMatch(/64/);
  });

  it("invisible joiners inside a tag: no tag (it would not match the tag it looks like)", () => {
    expect(buildFacets("#ta\u200Bg", DIDS)).toEqual([]);
    expect(buildFacets("#ta\u00ADg", DIDS)).toEqual([]);
  });
  it("only the first 8 different handles are ever looked up (each is a network call), however many are in the post", () => {
    const t = Array.from({ length: 12 }, (_, i) => `@user${i}.example.com`).join(" ") + " @user0.example.com";
    const h = mentionHandles(findSpans(t));
    expect(h).toHaveLength(MAX_MENTION_LOOKUPS);
    expect(new Set(h).size).toBe(MAX_MENTION_LOOKUPS);
    expect(h[0]).toBe("user0.example.com");
  });
  it("a link wins over a mention or tag that would overlap it; overlapping spans are never both kept", () => {
    const t = "see https://a.co/#frag and @a.example.com/x #t";
    const f = buildFacets(t, new Map([["a.example.com", "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa"]]));
    expect(facetProblem({ text: t, facets: f })).toBeNull();
    expect(cut(t, f[0])).toBe("https://a.co/#frag");
  });
  it("a mention that starts INSIDE an address ('(@name' after a slash) is not a second facet: the address stays whole", () => {
    const t = "go https://a.co/x(@bob.example.com/y now";
    const spans = findSpans(t);
    expect(spans.map((s) => [s.kind, t.slice(s.start, s.end)])).toEqual([["link", "https://a.co/x(@bob.example.com/y"]]);
    const f = buildFacets(t, new Map([["bob.example.com", "did:web:bob.example.com"]]));
    expect(f).toHaveLength(1);
    expect(cut(t, f[0])).toBe("https://a.co/x(@bob.example.com/y");
    expect(facetProblem({ text: t, facets: f })).toBeNull();
  });
  it("an address longer than 2,048 characters is not made clickable (Spectravo's own cap, so one post's record stays small); one just under is", () => {
    const ok = "https://a.co/" + "x".repeat(2000);
    const tooLong = "https://a.co/" + "x".repeat(2040);
    expect(findSpans(`see ${ok}`)).toHaveLength(1);
    expect(findSpans(`see ${tooLong}`)).toEqual([]);
  });
  it("adversarial text stays fast: 1,400 dotted pieces, a wall of hashes, a wall of at-signs", () => {
    for (const t of ["a.".repeat(1400), "#".repeat(2900), "@".repeat(2900), "(".repeat(2900), "#a ".repeat(900), "@a.b ".repeat(550), "https://".repeat(350), "x.y/".repeat(700)]) {
      const t0 = performance.now();
      const f = buildFacets(t, DIDS);
      expect(performance.now() - t0, t.slice(0, 12)).toBeLessThan(600);
      expect(facetProblem({ text: t, facets: f.length ? f : undefined }), t.slice(0, 12)).toBeNull();
    }
  });
  it("script-like text is data: a link to it is only ever the address, never markup", () => {
    const t = 'x <script>alert(1)</script> https://a.co/<b>"hi"';
    for (const f of buildFacets(t, DIDS)) {
      const ft = f.features[0] as { uri?: string };
      if (ft.uri) expect(() => new URL(ft.uri!)).not.toThrow();
    }
    expect(facetProblem({ text: t, facets: buildFacets(t, DIDS) })).toBeNull();
  });
  it("byteOffsets: both halves of an emoji point at the same byte; the end is the whole length", () => {
    const t = "a😀日b";
    const at = byteOffsets(t);
    expect(at).toEqual([0, 1, 1, 5, 8, 9]);
    expect(at[t.length]).toBe(Buffer.byteLength(t));
  });
});

// A small seeded random generator so the "fuzz" is the same on every machine.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
const PIECES = [
  "hello", "😀", "👨‍👩‍👧‍👦", "🇮🇳", "日本語", "漢字かな", "café", "नमस्ते", "क्षि", "\n", "  ", "(", ")", "[", "]", ".", ",", "!", "?", "—", "«", "»",
  "https://example.com/a", "http://a.co", "spectravo.dev", "https://en.wikipedia.org/wiki/A_(b)", "https://a.com/?q=日本", "www.example.org/path",
  "#build", "#日本語", "＃全角", "#2024", "#a_b", "@alice.bsky.social", "@bob.example.com", "@nobody.test", "@x", "user@example.com", "e.g.", "v1.2.3",
];
describe("fuzz: 3,000 random posts. Every facet cuts exactly the thing it names, on a character edge, in order, no overlaps", () => {
  it("holds for emoji, CJK, ZWJ, brackets and links glued to punctuation", () => {
    const r = rng(20261210);
    let withFacets = 0;
    for (let n = 0; n < 3000; n++) {
      const parts = Array.from({ length: 1 + Math.floor(r() * 14) }, () => PIECES[Math.floor(r() * PIECES.length)]);
      const text = parts.map((p, i) => (i === 0 ? "" : r() < 0.15 ? "" : r() < 0.5 ? " " : "\n") + p).join("").trim();
      const f = buildFacets(text, DIDS);
      expect(facetProblem({ text, facets: f.length ? f : undefined }), JSON.stringify(text)).toBeNull();
      if (f.length) withFacets++;
      for (const x of f) {
        const ft = x.features[0];
        const shown = cut(text, x);
        if (ft.$type === FACET_LINK) {
          expect(shown.replace(/^https?:\/\//i, ""), JSON.stringify(text)).toBe(ft.uri.replace(/^https?:\/\//i, ""));
          expect(/[\s]/.test(shown)).toBe(false);
        } else if (ft.$type === FACET_TAG) {
          expect(shown.slice(1), JSON.stringify(text)).toBe(ft.tag);
          expect(["#", "＃"]).toContain(shown[0]);
        } else {
          expect(shown.startsWith("@")).toBe(true);
          expect(DIDS.get(shown.slice(1).toLowerCase())).toBe(ft.did);
        }
      }
    }
    expect(withFacets).toBeGreaterThan(1500); // the generator really makes links, tags and mentions (not a vacuous pass)
  });
});

describe("previewRanges (not yet used by any screen): the link and tag spans of what is sent (not mentions, which depend on Bluesky knowing the account)", () => {
  it("previewRanges = the link and tag spans of the post as it is sent (positions in the text), in order", () => {
    const t = "  🚀 hi #build with @alice.bsky.social at https://a.co/x (docs)  \r\n";
    const prepared = t.replace(/\r\n/g, "\n").trim();
    const r = previewRanges(t);
    expect(r.map((x) => [x.kind, prepared.slice(x.start, x.end)])).toEqual([["tag", "#build"], ["link", "https://a.co/x"]]);
  });
  it("the same spans become the facets: same count and same pieces (so the preview never promises more than is sent, apart from unlooked mentions)", () => {
    const t = "(see https://a.co/x) and #日本 😀 spectravo.dev.";
    const spans = findSpans(t).filter((s) => s.kind !== "mention");
    const facets = buildFacets(t, new Map());
    expect(facets).toHaveLength(spans.length);
    expect(facets.map((f) => cut(t, f))).toEqual(spans.map((s) => t.slice(s.start, s.end)));
  });
});
