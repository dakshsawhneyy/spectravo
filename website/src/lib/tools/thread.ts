// Tool 2: the thread splitter's logic. PURE (no React, no browser, no network, no storage): the page is a thin layer on top.
//
// The first cut is the APP's own splitter (splitThread in ../src/platforms/rules/fit.ts: whole sentences, every post within the limit
// including its number, never inside a link, @name, #tag or emoji). After that the person is in charge: every post is editable text, and
// edit / merge / cut at the cursor / reorder are the plain functions below. Counting is always the app's counter (counterState); this file
// counts nothing itself (thread.test.ts checks that).
//
// A "card" keeps the spacing that sat between it and the next one (`gap`), so merging two cards, or cutting one in two, never changes the words
// or the line breaks: the cards joined back give the text as it was.
import { PLATFORM_RULES, prepareText, type PlatformId, type Problem } from "@/platforms/rules";
import { findSpans } from "@/platforms/rules/bluesky-facets";
import { graphemes } from "@/platforms/rules/common";
import { counterState, type CounterLevel } from "@/platforms/rules/counter";
import { FIT_MAX_CHARS, FIT_MAX_WORK, splitThread, tidy, workWeight } from "@/platforms/rules/fit";
import { extractHashtagsWithIndices, extractUrlsWithIndices } from "@/platforms/rules/twitter";
import { plainProblems, statusWords } from "./counter";

/** The platforms this tool splits for. */
export const THREAD_PLATFORMS = ["x", "bluesky"] as const satisfies readonly PlatformId[];
export type ThreadPlatform = (typeof THREAD_PLATFORMS)[number];
/** By hand a person can cut up to this many posts (the app's own splitter makes at most 50). */
export const MAX_CARDS = 100;

export type Card = {
  id: number;
  text: string;
  /** the spaces / line break between this post and the next one in the text it came from; null = none known (a space is used when merging) */
  gap: string | null;
  /** the app's splitter had to cut this post between words because one sentence was longer than a whole post (cleared as soon as the person changes it) */
  mid: boolean;
};

export type ThreadState = {
  /** the big box */
  source: string;
  platform: ThreadPlatform;
  /** add " 1/3" to every post */
  numbered: boolean;
  cards: Card[];
  nextId: number;
  /** the platform the posts were last split for (the count switches with `platform`, the cut does not) */
  splitFor: ThreadPlatform | null;
  /** lines from the app's splitter, e.g. "3 parts, each within the X limit of 280 including its number." */
  notes: string[];
  /** the app's reason when it could not split (nothing is shown as posts then) */
  refused: string | null;
  /** the person changed something after the split */
  edited: boolean;
  /** splitting again would replace edits: waiting for confirm / cancel */
  confirmReplace: boolean;
  /** one sentence for a screen reader and the page: what the last action did */
  announce: string;
};

export type ThreadAction =
  | { type: "source"; text: string }
  | { type: "platform"; platform: ThreadPlatform }
  | { type: "numbered"; on: boolean }
  | { type: "split" }
  | { type: "confirm_split" }
  | { type: "cancel_split" }
  | { type: "edit"; id: number; text: string }
  | { type: "merge"; id: number }
  | { type: "cut"; id: number; at: number }
  | { type: "move"; id: number; dir: -1 | 1 };

export function initialThread(): ThreadState {
  return { source: "", platform: "x", numbered: true, cards: [], nextId: 1, splitFor: null, notes: [], refused: null, edited: false, confirmReplace: false, announce: "" };
}

const nameOf = (p: PlatformId) => PLATFORM_RULES[p].label;
const fmt = (n: number) => n.toLocaleString("en-US");

// ---------- the first split ----------

export type StartResult = { cards: Card[]; notes: string[]; refused: string | null };

/** Splits `source` with the app's splitter into editable cards. */
export function startThread(source: string, platform: ThreadPlatform): StartResult {
  const r = splitThread(source, platform);
  if (r.kind === "cannot") return { cards: [], notes: [], refused: r.reason };
  const text = tidy(source);
  if (!text) return { cards: [], notes: ["Write or paste a long text first."], refused: null };
  if (r.kind === "not_needed") return { cards: [{ id: 1, text, gap: null, mid: false }], notes: [r.message], refused: null };
  // the parts are slices of the tidied text, in order: find where each one starts to keep the spacing between them
  const cards: Card[] = [];
  let pos = 0;
  r.parts.forEach((part, i) => {
    const at = text.indexOf(part.body, pos);
    const start = at < 0 ? pos : at;
    if (i > 0) cards[i - 1].gap = text.slice(pos, start);
    cards.push({ id: i + 1, text: part.body, gap: null, mid: part.midSentence });
    pos = start + part.body.length;
  });
  return { cards, notes: r.notes, refused: null };
}

