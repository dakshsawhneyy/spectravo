// Tool 2 (thread splitter): the app's splitter does the first cut, the person edits. These tests check the promises the page makes:
// no post over the limit (with its number), the posts join back to the original text, cuts fall at sentence ends, and nothing is cut inside a link,
// @name, #tag or emoji, whether the app made the cut or the person did.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PLATFORM_RULES, checkText, type PlatformId } from "@/platforms/rules";
import { tidy } from "@/platforms/rules/fit";
import inputs from "./fixtures/s030-inputs.json";
import {
  MAX_CARDS,
  THREAD_PLATFORMS,
  copyAllText,
  countCards,
  cutRefusal,
  initialThread,
  joinCards,
  numbering,
  postText,
  startThread,
  statusLine,
  threadReducer,
  threadSummary,
  type Card,
  type ThreadAction,
  type ThreadPlatform,
  type ThreadState,
} from "./thread";

// ---------- a seeded text generator (same texts on every machine) ----------
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const WORDS = ["write", "once", "then", "check", "how", "each", "platform", "cuts", "your", "text", "Caf\u00e9", "state-of-the-art", "$1,000.00", "scheduler", "queue", "retry", "open", "source", "voice"];
const EMOJI = ["\u{1F468}\u200D\u{1F469}\u200D\u{1F467}", "\u{1F1EE}\u{1F1F3}", "\u{1F44D}\u{1F3FD}", "1\uFE0F\u20E3", "\u2764\uFE0F", "\u{1F600}"];
const URLS = ["https://spectravo.com/blog/changelog/2026-12-05-first-release-notes?utm_source=thread&utm_medium=social", "https://github.com/spectravo/spectravo/tree/main/src/rules", "https://example.com/a", "http://example.org/path/to/some/page.html"];
const MENTIONS = ["@daksh", "@spectravo_app", "@some.one"];
const TAGS = ["#buildinpublic", "#opensource", "#Caf\u00e9"];
const CJK = ["\u65e5\u672c\u8a9e\u306e\u6295\u7a3f\u3082\u6570\u3048\u307e\u3059", "\u3053\u308c\u306f\u30c6\u30b9\u30c8\u3067\u3059"];

