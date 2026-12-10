import { afterEach, describe, expect, it, vi } from "vitest";
import { PLATFORM_RULES } from "./index";
import { PLATFORM_IDS, type PlatformId } from "./common";
import { canThread, diffText, fit, overLength, pack, splitThread, tidy, workWeight, FIT_MAX_CHARS, FIT_MAX_WORK, THREAD_MAX_PARTS, type FitSuggestion, type ThreadSplit, type Unit } from "./fit";
import { byteCount } from "./bluesky";

// M4 S5b: "Suggest a fit" and the thread splitter, as plain functions (m4-design.md section 9, row S5b). No browser, no database.
// Every case below was written to fail for one specific wrong behaviour; the mutations that were tried are listed in s124-report.md.

const words = (s: string) => s.split(/\s+/).filter(Boolean);
const count = (p: PlatformId, s: string) => PLATFORM_RULES[p].count(s);
const limit = (p: PlatformId) => PLATFORM_RULES[p].limit;
const lengthErrors = (p: PlatformId, s: string) => PLATFORM_RULES[p].check(s).problems.filter((x) => x.code === "too_long" || x.code === "too_long_bytes");
const thread = (text: string, p: PlatformId): ThreadSplit => {
  const r = splitThread(text, p);
  if (r.kind !== "thread") throw new Error(`expected a thread, got ${JSON.stringify(r)}`);
  return r;
};
const suggestion = (text: string, p: PlatformId): FitSuggestion => {
  const r = fit(text, p);
  if (r.kind !== "suggestion") throw new Error(`expected a suggestion, got ${JSON.stringify(r)}`);
  return r;
};
const stripNumber = (part: string) => part.replace(/ \d+\/\d+$/, "");

/** The invariants EVERY thread must keep, for any text: they are what "never cut, never lost, every part within the limit" means. */
function expectGoodThread(base: string, p: PlatformId, t: ThreadSplit) {
  const n = t.parts.length;
  expect(n).toBeGreaterThan(1);
  t.parts.forEach((part, i) => {
    expect(part.text.endsWith(` ${i + 1}/${n}`), `part ${i + 1} is numbered ${i + 1}/${n}`).toBe(true);
    expect(lengthErrors(p, part.text), `part ${i + 1} within the limit WITH its number`).toEqual([]);
    expect(count(p, part.text)).toBe(part.used);
    expect(part.used).toBeLessThanOrEqual(limit(p));
    expect(stripNumber(part.text)).toBe(part.body);
  });
  // nothing lost, nothing added, nothing changed, nothing cut: the words of the parts are the words of the text, in order
  expect(words(t.parts.map((x) => x.body).join(" "))).toEqual(words(base));
}

// ---- a seeded set of texts (so the property checks are the same on every run) ------------------------------------------------------
const POOL = [
  "Shipped the composer today.",
  "See https://spectravo.dev/docs/v1.2/intro.html. It is short.",
  "We use e.g. The rules, not AI, for the fit.",
  "Follow @daksh.dev and #buildinpublic for more.",
  "Version v1.2 is out, v1.3 next week.",
  "👨‍👩‍👧‍👦 shipped it! Really.",
  "Dr. Smith said it works, and so it does.",
  "Is it done? Almost. Is it good? Yes!",
  "Visit spectravo.dev or www.example.com/a.b/c for details.",
  "Line one\nLine two\nLine three.",
];
function seeded(seed: number): string {
  let x = seed * 2654435761 + 12345;
  const next = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
  const n = 8 + Math.floor(next() * 40);
  return Array.from({ length: n }, () => POOL[Math.floor(next() * POOL.length)]).join(next() > 0.5 ? " " : "\n");
}

afterEach(() => vi.restoreAllMocks());

describe("same input = same output (no clock, no random, no network)", () => {
  const long = "A fairly long sentence about shipping the composer today. ".repeat(12) + "See https://spectravo.dev/x";
  it("fit and splitThread give identical answers when asked again, on every platform", () => {
    for (const p of PLATFORM_IDS) {
      expect(JSON.stringify(fit(long, p))).toBe(JSON.stringify(fit(long, p)));
      if (canThread(p)) expect(JSON.stringify(splitThread(long, p))).toBe(JSON.stringify(splitThread(long, p)));
    }
  });
  it("they never read the clock or a random number, and never call the network", () => {
    const boom = () => {
      throw new Error("not allowed in the rules");
    };
    vi.spyOn(Math, "random").mockImplementation(boom);
    vi.spyOn(Date, "now").mockImplementation(boom);
    vi.stubGlobal("fetch", boom);
    for (const p of PLATFORM_IDS) {
      expect(() => fit(long, p)).not.toThrow();
      if (canThread(p)) expect(() => splitThread(long, p)).not.toThrow();
    }
    vi.unstubAllGlobals();
  });
  it("sixty seeded texts: asking twice gives the same JSON", () => {
    for (let s = 1; s <= 60; s++) {
      const t = seeded(s);
      for (const p of ["x", "bluesky", "threads"] as const) {
        expect(JSON.stringify(fit(t, p))).toBe(JSON.stringify(fit(t, p)));
        expect(JSON.stringify(splitThread(t, p))).toBe(JSON.stringify(splitThread(t, p)));
      }
    }
  }, 60_000);
});