/** The cards put back together as one text, with the spacing they came with. */
export function joinCards(cards: Card[]): string {
  return cards.map((c) => c.text + (c.gap ?? "")).join("");
}

// ---------- numbering and counts ----------

const isEmpty = (c: Card) => prepareText(c.text) === "";

/** For each card: its place among the non-empty posts ("1/5"), or null for an empty card (which gets no number and is not copied). */
export function numbering(cards: Card[]): ({ n: number; of: number } | null)[] {
  const of = cards.filter((c) => !isEmpty(c)).length;
  let n = 0;
  return cards.map((c) => (isEmpty(c) ? null : { n: ++n, of }));
}

/** The exact text of post `i` as it would be copied: trimmed, and with " 1/5" when numbering is on. "" for an empty card. */
export function postText(cards: Card[], i: number, numbered: boolean): string {
  const text = prepareText(cards[i].text);
  const num = numbering(cards)[i];
  if (!text || !num) return "";
  return numbered ? `${text} ${num.n}/${num.of}` : text;
}

export type CardCount = {
  id: number;
  /** "1/5" when numbering is on and the post is not empty */
  numberLabel: string | null;
  used: number;
  limit: number;
  remaining: number;
  level: CounterLevel | "heavy";
  label: string;
  /** "Fits. 40 left." / "Over by 12." / "Empty post." */
  status: string;
  fits: boolean;
  problems: Problem[];
};

/** The live count of every post, the way the platform counts it, INCLUDING the " 1/5" when numbering is on. */
export function countCards(state: Pick<ThreadState, "cards" | "platform" | "numbered">): CardCount[] {
  const { cards, platform, numbered } = state;
  const limit = PLATFORM_RULES[platform].limit;
  const nums = numbering(cards);
  return cards.map((card, i): CardCount => {
    const num = nums[i];
    const numberLabel = numbered && num ? `${num.n}/${num.of}` : null;
    const base = { id: card.id, numberLabel, limit };
    if (!num) return { ...base, used: 0, remaining: limit, level: "empty", label: `0 / ${fmt(limit)}`, status: "Empty post.", fits: false, problems: [] };
    if (card.text.length > FIT_MAX_CHARS || workWeight(card.text) > FIT_MAX_WORK) {
      return { ...base, used: 0, remaining: limit, level: "heavy", label: `? / ${fmt(limit)}`, status: "Too long, or too many dots with no spaces, to count here. Shorten this post.", fits: false, problems: [] };
    }
    const s = counterState(platform, postText(cards, i, numbered));
    // The splitter fills each post on purpose, so "close to the limit" would be a false alarm here: a post that fits is just "Fits".
    const level = s.level === "near" ? "ok" : s.level;
    return { ...base, used: s.used, remaining: s.remaining, level, label: s.label, status: statusWords(level, s.remaining), fits: s.ok, problems: plainProblems(s.problems) };
  });
}

const list = (nums: number[]) => (nums.length === 1 ? `${nums[0]}` : `${nums.slice(0, -1).join(", ")} and ${nums[nums.length - 1]}`);

/** One sentence about the whole thread. */
export function threadSummary(state: Pick<ThreadState, "cards" | "platform" | "numbered">): string {
  if (state.cards.length === 0) return "";
  const counts = countCards(state);
  const name = nameOf(state.platform);
  const over = counts.flatMap((c, i) => (c.level === "over" || c.level === "heavy" ? [i + 1] : []));
  const blocked = counts.flatMap((c, i) => (c.level === "blocked" ? [i + 1] : []));
  const empty = counts.flatMap((c, i) => (c.level === "empty" ? [i + 1] : []));
  const parts: string[] = [];
  if (over.length) parts.push(`${over.length === 1 ? "Post" : "Posts"} ${list(over)} ${over.length === 1 ? "is" : "are"} over the ${name} limit.`);
  if (blocked.length) parts.push(`${blocked.length === 1 ? "Post" : "Posts"} ${list(blocked)} cannot be posted as ${blocked.length === 1 ? "it is" : "they are"}.`);
  if (empty.length) parts.push(`${empty.length === 1 ? "Post" : "Posts"} ${list(empty)} ${empty.length === 1 ? "is" : "are"} empty and will not be copied.`);
  if (parts.length) return parts.join(" ");
  return counts.length === 1 ? `The post fits ${name}.` : `All ${counts.length} posts fit ${name}.`;
}

