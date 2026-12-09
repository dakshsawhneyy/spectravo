// "Suggest a fit" and the thread splitter (M4 S5b; work/builder/m4-design.md section 7a, producers fit@1 and thread_split@1).
//
// RULES, NOT AI. Plain code: the same text and the same platform give the same answer on every machine, today and next year.
// No clock, no random, no network, nothing stored in here. It only SUGGESTS: the screen shows what goes and what stays, and
// nothing changes until the person presses Accept. The server runs this same code again to write the log, so the log can only
// ever hold a suggestion these rules really made.
//
// What it will never do (each one has a test):
//   - cut inside a word, a link, a #tag, an @name or an emoji;
//   - change a word (it only drops whole sentences, tidies spaces and line breaks, or, on Threads, drops the "#" of extra tags);
//   - count by itself: every length comes from the platform's own rules in this folder (the one counter).
// Imports: only files in this folder (rules-purity.test.ts).
import { PLATFORM_RULES } from "./index";
import { PLATFORM_IDS, normalizeNewlines, prepareText, type PlatformId } from "./common";
import { extractHashtagsWithIndices, extractUrlsWithIndices } from "./twitter";

/** Longer than a draft may be (the composer saves at most this much): not worked on, so a huge paste cannot freeze the page. */
export const FIT_MAX_CHARS = 20_000;
/** A thread of more parts than this is not offered: it is a different kind of post. */
export const THREAD_MAX_PARTS = 50;
export const FIT_PRODUCER = "fit@1";
export const THREAD_PRODUCER = "thread_split@1";

const name = (p: PlatformId) => PLATFORM_RULES[p].label;
const fmt = (n: number) => n.toLocaleString("en-US");
const plural = (n: number, one: string, many: string) => `${fmt(n)} ${n === 1 ? one : many}`;

// ---- small tools ---------------------------------------------------------------------------------------------------------------

type SegCtor = new (locale?: string, options?: object) => { segment(s: string): Iterable<{ segment: string }> };
const segmenters: Record<string, InstanceType<SegCtor> | null> = {};
/** "en" on purpose: the answer must not depend on the visitor's language setting. */
function seg(granularity: "sentence" | "word"): InstanceType<SegCtor> | null {
  if (!(granularity in segmenters)) {
    const Ctor = (Intl as unknown as { Segmenter?: SegCtor }).Segmenter;
    segmenters[granularity] = Ctor ? new Ctor("en", { granularity }) : null;
  }
  return segmenters[granularity];
}

/** The text cut into pieces that join back to exactly the same text. Without Intl.Segmenter: sentences by their end marks, words by spaces. */
function pieces(text: string, granularity: "sentence" | "word"): string[] {
  const s = seg(granularity);
  const out: string[] = [];
  if (s) {
    for (const part of s.segment(text)) out.push(part.segment);
    return out;
  }
  const re = granularity === "sentence" ? /[^.!?。！？\n]*[.!?。！？]*\n*\s*/gu : /\s+|\S+/gu;
  for (const m of text.matchAll(re)) if (m[0]) out.push(m[0]);
  return out;
}

type Span = [number, number];

/** Stretches that must never be cut or pulled apart: links, #tags, @names. */
function protectedSpans(text: string): Span[] {
  const found: Span[] = [];
  for (const u of extractUrlsWithIndices(text)) found.push([u.indices[0], u.indices[1]]);
  for (const h of extractHashtagsWithIndices(text)) found.push([h.indices[0], h.indices[1]]);
  for (const m of text.matchAll(/(^|[^\p{L}\p{N}_@])(@[\p{L}\p{N}_][\p{L}\p{N}_.-]*)/gu)) {
    const start = (m.index ?? 0) + m[1].length;
    found.push([start, start + m[2].length]);
  }
  found.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: Span[] = [];
  for (const s of found) {
    const last = merged[merged.length - 1];
    if (last && s[0] < last[1]) last[1] = Math.max(last[1], s[1]);
    else merged.push([s[0], s[1]]);
  }
  return merged;
}