describe("tidy: line breaks only, words untouched (all platforms)", () => {
  it("CRLF -> LF, no spaces at the end of a line, never 2+ empty lines in a row, no empty start or end", () => {
    expect(tidy("  hello  \r\n\r\n\r\n\r\nworld   \r\n")).toBe("hello\n\nworld");
    expect(tidy("a\rb")).toBe("a\nb");
  });
  it("a text that only needs tidying gets a suggestion that changes spaces and nothing else, on each platform", () => {
    const base = "hello  \r\n\r\n\r\n\r\nworld   ";
    for (const p of PLATFORM_IDS) {
      const r = suggestion(base, p);
      expect(r.text).toBe("hello\n\nworld");
      expect(words(r.text)).toEqual(words(base));
      expect(r.kept).toBeNull(); // no sentence was dropped
      expect(r.changes).toEqual(["Tidies spaces and empty lines. Your words stay."]);
    }
  });
  it("CRLF and LF give the same suggestion text and the same thread parts", () => {
    const lf = "First line is here. " + "More words follow in this sentence. ".repeat(14) + "\nSecond line.";
    const crlf = lf.replace(/\n/g, "\r\n");
    for (const p of ["x", "bluesky"] as const) {
      expect(suggestion(crlf, p).text).toBe(suggestion(lf, p).text);
      expect(thread(crlf, p).parts.map((x) => x.text)).toEqual(thread(lf, p).parts.map((x) => x.text));
    }
  });
  it("text that already fits and is tidy: nothing to suggest, and it says so", () => {
    for (const p of PLATFORM_IDS) expect(fit("Short and tidy.", p)).toMatchObject({ kind: "nothing", reason: "fits" });
  });
  it("empty text and text past what the composer saves are not worked on", () => {
    expect(fit("  \n ", "x")).toMatchObject({ kind: "nothing", reason: "empty" });
    expect(fit("a".repeat(FIT_MAX_CHARS + 1), "x")).toMatchObject({ kind: "nothing", reason: "too_big" });
    expect(splitThread("a ".repeat(FIT_MAX_CHARS), "x")).toMatchObject({ kind: "cannot" });
  });
});