/** What "Copy all" puts on the clipboard: the non-empty posts, numbered if numbering is on, one blank line between them. */
export function copyAllText(state: Pick<ThreadState, "cards" | "numbered">): string {
  return state.cards.map((_, i) => postText(state.cards, i, state.numbered)).filter((t) => t !== "").join("\n\n");
}

// ---------- cutting by hand ----------

const MENTION = /(^|[^\p{L}\p{N}_@])(@[\p{L}\p{N}_][\p{L}\p{N}_.-]*)/gu;
const inside = (at: number, a: number, b: number) => a < at && at < b;

/**
 * Email addresses (letters, digits and . _ % + - before the @, a dotted domain after it), as the app's splitter protects them. Walks out from
 * each "@" so the cost grows with the length of the text, not its square. (The app keeps its own copy private in fit.ts; if it is ever exported,
 * use that one: see the S-198 report.)
 */
function emailSpans(text: string): [number, number][] {
  const local = (c: string) => /^[A-Za-z0-9._%+-]$/.test(c);
  const label = (c: string) => /^[A-Za-z0-9-]$/.test(c);
  const out: [number, number][] = [];
  for (let at = text.indexOf("@"); at !== -1; at = text.indexOf("@", at + 1)) {
    let start = at;
    while (start > 0 && local(text[start - 1])) start--;
    if (start === at) continue;
    let end = at + 1;
    let labels = 0;
    for (;;) {
      let e = end;
      while (e < text.length && label(text[e])) e++;
      if (e === end) break;
      labels++;
      end = e;
      if (text[end] === "." && end + 1 < text.length && label(text[end + 1])) end++;
      else break;
    }
    if (labels >= 2) out.push([start, end]);
  }
  return out;
}

/** The stretch with no space in it that holds the gap at `at` (a link, name, tag or address never has a space inside), or null when the gap touches a space. */
function wordAround(text: string, at: number): { start: number; word: string } | null {
  const space = (c: string) => /\s/u.test(c);
  if (space(text[at - 1]) || space(text[at])) return null;
  let a = at;
  while (a > 0 && !space(text[a - 1])) a--;
  let b = at;
  while (b < text.length && !space(text[b])) b++;
  return { start: a, word: text.slice(a, b) };
}

/**
 * Why a post cannot be cut at `at` (a position in its text), or null if it can. A cut is never made inside a link, a name, a #tag, an email
 * address or one character. Links, names and tags are looked for the way X's library finds them AND the way Bluesky finds them (the app's
 * bluesky-facets), whichever platform is picked: the two disagree (non-ASCII paths, quotes, localhost, #tag-with-dash), and a cut that is fine
 * for one would break a link on the other. S-193 L1.
 */
export function cutRefusal(text: string, at: number): string | null {
  if (!Number.isInteger(at) || at <= 0 || at >= text.length || text.slice(0, at).trim() === "" || text.slice(at).trim() === "") {
    return "Put the cursor where the new post should start, with words on both sides.";
  }
  let pos = 0;
  let onEdge = false;
  for (const g of graphemes(text)) {
    if (pos === at) onEdge = true;
    pos += g.length;
    if (pos > at) break;
  }
  if (!onEdge && pos !== at) return "That is inside one character (an emoji, or a letter with an accent). Move the cursor.";
  for (const u of extractUrlsWithIndices(text)) if (inside(at, u.indices[0], u.indices[1])) return "That is inside a link. Put the cursor before or after it.";
  for (const h of extractHashtagsWithIndices(text)) if (inside(at, h.indices[0], h.indices[1])) return "That is inside a #tag. Put the cursor before or after it.";
  for (const m of text.matchAll(MENTION)) {
    const start = (m.index ?? 0) + m[1].length;
    if (inside(at, start, start + m[2].length)) return "That is inside a name (@...). Put the cursor before or after it.";
  }
  const w = wordAround(text, at);
  if (w) {
    for (const s of findSpans(w.word)) {
      if (!inside(at, w.start + s.start, w.start + s.end)) continue;
      return s.kind === "link" ? "That is inside a link. Put the cursor before or after it." : s.kind === "tag" ? "That is inside a #tag. Put the cursor before or after it." : "That is inside a name (@...). Put the cursor before or after it.";
    }
    for (const [a, b] of emailSpans(w.word)) if (inside(at, w.start + a, w.start + b)) return "That is inside an email address. Put the cursor before or after it.";
  }
  return null;
}