/** Words that end in a full stop without ending a sentence ("e.g. we", "Dr. Smith"). A sentence ending in one of these joins the next. */
const ABBREVIATIONS = /(?:^|[\s("'])(?:e\.g|i\.e|vs|cf|mr|mrs|ms|dr|prof|approx|est)\.\s*$/i;

/** Sentences (each keeps its own trailing spaces / line break, so joining them gives the text back). */
function sentences(text: string): string[] {
  const spans = protectedSpans(text);
  const raw = pieces(text, "sentence");
  const out: string[] = [];
  let at = 0;
  for (const piece of raw) {
    const prev = out[out.length - 1];
    const cut = at; // the boundary between the previous piece and this one
    const insideProtected = spans.some(([a, b]) => cut > a && cut < b);
    if (prev !== undefined && (ABBREVIATIONS.test(prev) || insideProtected)) out[out.length - 1] = prev + piece;
    else out.push(piece);
    at += piece.length;
  }
  return out;
}

/** Can this text be posted on `platform` as far as LENGTH goes (the platform's own count, and Bluesky's byte limit)? */
function lengthOk(platform: PlatformId, text: string): boolean {
  return !PLATFORM_RULES[platform].check(text).problems.some((p) => p.code === "too_long" || p.code === "too_long_bytes");
}

function overBy(platform: PlatformId, text: string): number {
  const r = PLATFORM_RULES[platform];
  return Math.max(0, r.count(text) - r.limit);
}

// ---- tidy ----------------------------------------------------------------------------------------------------------------------

/** Line breaks only (all platforms): CRLF -> LF, no spaces at the end of a line, never more than one empty line in a row, no empty start or end. Words untouched. */
export function tidy(text: string): string {
  return normalizeNewlines(text).replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
}

/** Threads reads ONE topic tag. Every later, different #tag loses its "#" (the word stays). Returns the text and how many tags changed. */
function dropExtraTags(text: string): { text: string; dropped: number } {
  const tags = extractHashtagsWithIndices(text);
  const first = tags[0]?.hashtag.toLowerCase();
  const extra = tags.filter((t) => t.hashtag.toLowerCase() !== first);
  let out = text;
  // from the back, so earlier positions stay right
  for (const t of [...extra].sort((a, b) => b.indices[0] - a.indices[0])) {
    if (out[t.indices[0]] === "#" || out[t.indices[0]] === "＃") out = out.slice(0, t.indices[0]) + out.slice(t.indices[0] + 1);
  }
  return { text: out, dropped: extra.length };
}

// ---- the diff (what goes, what stays) ------------------------------------------------------------------------------------------

export type DiffPiece = { kind: "same" | "removed" | "added"; text: string };

const tokens = (s: string) => s.match(/\s+|\S+/g) ?? [];
const MAX_LCS_CELLS = 1_500_000;

/**
 * Word-by-word difference. Joining the "same" and "removed" pieces gives `a` exactly; joining "same" and "added" gives `b` exactly.
 * Deterministic (ties always prefer to keep the earlier text).
 */
export function diffText(a: string, b: string): DiffPiece[] {
  if (a === b) return a ? [{ kind: "same", text: a }] : [];
  const x = tokens(a);
  const y = tokens(b);
  let pre = 0;
  while (pre < x.length && pre < y.length && x[pre] === y[pre]) pre++;
  let suf = 0;
  while (suf < x.length - pre && suf < y.length - pre && x[x.length - 1 - suf] === y[y.length - 1 - suf]) suf++;
  const mx = x.slice(pre, x.length - suf);
  const my = y.slice(pre, y.length - suf);
  const out: DiffPiece[] = [];
  const push = (kind: DiffPiece["kind"], text: string) => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += text;
    else out.push({ kind, text });
  };
  push("same", x.slice(0, pre).join(""));
  if (mx.length * my.length > MAX_LCS_CELLS) {
    push("removed", mx.join(""));
    push("added", my.join(""));
  } else {
    const n = mx.length;
    const m = my.length;
    const w = m + 1;
    const lcs = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i * w + j] = mx[i] === my[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (mx[i] === my[j]) {
        push("same", mx[i]);
        i++;
        j++;
      } else if (lcs[(i + 1) * w + j] >= lcs[i * w + j + 1]) {
        push("removed", mx[i++]);
      } else {
        push("added", my[j++]);
      }
    }
    while (i < n) push("removed", mx[i++]);
    while (j < m) push("added", my[j++]);
  }
  push("same", x.slice(x.length - suf).join(""));
  return out;
}

// ---- Suggest a fit -------------------------------------------------------------------------------------------------------------

export type FitSuggestion = {
  kind: "suggestion";
  producer: typeof FIT_PRODUCER;
  platform: PlatformId;
  /** the text the suggestion was made from (as it was in the box) */
  base: string;
  /** the suggested text: what Accept puts in the platform's box */
  text: string;
  /** what the rules did, in plain words, one line each */
  changes: string[];
  diff: DiffPiece[];
  used: number;
  usedBefore: number;
  limit: number;
  /** the text now fits the platform's length */
  fits: boolean;
  /** sentences kept / sentences in the text (only when sentences were dropped) */
  kept: number | null;
  total: number | null;
};
export type FitNothing = { kind: "nothing"; reason: "empty" | "fits" | "too_big"; message: string };
export type FitCannot = { kind: "cannot"; platform: PlatformId; reason: string; over: number };
export type FitResult = FitSuggestion | FitNothing | FitCannot;

/** Largest k (1..n-1... ) so that `build(k)` still fits. Prefixes only get longer, so a binary search finds it; one linear step-down checks it. */
function largestFitting(n: number, fitsK: (k: number) => boolean): number {
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (fitsK(mid)) lo = mid;
    else hi = mid - 1;
  }
  while (lo > 0 && !fitsK(lo)) lo--; // never trust the search alone
  return lo;
}