describe("Suggest a fit: shorten at sentence boundaries, never cut inside anything", () => {
  const sentence = "This is a sentence about shipping the composer today.";
  it("keeps whole sentences from the start while they fit, and says which go (X: 280)", () => {
    const base = Array.from({ length: 10 }, () => sentence).join(" ");
    const r = suggestion(base, "x");
    expect(r.fits).toBe(true);
    expect(r.used).toBeLessThanOrEqual(280);
    expect(r.kept).toBe(5);
    expect(r.total).toBe(10);
    expect(r.text).toBe(Array.from({ length: 5 }, () => sentence).join(" "));
    expect(r.changes.join(" ")).toMatch(/Keeps 5 sentences and drops 5 sentences/);
  });
  it("LinkedIn and Threads get the same treatment (they used to be 'over by N, no rewrite')", () => {
    const base = Array.from({ length: 70 }, () => sentence).join(" "); // 3,709 chars: over LinkedIn 3,000
    const r = suggestion(base, "linkedin");
    expect(r.fits).toBe(true);
    expect(r.used).toBeLessThanOrEqual(3000);
    expect(r.text.endsWith("today.")).toBe(true);
    const t = suggestion(base.slice(0, 700), "threads"); // over 500
    expect(t.used).toBeLessThanOrEqual(500);
  });
  it("the diff is exact: 'same' + 'removed' is the text as it was, 'same' + 'added' is the suggestion", () => {
    const base = Array.from({ length: 10 }, () => sentence).join(" ");
    const r = suggestion(base, "x");
    expect(r.diff.filter((d) => d.kind !== "added").map((d) => d.text).join("")).toBe(base);
    expect(r.diff.filter((d) => d.kind !== "removed").map((d) => d.text).join("")).toBe(r.text);
    expect(r.diff.some((d) => d.kind === "removed")).toBe(true);
    expect(r.diff[0].kind).toBe("same");
  });
  it("'e.g.' does not end a sentence: the cut never falls right after it", () => {
    const first = "Word ".repeat(52).trim() + "."; // 264 characters
    const base = `${first} Use e.g. The rules for all of us. Then more words follow after that, and more.`;
    const r = suggestion(base, "x");
    expect(r.text).toBe(first);
    expect(r.text.endsWith("e.g.")).toBe(false);
  });
  it("'v1.2' and a link's dots are not sentence ends (no part starts with '2' or cuts a link)", () => {
    const base = ("Released v1.2 today with docs at https://spectravo.dev/docs/v1.2/intro.html and it works. ").repeat(6);
    const t = thread(base, "x");
    expectGoodThread(base, "x", t);
    for (const part of t.parts) {
      expect(part.body.startsWith("2")).toBe(false);
      expect(part.body.startsWith("html")).toBe(false);
      for (const w of words(part.body)) if (w.includes("spectravo")) expect(w).toMatch(/^https:\/\/spectravo\.dev\/docs\/v1\.2\/intro\.html$/);
    }
  });
  it("a link is never cut: every link in the text appears whole in the suggestion or is dropped with its whole sentence", () => {
    for (let s = 1; s <= 60; s++) {
      const base = seeded(s);
      for (const p of ["x", "bluesky", "threads"] as const) {
        const r = fit(base, p);
        if (r.kind !== "suggestion") continue;
        const baseTokens = new Set(words(base));
        for (const w of words(r.text)) {
          // every word in the suggestion is a whole word of the text (Threads: an extra #tag may have lost its #)
          expect(baseTokens.has(w) || baseTokens.has(`#${w}`), `${p} seed ${s}: "${w}"`).toBe(true);
        }
        expect(lengthErrors(p, r.text)).toEqual([]);
      }
    }
  }, 60_000);
  it("the sentence with the link at the END is kept when it still fits (the link is usually the point); the dropped ones are the middle", () => {
    const body = Array.from({ length: 10 }, () => sentence).join(" ");
    const r = suggestion(`${body} Read more at https://spectravo.dev/x`, "x");
    expect(r.text.endsWith("Read more at https://spectravo.dev/x")).toBe(true);
    expect(r.used).toBeLessThanOrEqual(280);
    expect(r.text.startsWith(sentence)).toBe(true);
  });
  it("#tags and @names stay whole (never a '#' or '@' left alone, never half a name)", () => {
    const filler = "Plain words in a sentence that goes on for a while. ".repeat(4);
    const base = `${filler}Thanks @daksh.dev for #buildinpublic week. ${filler}Bye @someone_else and #goodbye now.`;
    const r = suggestion(base, "x");
    expect(r.text).toContain("@daksh.dev");
    for (const m of r.text.matchAll(/[@#]\S*/g)) expect(["@daksh.dev", "#buildinpublic", "@someone_else", "#goodbye"]).toContain(m[0].replace(/[.,]$/, ""));
    // and in a thread, every part holds whole names and tags only
    const t = thread(base + " " + base, "x");
    for (const part of t.parts) for (const m of part.body.matchAll(/[@#]\S*/g)) expect(["@daksh.dev", "#buildinpublic", "@someone_else", "#goodbye"]).toContain(m[0].replace(/[.,]$/, ""));
  });
  it("when even the first sentence does not fit, there is NO suggestion and it says so plainly (never cuts inside the sentence)", () => {
    const one = "word ".repeat(70).trim() + "."; // 350 characters: over X by 70
    const r = fit(one + " And a second sentence.", "x");
    expect(r.kind).toBe("cannot");
    if (r.kind === "cannot") {
      expect(r.over).toBe(70);
      expect(r.reason).toMatch(/first sentence alone is 70 characters over the X limit/);
      expect(r.reason).toMatch(/never does that/);
    }
  });
  it("Threads: more than one topic tag -> the extra tags lose the '#', the words stay; other platforms are not changed", () => {
    const base = "Hi #one and #two and #Three and #one again. It is fine.";
    const r = suggestion(base, "threads");
    expect(r.text).toBe("Hi #one and two and Three and #one again. It is fine.");
    expect(words(r.text).map((w) => w.replace("#", ""))).toEqual(words(base).map((w) => w.replace("#", "")));
    expect(fit(base, "x")).toMatchObject({ kind: "nothing" });
    expect(fit(base, "bluesky")).toMatchObject({ kind: "nothing" });
    expect(fit(base, "linkedin")).toMatchObject({ kind: "nothing" });
  });
  it("never changes the other platforms: fit has no way to: it takes ONE text and ONE platform and returns text (checked: pure, same text for each platform when it fits)", () => {
    const text = "Short and tidy.";
    const results = PLATFORM_IDS.map((p) => fit(text, p));
    for (const r of results) expect(r.kind).toBe("nothing");
  });
  it("a text far over the limit on every platform: every suggestion fits its own platform's rules", () => {
    const base = Array.from({ length: 200 }, (_, i) => `Sentence number ${i} says something about the build.`).join(" ");
    for (const p of PLATFORM_IDS) {
      const r = suggestion(base, p);
      expect(lengthErrors(p, r.text), p).toEqual([]);
      expect(r.fits).toBe(true);
    }
  });
});

describe("diffText", () => {
  it("is exact for 200 seeded pairs, and the same twice", () => {
    for (let s = 1; s <= 100; s++) {
      const a = seeded(s);
      const b = seeded(s + 1000).slice(0, 300 + (s % 200));
      const d = diffText(a, b);
      expect(d.filter((x) => x.kind !== "added").map((x) => x.text).join("")).toBe(a);
      expect(d.filter((x) => x.kind !== "removed").map((x) => x.text).join("")).toBe(b);
      expect(JSON.stringify(diffText(a, b))).toBe(JSON.stringify(d));
    }
  });
  it("equal text is one 'same' piece; empty is nothing; a huge difference falls back to removed + added", () => {
    expect(diffText("a b", "a b")).toEqual([{ kind: "same", text: "a b" }]);
    expect(diffText("", "")).toEqual([]);
    const a = Array.from({ length: 2000 }, (_, i) => `a${i}`).join(" ");
    const b = Array.from({ length: 2000 }, (_, i) => `b${i}`).join(" ");
    expect(diffText(a, b).map((x) => x.kind)).toEqual(["removed", "added"]);
  });
});

describe("thread splitter: numbered parts, every one within the limit, whole sentences", () => {
  const sentence = "This is a sentence about shipping the composer today.";
  it("X: 10 sentences -> '1/2', '2/2'; each part is whole sentences and fits WITH its number", () => {
    const base = Array.from({ length: 10 }, () => sentence).join(" ");
    const t = thread(base, "x");
    expectGoodThread(base, "x", t);
    expect(t.parts).toHaveLength(2);
    expect(t.parts[0].text.endsWith(" 1/2")).toBe(true);
    expect(t.parts.every((p) => !p.midSentence)).toBe(true);
    expect(t.longSentences).toBe(0);
    for (const p of t.parts) expect(p.body.endsWith("today.")).toBe(true);
    expect(t.notes[0]).toMatch(/2 parts, each within the X limit of 280 including its number/);
  });
  it("not needed when it fits one post; no threads on LinkedIn; a thread needs a platform that has threads", () => {
    expect(splitThread("short", "x")).toMatchObject({ kind: "not_needed" });
    expect(splitThread("x".repeat(500), "linkedin")).toMatchObject({ kind: "cannot", reason: "LinkedIn has no threads." });
    expect(canThread("x") && canThread("bluesky") && canThread("threads")).toBe(true);
    expect(canThread("linkedin")).toBe(false);
  });
  it("ONE sentence of 400 characters: split between words, flagged, every part within the limit, no word cut", () => {
    const base = Array.from({ length: 80 }, (_, i) => `word${i % 10}`).join(" ") + "."; // about 480 characters, one sentence
    expect(base.length).toBeGreaterThan(400);
    const t = thread(base, "bluesky");
    expectGoodThread(base, "bluesky", t);
    expect(t.longSentences).toBe(1);
    expect(t.parts.every((p) => p.midSentence)).toBe(true);
    expect(t.notes.join(" ")).toMatch(/1 sentence is longer than a whole post on its own, so it is cut between words/);
    for (const p of t.parts) for (const w of words(p.body)) expect(w).toMatch(/^word\d\.?$/);
  });
  it("CJK without spaces: split, never inside a character, parts within X's weight of 2 per character, nothing lost", () => {
    const base = "这是一个很长的句子没有空格".repeat(40);
    const t = thread(base, "x");
    for (const [i, p] of t.parts.entries()) expect(lengthErrors("x", p.text), `part ${i + 1}`).toEqual([]);
    expect(t.parts.map((p) => p.body).join("")).toBe(base);
    for (const p of t.parts) expect(p.used).toBeLessThanOrEqual(280);
    expect(t.longSentences).toBe(1);
  });
  it("CJK with sentence marks splits at the marks", () => {
    const base = "这是第一句话。".repeat(30);
    const t = thread(base, "x");
    expect(t.parts.every((p) => !p.midSentence)).toBe(true);
    for (const p of t.parts) expect(p.body.endsWith("。")).toBe(true);
  });
  it("ZWJ family emoji: a part never holds half an emoji (X counts each as 2; Bluesky as 1)", () => {
    const fam = "👨‍👩‍👧‍👦";
    const base = fam.repeat(200);
    const t = thread(base, "x");
    expect(t.parts.length).toBeGreaterThan(1);
    for (const p of t.parts) {
      expect(p.body).toBe(fam.repeat(p.body.length / fam.length));
      expect(p.used).toBeLessThanOrEqual(280);
    }
    expect(t.parts.map((p) => p.body).join("")).toBe(base);
    // Bluesky counts 200 characters (fits 300) but 200 x 25 = 5,000 bytes (over its 3,000-byte limit): that is a thread too, and the parts respect the bytes
    const b = thread(base, "bluesky");
    for (const p of b.parts) expect(lengthErrors("bluesky", p.text)).toEqual([]);
  });
  it("a single link longer than a whole post (Bluesky counts every character) is 'can't split', said plainly; the same link is fine on X (a link counts 23)", () => {
    const url = "https://example.com/" + "a".repeat(400);
    const base = `See ${url} for details. ${"More words here. ".repeat(10)}`;
    const r = splitThread(base, "bluesky");
    expect(r.kind).toBe("cannot");
    if (r.kind === "cannot") expect(r.reason).toMatch(/A single link in this text is longer than a whole Bluesky post \(300\), and Spectravo will not cut inside it/);
    expect(splitThread(base, "x").kind).toBe("not_needed");
  });
  it("a 400-character word with no spaces (not a link) is 'can't split' too", () => {
    const r = splitThread("hello " + "a".repeat(400) + " bye", "bluesky");
    expect(r).toMatchObject({ kind: "cannot" });
    if (r.kind === "cannot") expect(r.reason).toMatch(/A single word/);
  });
  it("numbers grow: 12 parts are '1/12' ... '12/12', and the longer number still fits", () => {
    const base = Array.from({ length: 12 }, (_, i) => `Part ${i} of the long story is here: ${"a".repeat(120)}.`).join(" ");
    const t = thread(base, "x");
    expectGoodThread(base, "x", t);
    expect(t.parts.length).toBeGreaterThanOrEqual(10);
    expect(t.parts[t.parts.length - 1].text.endsWith(` ${t.parts.length}/${t.parts.length}`)).toBe(true);
  });
  it("too many parts is refused, not silently huge", () => {
    const r = splitThread(Array.from({ length: 400 }, () => "A sentence that is about forty characters ok.").join(" "), "x");
    expect(THREAD_MAX_PARTS).toBe(50);
    expect(r).toMatchObject({ kind: "cannot" });
  });
  it("Threads (the platform) counts emoji as bytes: parts are checked with its own count", () => {
    const base = Array.from({ length: 30 }, () => "Shipped 🚀 and 🎉 today with friends.").join(" ");
    const t = thread(base, "threads");
    expectGoodThread(base, "threads", t);
    for (const p of t.parts) expect(p.used).toBeLessThanOrEqual(500);
  });
  it("a URL is never cut, on any of 80 seeded texts and 3 thread platforms; every part is within the limit; every word is whole", () => {
    let threads = 0;
    for (let s = 1; s <= 80; s++) {
      const base = seeded(s);
      for (const p of ["x", "bluesky", "threads"] as const) {
        const r = splitThread(base, p);
        if (r.kind !== "thread") continue;
        threads++;
        expectGoodThread(base, p, r);
        const baseWords = new Set(words(base));
        for (const part of r.parts) for (const w of words(part.body)) expect(baseWords.has(w), `${p} seed ${s}: "${w}"`).toBe(true);
      }
    }
    expect(threads).toBeGreaterThan(60); // the loop really exercised threads
  }, 60_000);
  it("20,000 characters of dotted text is split in well under a second (no quadratic blow-up)", () => {
    const base = "Release notes: see https://spectravo.dev/a.b/c.d now. ".repeat(370);
    const t0 = performance.now();
    const r = splitThread(base.slice(0, 19_000), "x");
    fit(base.slice(0, 19_000), "x");
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(["thread", "cannot"]).toContain(r.kind);
  });
});

describe("what this file is allowed to be", () => {
  it("every platform has a limit the suggestions are measured against (the rules folder is the one counter)", () => {
    for (const p of PLATFORM_IDS) expect(limit(p)).toBeGreaterThan(0);
  });
});

// ---- S-128 F2: never cut inside what a person reads as ONE word --------------------------------------------------------------------
// A "word" is what sits between two spaces. The thread splitter used to cut a long sentence at the Unicode word rules, which break at @ - $ \ +.
const WHOLE_TOKENS = [
  "daksh.sawhney@example.com", // an email address
  "first.last+tag@mail.example.co.uk",
  "state-of-the-art",
  "well-known-long-hyphenated-word",
  "$1,000.00",
  "€2.500,50",
  "50%",
  "C:\\Users\\daksh\\notes.txt", // a path
  "/home/daksh/projects/spectravo/README.md",
  "a+b=c",
  "3.14159",
  "10:30",
  "v1.2.3",
  "U.S.A.",
  "don't",
  "spectravo.dev/docs",
  "@daksh_dev",
  "@a.b-c",
  "#buildinpublic",
  "#100DaysOfCode",
  "https://github.com/spectravo/spectravo/blob/main/docs/m4-composer-notes.md",
];
describe("thread splitter: never cuts inside an email, a hyphenated word, an amount, a path (S-128 F2)", () => {
  const head = (off: number) => "word ".repeat(Math.ceil(off / 5)).slice(0, off);
  // ONE long sentence with no full stop, so the splitter has to cut between words
  const text = (tok: string, off: number) => `${head(off)}${tok} ${"more ".repeat(70)}`.trim();
  const range: Record<string, [number, number]> = { x: [240, 280], bluesky: [250, 300], threads: [440, 500] };
  it.each(WHOLE_TOKENS)("%s is whole in one part, wherever the cut falls (offsets around each platform's limit)", (tok) => {
    for (const p of ["x", "bluesky", "threads"] as const) {
      const [lo, hi] = range[p];
      for (let off = lo; off <= hi; off += 2) {
        const r = splitThread(text(tok, off), p);
        if (r.kind !== "thread") continue;
        expect(
          r.parts.some((x) => x.body.includes(tok)),
          `${p}: "${tok}" at offset ${off} was cut: ${JSON.stringify(r.parts.map((x) => x.body.slice(-24) + " | " + x.body.slice(0, 24)))}`,
        ).toBe(true);
      }
    }
  }, 60_000);
  it("the Skeptic's probe: no part ends or starts inside the email address at any offset 250-285, X and Bluesky", () => {
    for (const p of ["x", "bluesky"] as const) {
      for (let off = 250; off <= 285; off++) {
        const r = splitThread(`${"word ".repeat(Math.ceil(off / 5)).slice(0, off)}mail daksh.sawhney@example.com about it ${"more ".repeat(60)}`, p);
        if (r.kind !== "thread") continue;
        for (const part of r.parts) {
          expect(part.body.endsWith("@"), `${p} ${off}`).toBe(false);
          expect(part.body.startsWith("example.com"), `${p} ${off}`).toBe(false);
        }
      }
    }
  });
  it("ONE word longer than a whole post (a long run of Japanese, no spaces) is the only thing that is cut, marked as cut inside a long sentence, and nothing is lost", () => {
    const jp = "日本語のテキストを書いています、".repeat(40); // 640 characters, no spaces, no full stop (a full stop would end a sentence)
    const r = thread(jp, "bluesky");
    expect(r.parts.length).toBeGreaterThan(2);
    expect(r.parts.every((x) => x.midSentence)).toBe(true);
    expect(r.parts.map((x) => x.body).join("")).toBe(jp);
    for (const part of r.parts) expect(lengthErrors("bluesky", part.text)).toEqual([]);
  });
  it("a Latin word longer than a post is not cut: it is 'can't split' (cutting it would be cutting inside a word)", () => {
    const r = splitThread(`Intro sentence here. ${"a".repeat(400)} and the rest.`, "bluesky");
    expect(r).toMatchObject({ kind: "cannot" });
    if (r.kind === "cannot") expect(r.reason).toMatch(/single word in this text is longer than a whole Bluesky post/);
  });
  it("each kind of protected thing is found by its own rule (#tag, @name, email, link): none of them is ever cut at ANY offset of a Japanese run", () => {
    // Between spaces a tag is one word and is never cut. Inside a run with no spaces (Japanese), after a comma, the span rules are what holds it.
    const cjk = "日本語のテキスト".repeat(200);
    for (const tok of ["、#buildinpublic、", "、@daksh_dev、", "daksh@example.com", "、https://example.com/a/b、"]) {
      const whole = tok.replace(/、/g, "");
      let cut = 0;
      let tried = 0;
      for (let off = 100; off <= 296; off++) {
        const r = splitThread(cjk.slice(0, off) + tok + cjk.slice(off, off + 200), "bluesky");
        if (r.kind !== "thread") continue;
        tried++;
        if (!r.parts.some((x) => x.body.includes(whole))) cut++;
      }
      expect(tried).toBeGreaterThan(150);
      expect(cut, `${whole} was cut ${cut} times`).toBe(0);
    }
  }, 60_000);
});

describe("the greedy packer finds exactly what a one-unit-at-a-time packer finds (S-128 F7: it does it in a few checks per part)", () => {
  /** the original loop: add one unit at a time until the next does not fit */
  function naive(units: Unit[], fits: (s: string) => boolean) {
    const parts: { body: string; mid: boolean }[] = [];
    let cur = "";
    let mid = false;
    for (const u of units) {
      const cand = cur + u.text;
      if (cur === "" ? fits(u.text.trim()) : fits(cand.trim())) {
        cur = cand;
        mid = mid || u.mid;
        continue;
      }
      if (cur.trim()) parts.push({ body: cur.trim(), mid });
      cur = u.text.replace(/^\s+/, "");
      mid = u.mid;
      if (!fits(cur.trim())) return null;
    }
    if (cur.trim()) parts.push({ body: cur.trim(), mid });
    return parts;
  }
  const rnd = (seed: number) => {
    let x = seed * 2654435761 + 7;
    return () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
  };
  it("same parts, same flags, on 300 random unit lists and several limits (including a unit that cannot fit)", () => {
    const WORDS = ["a", "bb", "ccc", "dddd", "word", "longerword", "x".repeat(25), " ", "  ", "\n"];
    let mismatches = 0;
    let nulls = 0;
    for (let s = 1; s <= 300; s++) {
      const next = rnd(s);
      const n = 1 + Math.floor(next() * 120);
      const units: Unit[] = Array.from({ length: n }, () => ({ text: WORDS[Math.floor(next() * WORDS.length)] + (next() > 0.6 ? " " : ""), mid: next() > 0.8 }));
      for (const max of [10, 24, 60, 140]) {
        const fits = (t: string) => t.length <= max;
        const a = pack(units, fits);
        const b = naive(units, fits);
        if (b === null) nulls++;
        if (JSON.stringify(a) !== JSON.stringify(b)) mismatches++;
      }
    }
    expect(mismatches).toBe(0);
    expect(nulls).toBeGreaterThan(10); // the "does not fit at all" branch was really exercised
  });
  it("makes few length checks: a 3,000-unit list at a limit of 300 characters is packed in well under 3,000 checks (it was one per unit)", () => {
    const units: Unit[] = Array.from({ length: 3000 }, (_, i) => ({ text: i % 2 ? " " : "word", mid: false }));
    let checks = 0;
    const parts = pack(units, (t) => (checks++, t.length <= 300));
    expect(parts!.length).toBeGreaterThan(10);
    expect(checks).toBeLessThan(parts!.length * 40);
    expect(checks).toBeLessThan(1500);
  });
});

// ---- S-128 F6: Bluesky's byte limit gets the right words and the thread button ---------------------------------------------------------
describe("Bluesky's 3,000-byte limit (S-128 F6)", () => {
  const FAMILY = "👨‍👩‍👧‍👦"; // 1 character (grapheme), 25 bytes
  const text = FAMILY.repeat(150) + ". Second sentence.";
  it("the counter says it fits (168 of 300) but it is over the byte limit by 768 bytes: overLength says both", () => {
    expect(count("bluesky", text)).toBe(168);
    expect(overLength("bluesky", text)).toEqual({ chars: 0, bytes: 768 });
    expect(overLength("bluesky", "short")).toEqual({ chars: 0, bytes: 0 });
    expect(overLength("x", text).bytes).toBe(0); // only Bluesky has a byte limit
  });
  it("'Suggest a fit' says N bytes over, not '0 characters'", () => {
    const r = fit(text, "bluesky");
    expect(r.kind).toBe("cannot");
    if (r.kind === "cannot") {
      expect(r.over).toBe(0);
      expect(r.overBytes).toBe(751); // the first sentence alone: 150 families (3,750 bytes) + the full stop = 3,751
      expect(r.reason).toContain("bytes over the Bluesky limit");
      expect(r.reason).not.toContain("0 characters");
    }
  });
  it("a text over BOTH limits names both", () => {
    const both = FAMILY.repeat(130) + "x".repeat(200) + ".";
    const r = fit(both, "bluesky");
    expect(r.kind === "cannot" && r.reason).toMatch(/\d+ characters and [\d,]+ bytes over the Bluesky limit/);
  });
  it("the thread splitter splits it, and every part is within BOTH limits", () => {
    const t = thread(text, "bluesky");
    expect(t.parts.length).toBe(2);
    for (const part of t.parts) {
      expect(lengthErrors("bluesky", part.text)).toEqual([]);
      expect(byteCount(part.text)).toBeLessThanOrEqual(3000);
    }
  });
});

// ---- S-128 F7: the work one request may cost is bounded -------------------------------------------------------------------------------
describe("bounded work (S-128 F7)", () => {
  const ADVERSARIAL = "a.".repeat(10_000); // the Skeptic's input: 20,000 characters, one unbroken run of dotted labels
  it("workWeight is length x dots per unbroken run: a normal text is tiny, the adversarial text is far over the limit", () => {
    expect(workWeight("")).toBe(0);
    expect(workWeight("no dots here at all")).toBe(0);
    expect(workWeight("a.b c.d.e")).toBe(3 * 1 + 5 * 2);
    expect(workWeight("Release notes: see https://spectravo.dev/a.b/c.d now. ".repeat(370))).toBeLessThan(FIT_MAX_WORK / 20);
    expect(workWeight(ADVERSARIAL)).toBe(20_000 * 10_000);
    expect(workWeight("a.".repeat(1000))).toBeLessThan(FIT_MAX_WORK); // a 2,000-character dotted run is still fine
  });
  it("the adversarial text is refused up front on every platform, in plain words, in milliseconds (it took 7.6 s of CPU)", () => {
    for (const p of PLATFORM_IDS) {
      const t0 = performance.now();
      const a = fit(ADVERSARIAL, p);
      const b = splitThread(ADVERSARIAL, p);
      expect(performance.now() - t0, `${p} fit + split`).toBeLessThan(750);
      expect(a).toMatchObject({ kind: "nothing", reason: "too_big" });
      expect(a.kind === "nothing" && a.message).toContain("very long stretch with no spaces and many dots");
      if (canThread(p)) expect(b).toMatchObject({ kind: "cannot" });
    }
  });
  it("a text that is more than 50 posts long is refused before it is split, on every thread platform", () => {
    const big = "A sentence that is about forty characters ok. ".repeat(420); // 19,320 characters
    for (const p of ["x", "bluesky", "threads"] as const) {
      const t0 = performance.now();
      const r = splitThread(big, p);
      expect(performance.now() - t0, p).toBeLessThan(2500);
      if (count(p, big) > limit(p) * THREAD_MAX_PARTS) expect(r).toMatchObject({ kind: "cannot", reason: expect.stringContaining("more than 50 parts") });
    }
    expect(count("bluesky", big)).toBeGreaterThan(300 * THREAD_MAX_PARTS);
  });
  it("the refusal comes after a handful of length checks, not thousands: counted, so no clock and no machine can change the answer (the 'more than 50 parts' early exit)", () => {
    const big = "A sentence that is about forty characters ok. ".repeat(420);
    for (const p of ["x", "bluesky"] as const) {
      // (Threads is not here: 19,320 characters is 39 posts of 500, which is a thread it should make)
      expect(count(p, big), `${p} must be over the ${THREAD_MAX_PARTS}-post bound for this test to mean anything`).toBeGreaterThan(limit(p) * THREAD_MAX_PARTS);
      const check = vi.spyOn(PLATFORM_RULES[p], "check");
      const cnt = vi.spyOn(PLATFORM_RULES[p], "count");
      const r = splitThread(big, p);
      const calls = check.mock.calls.length + cnt.mock.calls.length;
      check.mockRestore();
      cnt.mockRestore();
      expect(r, p).toMatchObject({ kind: "cannot", reason: expect.stringContaining("more than 50 parts") });
      expect(calls, `${p}: length checks made before refusing`).toBeLessThanOrEqual(6);
    }
  });
  it("the biggest ordinary texts still work: 20,000 characters of Japanese or of plain sentences split on Threads in well under 3 s", () => {
    const jp = "日本語のテキスト".repeat(2500);
    const plain = "word. ".repeat(3000);
    for (const base of [jp, plain]) {
      const t0 = performance.now();
      const r = splitThread(base, "threads");
      expect(performance.now() - t0).toBeLessThan(3000);
      expect(r.kind).toBe("thread");
    }
  }, 30_000);
  it("an email-less long run is not slow to scan for addresses (a regular expression made this 10 s)", () => {
    const t0 = performance.now();
    fit("日本語のテキスト".repeat(2500), "linkedin");
    splitThread("日本語のテキスト".repeat(2500), "bluesky");
    expect(performance.now() - t0).toBeLessThan(1500);
  });
});