/** Sentences of 3-20 words; tokens (links, names, tags, emoji) are always followed by a space or the end, never by punctuation stuck to them. */
function makeText(rand: () => number, sentences: number, maxWords = 20): { text: string; sentences: string[] } {
  const pick = <T,>(a: readonly T[]) => a[Math.floor(rand() * a.length)];
  const out: string[] = [];
  const list: string[] = [];
  for (let s = 0; s < sentences; s++) {
    const n = 3 + Math.floor(rand() * (maxWords - 2));
    const ws: string[] = [];
    for (let i = 0; i < n; i++) {
      const r = rand();
      ws.push(r < 0.08 ? pick(URLS) : r < 0.14 ? pick(MENTIONS) : r < 0.2 ? pick(TAGS) : r < 0.27 ? pick(EMOJI) : r < 0.3 ? pick(CJK) : pick(WORDS));
    }
    ws[0] = pick(WORDS); // ICU only ends a sentence before a capital letter, so every sentence starts with a plain word
    const last = ws[ws.length - 1];
    const bare = /^(https?:|@|#)/.test(last) || EMOJI.includes(last) || CJK.includes(last);
    const text = ws.join(" ");
    const cap = text.charAt(0).toUpperCase() + text.slice(1);
    const sentence = bare ? `${cap} now.` : `${cap}${pick([".", ".", "!", "?"])}`;
    out.push(sentence);
    list.push(sentence);
    if (rand() < 0.12) out.push("\n\n");
    else out.push(" ");
  }
  return { text: out.join("").trim(), sentences: list };
}

// ---------- an independent idea of "must stay whole" (not the app's own finder) ----------
const TOKEN_RES: RegExp[] = [
  /https?:\/\/[^\s]+/gu,
  /(?<![\p{L}\p{N}_@])@[\p{L}\p{N}_][\p{L}\p{N}_.]*/gu,
  /(?<![\p{L}\p{N}_&])#[\p{L}\p{N}_]+/gu,
  /\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*|\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3/gu,
];
function tokenSpans(text: string): [number, number][] {
  const out: [number, number][] = [];
  for (const re of TOKEN_RES) for (const m of text.matchAll(re)) out.push([m.index!, m.index! + m[0].length]);
  return out;
}
/** [start, end) of each card's text inside the joined text */
function cardSpans(cards: Card[]): [number, number][] {
  let pos = 0;
  return cards.map((c) => {
    const s: [number, number] = [pos, pos + c.text.length];
    pos += c.text.length + (c.gap ?? "").length;
    return s;
  });
}

function limitOk(p: PlatformId, text: string): boolean {
  return !checkText(p, text).problems.some((x) => x.code === "too_long" || x.code === "too_long_bytes");
}

const thread = (source: string, platform: ThreadPlatform = "x") => {
  const r = startThread(source, platform);
  if (r.refused) throw new Error(`refused: ${r.refused}`);
  return r;
};

describe("the first split (the app's own splitter) keeps its promises, on 120 generated texts per platform", () => {
  for (const platform of THREAD_PLATFORMS) {
    it(`${platform}: every post fits WITH its number; the posts join back to the text; cuts are at sentence ends; no link, @name, #tag or emoji is cut`, { timeout: 120_000 }, () => {
      const rand = rng(platform === "x" ? 1 : 2);
      let multi = 0;
      let strict = 0;
      for (let k = 0; k < 120; k++) {
        const made = makeText(rand, 8 + Math.floor(rand() * 40));
        const source = made.text;
        const r = startThread(source, platform);
        if (r.refused || r.cards.length < 2) continue;
        multi++;
        const text = tidy(source);
        // joins back
        expect(joinCards(r.cards)).toBe(text);
        // each post fits, numbered, on the platform's own count (and Bluesky's byte limit)
        r.cards.forEach((_, i) => expect(limitOk(platform, postText(r.cards, i, true))).toBe(true));
        // whole tokens
        const spans = cardSpans(r.cards);
        const ends = new Set(spans.map((s) => s[1]));
        for (const [a, b] of tokenSpans(text)) for (const e of ends) expect(e > a && e < b, `a cut at ${e} is inside "${text.slice(a, b)}"`).toBe(false);
        // sentence ends: only when every sentence fits a post by itself (a sentence longer than a post has to be cut between words; the app says so)
        if (made.sentences.every((s) => limitOk(platform, `${s} 99/99`))) {
          strict++;
          for (let i = 0; i < r.cards.length - 1; i++) {
            const before = r.cards[i].text;
            expect(/[.!?\u3002\uff01\uff1f]$/u.test(before) || (r.cards[i].gap ?? "").includes("\n"), `post ${i + 1} ends with "${before.slice(-25)}"`).toBe(true);
          }
        }
      }
      expect(multi).toBeGreaterThan(60); // the check really ran on many threads
      expect(strict).toBeGreaterThan(30); // and the sentence-end check on many of them
    });
  }

  it("the S-030 long text (two long links, two family emoji, a decomposed Cafe, Japanese): X and Bluesky, links whole", () => {
    for (const platform of THREAD_PLATFORMS) {
      const r = thread(inputs.S1_long_thread, platform);
      expect(r.cards.length).toBeGreaterThanOrEqual(2);
      expect(joinCards(r.cards)).toBe(tidy(inputs.S1_long_thread));
      const urls = inputs.S1_long_thread.match(/https?:\/\/[^\s]+/g)!;
      expect(urls).toHaveLength(2);
      for (const u of urls) expect(r.cards.filter((c) => c.text.includes(u))).toHaveLength(1);
      expect(r.cards.map((c) => c.text).join(" ").match(/\u{1F468}\u200D\u{1F469}\u200D\u{1F467}/gu)).toHaveLength(2);
      r.cards.forEach((_, i) => expect(limitOk(platform, postText(r.cards, i, true))).toBe(true));
    }
  });
});

describe("what the splitter says when it cannot or need not split", () => {
  it("a short text is one post and says so; an empty box says to write something", () => {
    const a = startThread("Short and sweet.", "x");
    expect(a.cards.map((c) => c.text)).toEqual(["Short and sweet."]);
    expect(a.notes.join(" ")).toMatch(/already fits one X post/);
    const e = startThread("   \n ", "x");
    expect(e.cards).toEqual([]);
    expect(e.notes.join(" ")).toMatch(/Write or paste/);
  });
  it("one link longer than a whole post is refused in the app's words, not cut", () => {
    const r = startThread(`Look: https://example.com/${"a".repeat(300)} done`, "bluesky");
    expect(r.refused).toMatch(/longer than a whole Bluesky post/);
    expect(r.cards).toEqual([]);
  });
  it("a text over 20,000 characters and one needing more than 50 posts are refused", () => {
    expect(startThread("a ".repeat(10_001), "x").refused).toMatch(/20,000/);
    expect(startThread("Word. ".repeat(3000).slice(0, 19_000), "x").refused).toMatch(/more than 50/);
  });
});

function run(actions: ThreadAction[], from: ThreadState = initialThread()): ThreadState {
  return actions.reduce(threadReducer, from);
}
const withCards = (source: string, platform: ThreadPlatform = "x") => run([{ type: "source", text: source }, { type: "platform", platform }, { type: "split" }]);

describe("editing: edit, merge, split, reorder", () => {
  it("splitting the box makes cards; editing one changes only that one and marks the thread as edited", () => {
    const s = run([{ type: "source", text: "A. ".repeat(200) }, { type: "split" }]);
    expect(s.cards.length).toBeGreaterThan(1);
    expect(s.edited).toBe(false);
    const id = s.cards[1].id;
    const t = run([{ type: "edit", id, text: "Changed." }], s);
    expect(t.cards[1].text).toBe("Changed.");
    expect(t.cards[0]).toEqual(s.cards[0]);
    expect(t.edited).toBe(true);
  });

  it("merge joins a post with the NEXT one using the same space or line break they had", () => {
    const st = withCards("x ".repeat(60) + "end.\n\n" + "y ".repeat(120) + "tail.");
    expect(st.cards.length).toBeGreaterThanOrEqual(2);
    const before = joinCards(st.cards);
    const merged = run([{ type: "merge", id: st.cards[0].id }], st);
    expect(merged.cards.length).toBe(st.cards.length - 1);
    expect(joinCards(merged.cards)).toBe(before); // merging never changes the words or the spacing
    expect(merged.cards[0].text).toBe(st.cards[0].text + (st.cards[0].gap ?? " ") + st.cards[1].text);
    // the last post has nothing to merge with
    const last = merged.cards[merged.cards.length - 1];
    expect(run([{ type: "merge", id: last.id }], merged).cards).toEqual(merged.cards);
  });

  it("cut at the cursor splits one post in two; cutting then merging gives the text back exactly", () => {
    const base = withCards("x ".repeat(200));
    const card = base.cards[0];
    for (const at of [10, 11, 50, card.text.length - 3]) {
      const cut = run([{ type: "cut", id: card.id, at }], base);
      expect(cut.cards.length).toBe(base.cards.length + 1);
      expect(cut.cards[0].text + (cut.cards[0].gap ?? "") + cut.cards[1].text).toBe(card.text);
      const back = run([{ type: "merge", id: cut.cards[0].id }], cut);
      expect(back.cards.map((c) => c.text)).toEqual(base.cards.map((c) => c.text));
      expect(joinCards(back.cards)).toBe(joinCards(base.cards));
    }
  });

  it("cut is refused inside a link, an @name, a #tag, an emoji and at the very start or end", () => {
    const text = "Read https://example.com/page now with @daksh and #opensource plus \u{1F468}\u200D\u{1F469}\u200D\u{1F467} and caf\u00e9 ok";
    const idx = (needle: string, plus: number) => text.indexOf(needle) + plus;
    expect(cutRefusal(text, idx("https://", 8))).toMatch(/inside a link/);
    expect(cutRefusal(text, idx("@daksh", 3))).toMatch(/inside a name/);
    expect(cutRefusal(text, idx("#opensource", 4))).toMatch(/inside a #tag/);
    expect(cutRefusal(text, idx("\u{1F468}", 1))).toMatch(/inside one character/); // between the two halves of a surrogate pair
    expect(cutRefusal(text, idx("\u{1F468}", 2) + 1)).toMatch(/inside one character/); // inside the joined family
    expect(cutRefusal(text, 0)).toMatch(/words on both sides/);
    expect(cutRefusal(text, text.length)).toMatch(/words on both sides/);
    expect(cutRefusal(text, idx(" now", 0))).toBeNull(); // between words: fine
    const s = withCards("a " + text);
    const refused = run([{ type: "cut", id: s.cards[0].id, at: idx("https://", 8) + 2 }], s);
    expect(refused.cards).toEqual(s.cards);
    expect(refused.announce).toMatch(/inside a link/);
  });

  it("reorder moves a post up or down, and does nothing at the ends", () => {
    const s = run([{ type: "source", text: "A. ".repeat(300) }, { type: "split" }]);
    expect(s.cards.length).toBeGreaterThanOrEqual(3);
    const ids = s.cards.map((c) => c.id);
    const down = run([{ type: "move", id: ids[0], dir: 1 }], s);
    expect(down.cards.map((c) => c.id).slice(0, 3)).toEqual([ids[1], ids[0], ids[2]]);
    const up = run([{ type: "move", id: ids[2], dir: -1 }], s);
    expect(up.cards.map((c) => c.id).slice(0, 3)).toEqual([ids[0], ids[2], ids[1]]);
    expect(run([{ type: "move", id: ids[0], dir: -1 }], s).cards.map((c) => c.id)).toEqual(ids);
    expect(run([{ type: "move", id: ids[ids.length - 1], dir: 1 }], s).cards.map((c) => c.id)).toEqual(ids);
    expect(down.announce).toMatch(/Post 1 moved down\. It is now post 2\./);
  });

  it("splitting again over edits asks first; cancel keeps the edits, confirm replaces them", () => {
    let s = run([{ type: "source", text: "A. ".repeat(300) }, { type: "split" }]);
    s = run([{ type: "edit", id: s.cards[0].id, text: "My own words." }], s);
    const asked = run([{ type: "split" }], s);
    expect(asked.confirmReplace).toBe(true);
    expect(asked.cards[0].text).toBe("My own words.");
    expect(run([{ type: "cancel_split" }], asked).confirmReplace).toBe(false);
    expect(run([{ type: "cancel_split" }], asked).cards[0].text).toBe("My own words.");
    const done = run([{ type: "confirm_split" }], asked);
    expect(done.confirmReplace).toBe(false);
    expect(done.edited).toBe(false);
    expect(done.cards[0].text).not.toBe("My own words.");
  });

  it("never more than 100 posts by hand, and it says so", () => {
    let s = run([{ type: "source", text: "A. ".repeat(300) }, { type: "split" }]);
    for (let k = 0; k < 400; k++) {
      const biggest = s.cards.reduce((m, c) => (c.text.length > m.text.length ? c : m));
      const at = biggest.text.indexOf(" ", 1);
      if (at < 0) break;
      s = run([{ type: "cut", id: biggest.id, at }], s);
    }
    expect(s.cards.length).toBe(MAX_CARDS);
    expect(s.announce).toBe(`That would be more than ${MAX_CARDS} posts.`);
  });
});

describe("numbering (1/N) and the live count of every post", () => {
  it("a post that is nearly full is just 'Fits' (the splitter fills posts on purpose), never a warning", () => {
    const s = withCards("x ".repeat(180));
    const c = countCards(s);
    expect(c.some((x) => x.used >= 252)).toBe(true); // the first post is packed close to 280
    for (const x of c) {
      expect(x.level).toBe("ok");
      expect(x.status).toMatch(/^Fits\. \d+ left\.$/);
    }
  });

  it("with numbers on, each post counts WITH its ' 1/3'; off, without", () => {
    const s = withCards("x ".repeat(180)); // X: a text of 360 weighted characters in a few posts
    const n = s.cards.length;
    expect(n).toBeGreaterThanOrEqual(2);
    const on = countCards({ ...s, numbered: true });
    const off = countCards({ ...s, numbered: false });
    expect(on[0].numberLabel).toBe(`1/${n}`);
    expect(off[0].numberLabel).toBeNull();
    expect(on[0].used).toBe(PLATFORM_RULES.x.count(s.cards[0].text) + 1 + `1/${n}`.length);
    expect(off[0].used).toBe(PLATFORM_RULES.x.count(s.cards[0].text));
    expect(postText(s.cards, 0, true)).toBe(`${s.cards[0].text} 1/${n}`);
    expect(postText(s.cards, 0, false)).toBe(s.cards[0].text);
  });

  it("a card edited past the limit shows 'Over by N' and is flagged; the summary names the posts", () => {
    let s = withCards("x ".repeat(180));
    s = run([{ type: "edit", id: s.cards[1].id, text: "y".repeat(300) }], s);
    const c = countCards(s);
    expect(c[1].fits).toBe(false);
    expect(c[1].status).toMatch(/^Over by \d+\./);
    expect(c[1].level).toBe("over");
    expect(threadSummary(s)).toMatch(/Post 2 is over the X limit\./);
    s = run([{ type: "edit", id: s.cards[1].id, text: "short" }], s);
    expect(threadSummary(s)).toMatch(/All \d+ posts fit X\./);
  });

  it("numbers stay in order when a post is empty (the empty one gets none)", () => {
    let s = withCards("x ".repeat(180));
    s = run([{ type: "edit", id: s.cards[0].id, text: "" }], s);
    const nums = numbering(s.cards);
    expect(nums[0]).toBeNull();
    expect(nums[1]).toEqual({ n: 1, of: s.cards.length - 1 });
    expect(countCards(s)[0].status).toBe("Empty post.");
    expect(countCards(s)[0].fits).toBe(false);
  });

  it("switching platform recounts the same posts and says they were split for the other one", () => {
    const s = run([{ type: "source", text: "x ".repeat(160) }, { type: "platform", platform: "bluesky" }, { type: "split" }]);
    expect(s.splitFor).toBe("bluesky");
    const t = run([{ type: "platform", platform: "x" }], s);
    expect(t.cards).toEqual(s.cards);
    expect(t.splitFor).toBe("bluesky");
    expect(countCards(s)[0].limit).toBe(300);
    expect(countCards(t)[0].limit).toBe(280);
    // Bluesky counts each x as 1 and the space as 1; X counts the same here, so use emoji to make the platforms differ
    const e = run([{ type: "edit", id: s.cards[0].id, text: "\u{1F600}".repeat(200) }], s);
    expect(countCards(e)[0].fits).toBe(true); // 200 graphemes on Bluesky
    expect(countCards(run([{ type: "platform", platform: "x" }], e))[0].fits).toBe(false); // 400 on X
  });

  it("copy all: numbered posts, one blank line between them, empty posts left out", () => {
    let s = withCards("x ".repeat(180));
    const all = copyAllText({ ...s, numbered: true });
    const n = s.cards.length;
    expect(all).toBe(s.cards.map((c, i) => `${c.text} ${i + 1}/${n}`).join("\n\n"));
    s = run([{ type: "edit", id: s.cards[0].id, text: " " }], s);
    expect(copyAllText({ ...s, numbered: false })).toBe(s.cards.slice(1).map((c) => c.text).join("\n\n"));
  });
});

describe("no second counter, and nothing leaves the browser, on the website side", () => {
  const src = readFileSync(join(__dirname, "thread.ts"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  it("thread.ts counts nothing itself and uses no network or storage", () => {
    expect(src).not.toMatch(/Segmenter|twitter-text|parseTweet|codePointAt|TextEncoder|Buffer/);
    expect(src).not.toMatch(/\bfetch\b|XMLHttpRequest|sendBeacon|WebSocket|EventSource|localStorage|sessionStorage|document\.cookie|indexedDB/);
  });
  it("it imports only the app's rules", () => {
    const specs = [...src.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
    expect(specs.length).toBeGreaterThan(2);
    for (const s of specs) expect(s).toMatch(/^(@\/platforms\/rules(\/[\w-]+)?|\.\/counter)$/);
  });
});

describe("small promises", () => {
  it("merge, cut and move all mark the thread as edited (so splitting again asks first)", () => {
    const s = withCards("x ".repeat(200));
    expect(s.edited).toBe(false);
    expect(run([{ type: "merge", id: s.cards[0].id }], s).edited).toBe(true);
    expect(run([{ type: "cut", id: s.cards[0].id, at: 10 }], s).edited).toBe(true);
    expect(run([{ type: "move", id: s.cards[0].id, dir: 1 }], s).edited).toBe(true);
    expect(run([{ type: "move", id: s.cards[0].id, dir: -1 }], s).edited).toBe(false); // nothing moved
  });
  it("merging with an empty post gives the other post's text, without a stray space", () => {
    let s = withCards("x ".repeat(200));
    const [a, b] = s.cards;
    s = run([{ type: "edit", id: a.id, text: "" }], s);
    expect(run([{ type: "merge", id: a.id }], s).cards[0].text).toBe(b.text);
    s = run([{ type: "edit", id: a.id, text: "first" }, { type: "edit", id: b.id, text: "" }], s);
    expect(run([{ type: "merge", id: a.id }], s).cards[0].text).toBe("first");
  });
  it("a post that is one long run with many dots is not counted (it would freeze the page); the page says so", () => {
    let s = withCards("x ".repeat(200));
    s = run([{ type: "edit", id: s.cards[0].id, text: "a.".repeat(10_000) }], s);
    const t0 = Date.now();
    const c = countCards(s);
    expect(Date.now() - t0).toBeLessThan(500);
    expect(c[0].level).toBe("heavy");
    expect(c[0].fits).toBe(false);
    expect(threadSummary(s)).toMatch(/Post 1 is over the X limit/);
  });
  it("splitting for another platform later remembers which platform the posts were cut for", () => {
    const s = run([{ type: "source", text: "x ".repeat(200) }, { type: "platform", platform: "bluesky" }, { type: "split" }]);
    expect(s.splitFor).toBe("bluesky");
    expect(run([{ type: "source", text: "" }, { type: "split" }], s).splitFor).toBeNull();
  });
});

// ---------- S-193 L1: "Split at cursor" refuses the same places Bluesky's own link/tag finder and an email address protect ----------
// The spans below were found by the Skeptic's probe (Bluesky's own RichText detector, X's library, emails) in the texts that follow.
// Every position strictly inside one of them must be refused; the positions on its two edges must be allowed (nothing is over-refused).
describe("Split at cursor never cuts inside what the other platform or an email would keep whole", () => {
  const QUOTE_LINK = 'https://example.com/a"b';
  const CASES: { text: string; spans: string[] }[] = [
    { text: "mail me@example.com or @bob-smith. done", spans: ["me@example.com"] },
    { text: "\u0645\u0631\u062D\u0628\u0627 https://example.com/\u0645\u0631\u062D\u0628\u0627 \u05E9\u05DC\u05D5\u05DD done", spans: ["https://example.com/\u0645\u0631\u062D\u0628\u0627"] },
    { text: "Links: https://example.com/\u8DEF\u5F84/\u6587\u4EF6 and " + QUOTE_LINK + " and https://example.com/<x> ok", spans: ["https://example.com/\u8DEF\u5F84/\u6587\u4EF6", QUOTE_LINK, "https://example.com/<x>"] },
    { text: "See http://localhost:3000/x and #tag-with-dash done", spans: ["http://localhost:3000/x", "#tag-with-dash"] },
  ];
  for (const { text, spans } of CASES) {
    for (const span of spans) {
      it(`${JSON.stringify(span)}: refused at every position inside it, allowed just before and just after`, () => {
        const a = text.indexOf(span);
        expect(a).toBeGreaterThan(0);
        const b = a + span.length;
        for (let at = a + 1; at < b; at++) {
          if (/[\uDC00-\uDFFF]/.test(text[at])) continue; // between the halves of one character: refused for that reason
          expect(cutRefusal(text, at), `cut at ${at} (${JSON.stringify(text.slice(Math.max(0, at - 6), at) + "|" + text.slice(at, at + 6))})`).not.toBeNull();
        }
        expect(cutRefusal(text, a), "just before").toBeNull();
        expect(cutRefusal(text, b), "just after").toBeNull();
      });
    }
  }
  it("says what it is: an email address is named as one, a link as a link", () => {
    expect(cutRefusal("mail me@example.com or", 8)).toMatch(/inside an email address/);
    expect(cutRefusal("see http://localhost:3000/x now", 12)).toMatch(/inside a link/);
    expect(cutRefusal("a #tag-with-dash b", 8)).toMatch(/inside a #tag/);
  });
  it("a plain word, an @ that is not an address, and a cut between two words are still allowed", () => {
    expect(cutRefusal("write once, then check how each platform cuts it", 11)).toBeNull();
    expect(cutRefusal("meet me @ noon at the usual place", 12)).toBeNull();
    expect(cutRefusal("price is 5@3 for you ok", 10)).toBeNull();
  });
  it("a very long unbroken run does not freeze the page (no search over the whole card for every gap)", () => {
    const text = `start ${"a".repeat(20_000)} end`;
    const t0 = Date.now();
    for (let at = 3000; at < 3040; at++) cutRefusal(text, at);
    expect(Date.now() - t0).toBeLessThan(1500);
  });
});

// ---------- S-193 L2 (O5): a handle with dots is cut-protected to its end ----------
describe("Split at cursor and @names with dots", () => {
  it("a Bluesky handle (@alice.bsky.social) is refused at every position inside it", () => {
    const text = "thanks @alice.bsky.social for the tip";
    const a = text.indexOf("@alice");
    const b = a + "@alice.bsky.social".length;
    for (let at = a + 1; at < b; at++) expect(cutRefusal(text, at), `cut at ${at}`).toMatch(/inside a name/);
    expect(cutRefusal(text, a)).toBeNull();
    expect(cutRefusal(text, b)).toBeNull();
  });
  it("a name with a dot that Bluesky would not call a handle is still kept whole after the dot (the page's own @name rule, not Bluesky's)", () => {
    const text = "thanks @alice.my_name for the tip";
    const dot = text.indexOf(".");
    expect(cutRefusal(text, dot + 1)).toMatch(/inside a name/); // right after the dot
    expect(cutRefusal(text, dot)).toMatch(/inside a name/); // right before it
  });
  it("a full stop that ends the sentence after a name is not part of it", () => {
    const text = "thanks @alice. Next sentence here";
    expect(cutRefusal(text, text.indexOf(". ") + 2)).toBeNull();
  });
});

// ---------- S-193 L6: the status line has words, or it takes no room ----------
describe("the live status line", () => {
  it("says what the last action did, and the copy refusal first when the browser refused", () => {
    expect(statusLine("Post 2 moved up. It is now post 1.", false)).toBe("Post 2 moved up. It is now post 1.");
    expect(statusLine("Post 2 moved up. It is now post 1.", true)).toMatch(/^Your browser blocked copying/);
    expect(statusLine("", true)).toMatch(/blocked copying/);
  });
  it("is empty when there is nothing to say (the page then draws no strip, so nothing is covered while you scroll)", () => {
    expect(statusLine("", false)).toBe("");
    expect(statusLine(initialThread().announce, false)).toBe("");
    // typing in a post clears the old sentence
    const s = run([{ type: "source", text: "x ".repeat(200) }, { type: "split" }]);
    expect(statusLine(run([{ type: "edit", id: s.cards[0].id, text: "changed" }], s).announce, false)).toBe("");
  });
});