/**
 * The "Suggest a fit" for ONE platform. Steps, always in this order:
 *   1. tidy the line breaks (all platforms);
 *   2. Threads: more than one topic tag -> the extra tags lose their "#";
 *   3. still over the platform's length: keep whole sentences from the start while they fit and say which ones go. If the text ends in a
 *      sentence with a link, that sentence is kept too when it fits (the link is usually the point). Never a cut inside a sentence.
 * Nothing is rewritten and nothing is added.
 */
export function fit(text: string, platform: PlatformId): FitResult {
  if (text.length > FIT_MAX_CHARS) return { kind: "nothing", reason: "too_big", message: `This text is longer than ${fmt(FIT_MAX_CHARS)} characters, which Spectravo cannot work on.` };
  if (!prepareText(text)) return { kind: "nothing", reason: "empty", message: "Write something first, then Spectravo can suggest a fit." };
  const rules = PLATFORM_RULES[platform];
  const usedBefore = rules.count(text);
  const changes: string[] = [];

  let work = tidy(text);
  if (work !== normalizeNewlines(text)) changes.push("Tidies spaces and empty lines. Your words stay.");
  if (platform === "threads") {
    const r = dropExtraTags(work);
    if (r.dropped > 0) {
      work = r.text;
      changes.push(`Threads uses one topic tag, so ${r.dropped === 1 ? "the other tag loses" : `the other ${r.dropped} tags lose`} the # (the words stay).`);
    }
  }

  let kept: number | null = null;
  let total: number | null = null;
  if (!lengthOk(platform, work)) {
    const sents = sentences(work);
    total = sents.length;
    const prefix = (k: number) => sents.slice(0, k).join("");
    let k = largestFitting(sents.length, (n) => lengthOk(platform, prefix(n)));
    let result = prefix(k);
    // the last sentence has a link and was dropped: try to keep it too (first k sentences + the last one)
    const last = sents[sents.length - 1];
    if (sents.length > 1 && k < sents.length - 1 && extractUrlsWithIndices(last).length > 0) {
      const withLast = (n: number) => prefix(n) + last;
      const k2 = largestFitting(sents.length - 1, (n) => lengthOk(platform, withLast(n)));
      if (k2 >= 1) {
        result = withLast(k2);
        k = k2 + 1;
      }
    }
    if (k === 0 || !lengthOk(platform, result)) {
      const first = sents[0] ?? work;
      return {
        kind: "cannot",
        platform,
        over: overBy(platform, first),
        reason: `The first sentence alone is ${plural(overBy(platform, first), "character", "characters")} over the ${name(platform)} limit, so a shorter version would have to cut inside it. Spectravo never does that.`,
      };
    }
    work = result.trim();
    kept = k;
    const gone = sents.length - k;
    changes.push(`Keeps ${plural(k, "sentence", "sentences")} and drops ${plural(gone, "sentence", "sentences")} that do not fit. No sentence is cut in the middle.`);
  }

  const base = text;
  if (work === base) return { kind: "nothing", reason: "fits", message: `Already fits ${name(platform)}. Nothing to change.` };
  return {
    kind: "suggestion",
    producer: FIT_PRODUCER,
    platform,
    base,
    text: work,
    changes,
    diff: diffText(normalizeNewlines(base), work),
    used: rules.count(work),
    usedBefore,
    limit: rules.limit,
    fits: lengthOk(platform, work),
    kept,
    total,
  };
}

