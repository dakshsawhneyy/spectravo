// Bluesky "facets" (M4 slice S4b): what makes a link, an @mention and a #tag clickable in a Bluesky post.
//
// A Bluesky post is the text plus a list of facets. A facet says "the bytes from A to B of the text are a link to this address". The numbers
// are positions in the UTF-8 bytes of the text, NOT in JavaScript's string (which counts UTF-16 pieces): one emoji is 2 pieces in a string
// and 4 bytes, one Chinese character is 1 piece and 3 bytes. Getting that wrong gives a link that starts in the wrong place, or none.
// Source (read 10 Dec 2026): https://docs.bsky.app/docs/advanced-guides/post-richtext  ("Bluesky uses UTF-8 code units to index facets",
// ranges start inclusive and end exclusive, three kinds: #link has `uri`, #mention has `did`, #tag has `tag` without the leading #,
// "facets can not overlap").
//
// This file is PURE (no network, no clock, no imports except its siblings), so the composer's preview and the worker's publish call the same
// function: what the preview says is clickable is exactly what is sent. The one thing it cannot know is an @mention's account number (the
// "did"): that needs Bluesky to look the handle up, which the provider does when the post goes out (providers/bluesky.ts). A mention that
// cannot be looked up stays plain text; it never stops a post.
//
// Not the official library on purpose: the repo has no @atproto dependency and the rules here are small. The rules follow the docs' own
// description and the official parser's behaviour (links: web addresses with or without https://, trailing punctuation and an unmatched ")"
// are not part of the link; tags: after a space or at the start, trailing punctuation dropped, not only digits, at most 64 characters; and at most 640 bytes, a limit the official parser misses and Bluesky refuses the whole post for).
import { prepareText, countGraphemes, utf8ByteLength } from "./common";
import { extractUrlsWithIndices } from "./twitter";

export const FACET_LINK = "app.bsky.richtext.facet#link";
export const FACET_MENTION = "app.bsky.richtext.facet#mention";
export const FACET_TAG = "app.bsky.richtext.facet#tag";

export type FacetFeature =
  | { $type: typeof FACET_LINK; uri: string }
  | { $type: typeof FACET_MENTION; did: string }
  | { $type: typeof FACET_TAG; tag: string };

/** One facet as it is written into the record. */
export type Facet = { index: { byteStart: number; byteEnd: number }; features: FacetFeature[] };

/** A stretch of the text (positions in the JavaScript string, UTF-16) that is a link, a mention or a tag. */
export type Span =
  | { kind: "link"; start: number; end: number; uri: string }
  | { kind: "mention"; start: number; end: number; handle: string }
  | { kind: "tag"; start: number; end: number; tag: string };

/** The post text is at most 3,000 bytes, and a UTF-16 string is never longer than its bytes: past this the post is refused anyway, so no work is done. */
export const FACET_MAX_CHARS = 3000;
/** At most this many different @handles are looked up for one post (each lookup is a network call when the post goes out). */
export const MAX_MENTION_LOOKUPS = 8;
/** Lexicon (app.bsky.richtext.facet#tag): a tag is at most 64 characters (graphemes) AND at most 640 UTF-8 BYTES. Both apply: 64 graphemes can be far more than 640 bytes. */
const TAG_MAX_GRAPHEMES = 64;
const TAG_MAX_BYTES = 640;

/** A lone half of an emoji (a broken string). Its UTF-8 form is not defined, so offsets into it would mean nothing: such a text gets no facets. */
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

// ---- finding the spans -----------------------------------------------------------------------------------------------------------