// ---------- the reducer (everything the page can do) ----------

function doSplit(state: ThreadState): ThreadState {
  const r = startThread(state.source, state.platform);
  const announce = r.refused ?? (r.cards.length > 1 ? `Split into ${r.cards.length} posts for ${nameOf(state.platform)}.` : (r.notes[0] ?? ""));
  return { ...state, cards: r.cards, nextId: r.cards.length + 1, splitFor: r.cards.length ? state.platform : null, notes: r.notes, refused: r.refused, edited: false, confirmReplace: false, announce };
}

const indexOf = (cards: Card[], id: number) => cards.findIndex((c) => c.id === id);

export function threadReducer(state: ThreadState, action: ThreadAction): ThreadState {
  switch (action.type) {
    case "source":
      return { ...state, source: action.text, confirmReplace: false };
    case "platform":
      return { ...state, platform: action.platform };
    case "numbered":
      return { ...state, numbered: action.on };
    case "split":
      if (state.cards.length > 0 && state.edited && !state.confirmReplace) return { ...state, confirmReplace: true, announce: "Splitting again replaces the posts you changed. Confirm or cancel." };
      return doSplit(state);
    case "confirm_split":
      return doSplit(state);
    case "cancel_split":
      return { ...state, confirmReplace: false, announce: "Kept your posts." };
    case "edit": {
      const i = indexOf(state.cards, action.id);
      if (i < 0 || state.cards[i].text === action.text) return state;
      const cards = state.cards.map((c) => (c.id === action.id ? { ...c, text: action.text, mid: false } : c));
      return { ...state, cards, edited: true, announce: "" };
    }
    case "merge": {
      const i = indexOf(state.cards, action.id);
      if (i < 0) return state;
      if (i === state.cards.length - 1) return { ...state, announce: "This is the last post: there is nothing after it to merge with." };
      const a = state.cards[i];
      const b = state.cards[i + 1];
      const text = !a.text.trim() ? b.text : !b.text.trim() ? a.text : a.text + (a.gap ?? " ") + b.text;
      const cards = [...state.cards.slice(0, i), { id: a.id, text, gap: b.gap, mid: false }, ...state.cards.slice(i + 2)];
      return { ...state, cards, edited: true, announce: `Posts ${i + 1} and ${i + 2} are now one post.` };
    }
    case "cut": {
      const i = indexOf(state.cards, action.id);
      if (i < 0) return state;
      const card = state.cards[i];
      const why = cutRefusal(card.text, action.at);
      if (why) return { ...state, announce: why };
      if (state.cards.length >= MAX_CARDS) return { ...state, announce: `That would be more than ${MAX_CARDS} posts.` };
      const left = card.text.slice(0, action.at);
      const right = card.text.slice(action.at);
      const leftText = left.replace(/\s+$/u, "");
      const rightText = right.replace(/^\s+/u, "");
      const gap = left.slice(leftText.length) + right.slice(0, right.length - rightText.length);
      const cards = [...state.cards.slice(0, i), { id: card.id, text: leftText, gap, mid: false }, { id: state.nextId, text: rightText, gap: card.gap, mid: false }, ...state.cards.slice(i + 1)];
      return { ...state, cards, nextId: state.nextId + 1, edited: true, announce: `Post ${i + 1} is now two posts.` };
    }
    case "move": {
      const i = indexOf(state.cards, action.id);
      if (i < 0) return state;
      const j = i + action.dir;
      if (j < 0) return { ...state, announce: "This is already the first post." };
      if (j >= state.cards.length) return { ...state, announce: "This is already the last post." };
      const cards = [...state.cards];
      [cards[i], cards[j]] = [cards[j], cards[i]];
      return { ...state, cards, edited: true, announce: `Post ${i + 1} moved ${action.dir < 0 ? "up" : "down"}. It is now post ${j + 1}.` };
    }
  }
}

// ---------- the status line ----------

/** The one sentence the live status line shows: the browser refusing to copy wins over what the last action did. "" = nothing to say (the page then shows no strip at all). */
export function statusLine(announce: string, copyFailed: boolean): string {
  return copyFailed ? "Your browser blocked copying. Select the text of a post and copy it by hand." : announce;
}