// ---- Thread splitter -----------------------------------------------------------------------------------------------------------

/** Platforms with threads. Threads (the platform) is only offered when the account is connected: the screen decides that. */
export const THREAD_PLATFORMS: readonly PlatformId[] = ["x", "bluesky", "threads"];
export const canThread = (p: PlatformId) => THREAD_PLATFORMS.includes(p);

export type ThreadPart = {
  /** what to copy: the text and its number, "1/3" */
  text: string;
  /** the text without the number */
  body: string;
  used: number;
  /** this part starts or ends inside a sentence that was longer than a whole post (so it was cut between words) */
  midSentence: boolean;
};
export type ThreadSplit = {
  kind: "thread";
  producer: typeof THREAD_PRODUCER;
  platform: PlatformId;
  base: string;
  parts: ThreadPart[];
  limit: number;
  /** how many sentences were longer than a whole post and were cut between words */
  longSentences: number;
  /** plain-words lines to show above the parts */
  notes: string[];
};
export type ThreadNo = { kind: "not_needed"; message: string } | { kind: "cannot"; platform: PlatformId; reason: string };
export type ThreadResult = ThreadSplit | ThreadNo;

type Unit = { text: string; mid: boolean };

const digits = (n: number) => String(n).length;
/** The longest number-tag a part of an n-part thread can carry: " 99/99". Parts are packed to fit WITH it, so the real "1/3" is never longer. */
const worstTag = (n: number) => ` ${"9".repeat(digits(n))}/${"9".repeat(digits(n))}`;

/** Words and protected stretches (a link, #tag, @name is ONE atom). Joined, they give the sentence back. */
function atomsOf(sentence: string): string[] {
  const spans = protectedSpans(sentence);
  const out: string[] = [];
  let at = 0;
  const addPlain = (s: string) => {
    for (const w of pieces(s, "word")) out.push(w);
  };
  for (const [a, b] of spans) {
    if (a > at) addPlain(sentence.slice(at, a));
    out.push(sentence.slice(a, b));
    at = b;
  }
  if (at < sentence.length) addPlain(sentence.slice(at));
  return out;
}