/** @alice.bsky.social : after the start, a space or "(" ; letters, digits, dots, hyphens ; ends on a word edge (a final dot is not part of it). */
const MENTION = /(^|\s|\()(@)([a-zA-Z0-9.-]+)(\b)/g;
/** a handle is labels joined by dots: at least two labels, each starting and ending with a letter or digit, at most 253 characters. */
const HANDLE = /^(?=.{3,253}$)[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
/** the characters that may not sit inside a tag: invisible joiners and the soft hyphen (a tag with one would not match the tag it looks like) */
const INVISIBLE = /[\u00AD\u2060\u200A\u200B\u200C\u200D\u20E2\uFE0F]/;
const TRAILING_PUNCT = /\p{P}+$/u;
const DIGITS_ONLY = /^\p{Nd}+$/u;


/** What a link never ends with: closing punctuation of any script (a link is followed by it, it does not end with it), and emoji or joiners stuck to the end. */
const LINK_TAIL = /(?:[.,;:!?'"‘’“”«»…‹›。、，．！？；：」』）】》〉｣]|\p{Extended_Pictographic}|\uFE0F|\u200D)+$/u;
const CLOSERS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

/**
 * Cut what does not belong to a link off its end (compared with the official parser's behaviour, see the oracle run in the report): closing
 * punctuation (the Chinese/Japanese kind too), an emoji stuck to the address, and a ")" "]" "}" that has no opening partner INSIDE the link
 * ("(see https://a.co/x)" loses its ")"; "https://en.wikipedia.org/wiki/Foo_(bar)" keeps its own pair).
 */
function trimLink(raw: string): string {
  let s = raw;
  for (;;) {
    const before = s;
    s = s.replace(LINK_TAIL, "");
    const last = s.charAt(s.length - 1);
    const open = CLOSERS[last];
    if (open && s.split(last).length - 1 > s.split(open).length - 1) s = s.slice(0, -1);
    if (s === before) return s;
  }
}

/**
 * A web address in a post: written with http:// or https:// and then everything up to the next space (so Wikipedia pages in Japanese keep their Japanese),
 * or a bare domain (name.name with a real ending such as .com or .dev) with an optional path, query or #part. It starts the text or follows a space or an
 * opening bracket or quote. This is the shape Bluesky's own app and the official parser use, which is what a person expects to be clickable.
 */
const LINK = /(^|[\s(["'“‘«{（「『【《])((?:https?:\/\/[^\s/?#]\S*)|(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?![\p{L}\p{N}@_+-])(?:[/?#]\S*)?))/giu;

/** Is this bare domain a real one? twitter-text knows the list of real endings: the whole domain must be one address for it. */
function isRealDomain(host: string): boolean {
  const hit = extractUrlsWithIndices(host)[0];
  return !!hit && hit.indices[0] === 0 && hit.indices[1] === host.length;
}

function isHttp(uri: string): boolean {
  try {
    const u = new URL(uri);
    return (u.protocol === "http:" || u.protocol === "https:") && u.hostname.length > 0;
  } catch {
    return false;
  }
}

/**
 * Every link, mention and tag in `text` (which must already be `prepareText`d: it is the string that is sent). Sorted, never overlapping:
 * where two overlap (an "(@name.x" inside an address) the one that starts first wins.
 */
export function findSpans(text: string): Span[] {
  if (!text || text.length > FACET_MAX_CHARS || LONE_SURROGATE.test(text)) return [];
  const found: Span[] = [];

  for (const m of text.matchAll(LINK)) {
    const start = (m.index ?? 0) + m[1].length;
    const shown = trimLink(m[2]);
    if (!shown) continue;
    const proto = /^https?:\/\//i.test(shown);
    if (!proto) {
      const host = shown.split(/[/?#]/)[0];
      if (!isRealDomain(host)) continue; // "v1.2.3", "e.g.", "node.js": not a web address
    }
    const uri = proto ? shown : `https://${shown}`;
    if (!isHttp(uri) || uri.length > 2048) continue;
    found.push({ kind: "link", start, end: start + shown.length, uri });
  }

  for (const m of text.matchAll(MENTION)) {
    const handle = m[3];
    if (!HANDLE.test(handle)) continue; // "@2" or "@word": not a handle, so not even looked up
    const start = (m.index ?? 0) + m[1].length; // the "@"
    found.push({ kind: "mention", start, end: start + 1 + handle.length, handle: handle.toLowerCase() });
  }

  for (const m of text.matchAll(/(^|\s)([#＃])(\S+)/gu)) {
    const body = m[3].replace(TRAILING_PUNCT, "");
    if (!body || DIGITS_ONLY.test(body) || INVISIBLE.test(body) || countGraphemes(body) > TAG_MAX_GRAPHEMES || utf8ByteLength(body) > TAG_MAX_BYTES) continue;
    if (/^\p{P}+$/u.test(body)) continue;
    const start = (m.index ?? 0) + m[1].length;
    found.push({ kind: "tag", start, end: start + m[2].length + body.length, tag: body });
  }

  // Two spans can never start at the same place (a link starts with a letter or digit, a mention with "@", a tag with "#"), so sorting by start is enough.
  found.sort((a, b) => a.start - b.start);
  const out: Span[] = [];
  let at = 0;
  for (const s of found) {
    if (s.start < at) continue; // overlaps the one before: dropped, never both
    out.push(s);
    at = s.end;
  }
  return out;
}

/** The @handles that would need a lookup (lowercase, no @, no repeats, at most MAX_MENTION_LOOKUPS), in the order they appear. */
export function mentionHandles(spans: Span[]): string[] {
  const seen: string[] = [];
  for (const s of spans) if (s.kind === "mention" && !seen.includes(s.handle) && seen.length < MAX_MENTION_LOOKUPS) seen.push(s.handle);
  return seen;
}

// ---- bytes -----------------------------------------------------------------------------------------------------------------------

/** For every position in the JavaScript string, how many UTF-8 bytes come before it. (Index n = the whole text.) Both halves of an emoji map to the same byte. */
export function byteOffsets(text: string): number[] {
  const at = new Array<number>(text.length + 1);
  let bytes = 0;
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!;
    const units = cp > 0xffff ? 2 : 1;
    const size = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    for (let k = 0; k < units; k++) at[i + k] = bytes;
    bytes += size;
    i += units;
  }
  at[text.length] = bytes;
  return at;
}

/**
 * The facets of `text` (already `prepareText`d). `dids` = the account numbers of the @handles that could be looked up (lowercase handle ->
 * did). A mention with no entry is left as plain text. Returns [] when there is nothing to make clickable.
 */
export function buildFacets(text: string, dids: ReadonlyMap<string, string> = new Map()): Facet[] {
  const spans = findSpans(text);
  if (spans.length === 0) return [];
  const at = byteOffsets(text);
  const out: Facet[] = [];
  for (const s of spans) {
    let feature: FacetFeature;
    if (s.kind === "link") feature = { $type: FACET_LINK, uri: s.uri };
    else if (s.kind === "tag") feature = { $type: FACET_TAG, tag: s.tag };
    else {
      const did = dids.get(s.handle);
      if (!did) continue;
      feature = { $type: FACET_MENTION, did };
    }
    out.push({ index: { byteStart: at[s.start], byteEnd: at[s.end] }, features: [feature] });
  }
  return out;
}

/**
 * The links and tags of the post as it is sent (positions in the text). NOTE: no screen calls this yet (previewPieces, its only caller, is used by
 * tests only), so the preview shows Bluesky text plain; what the screen does show is the note under the Bluesky editor. A mention is left out:
 * whether it is clickable depends on Bluesky knowing the account.
 */
export function previewRanges(text: string): Array<{ start: number; end: number; kind: "link" | "tag" }> {
  const out: Array<{ start: number; end: number; kind: "link" | "tag" }> = [];
  for (const s of findSpans(prepareText(text))) if (s.kind !== "mention") out.push({ start: s.start, end: s.end, kind: s.kind });
  return out;
}