/** Greedy: the longest runs of units that fit with the number. null = one unit alone does not fit (nothing to cut it with). */
function pack(units: Unit[], fits: (s: string) => boolean): { body: string; mid: boolean }[] | null {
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

/**
 * Split a text that is too long for `platform` into numbered parts ("1/3"): whole sentences, packed from the start, every part within the
 * limit WITH its number. One sentence longer than a whole post is cut between words (never inside a word, link, #tag, @name or emoji) and
 * flagged. If something cannot be cut at all (a link longer than a post), there is no thread and it says so.
 * Nothing is posted or scheduled: the parts are for copying (publishing threads is a later slice).
 */
export function splitThread(text: string, platform: PlatformId): ThreadResult {
  if (!canThread(platform)) return { kind: "cannot", platform, reason: `${name(platform)} has no threads.` };
  if (text.length > FIT_MAX_CHARS) return { kind: "cannot", platform, reason: `This text is longer than ${fmt(FIT_MAX_CHARS)} characters, which Spectravo cannot work on.` };
  const rules = PLATFORM_RULES[platform];
  const body = tidy(text);
  if (!body) return { kind: "not_needed", message: "Write something first." };
  if (lengthOk(platform, body)) return { kind: "not_needed", message: `This already fits one ${name(platform)} post. No thread needed.` };

  const sents = sentences(body);
  let digitsGuess = 1;
  for (let round = 0; round < 4; round++) {
    const tag = worstTag(Number("9".repeat(digitsGuess)));
    const fits = (s: string) => lengthOk(platform, s + tag);
    let longSentences = 0;
    const units: Unit[] = [];
    for (const s of sents) {
      if (fits(s.trim())) {
        units.push({ text: s, mid: false });
        continue;
      }
      longSentences++;
      // longer than a whole post on its own: its words, so a part can end between two words
      for (const a of atomsOf(s)) units.push({ text: a, mid: true });
    }
    const parts = pack(units, fits);
    if (!parts) {
      const stuck = units.find((u) => !fits(u.text.trim()) && u.text.trim() !== "");
      const what = stuck && extractUrlsWithIndices(stuck.text).length > 0 ? "link" : "word";
      return {
        kind: "cannot",
        platform,
        reason: `A single ${what} in this text is longer than a whole ${name(platform)} post (${fmt(rules.limit)}), and Spectravo will not cut inside it. Shorten it first.`,
      };
    }
    if (parts.length > THREAD_MAX_PARTS) {
      return { kind: "cannot", platform, reason: `This would be more than ${THREAD_MAX_PARTS} parts. Shorten the text first, or split it by hand.` };
    }
    if (digits(parts.length) > digitsGuess) {
      digitsGuess = digits(parts.length);
      continue;
    }
    const n = parts.length;
    const out: ThreadPart[] = parts.map((p, i) => {
      const text = `${p.body} ${i + 1}/${n}`;
      return { text, body: p.body, used: rules.count(text), midSentence: p.mid };
    });
    // the promise, checked on the real strings: every part is within the limit with its number
    if (n === 1 || out.some((p) => !lengthOk(platform, p.text))) {
      if (n === 1) return { kind: "not_needed", message: `This already fits one ${name(platform)} post. No thread needed.` };
      return { kind: "cannot", platform, reason: "Spectravo could not make every part fit. Shorten the text first." };
    }
    const notes = [`${plural(n, "part", "parts")}, each within the ${name(platform)} limit of ${fmt(rules.limit)} including its number.`];
    if (longSentences > 0) {
      notes.push(
        `${plural(longSentences, "sentence is", "sentences are")} longer than a whole post on its own, so ${longSentences === 1 ? "it is" : "they are"} cut between words (parts marked below).`,
      );
    }
    return { kind: "thread", producer: THREAD_PRODUCER, platform, base: text, parts: out, limit: rules.limit, longSentences, notes };
  }
  return { kind: "cannot", platform, reason: "Spectravo could not make every part fit. Shorten the text first." };
}

/** Used by the log: which platforms have rules here (the tests walk this list). */
export const FIT_PLATFORMS = PLATFORM_IDS;
