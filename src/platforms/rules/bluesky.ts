// Bluesky: 300 graphemes AND 3,000 UTF-8 bytes. Links count at their full length (no shortening).
// Source (read 5 Dec 2026): https://github.com/bluesky-social/atproto/blob/main/lexicons/app/bsky/feed/post.json
//   text: maxGraphemes 300 and maxLength 3000. The Lexicon spec says a string's maxLength is in UTF-8 BYTES
//   (https://atproto.com/specs/lexicon, "string"). Latin text never gets near it, but Devanagari does:
//   one conjunct (क्षि) is 1 grapheme and 12 bytes, so 300 of them are 3,600 bytes and the PDS refuses the
//   post. A ZWJ family emoji is 25 bytes, so 150 of them are 3,750 bytes. Both limits are checked here, once.
import { EMPTY_PROBLEM, countGraphemes, finish, prepareText, utf8ByteLength, type PlatformRules, type Problem, type RuleResult } from "./common";

export const LIMIT = 300;
/** Lexicon `maxLength` for the post text, in UTF-8 bytes. */
export const BYTE_LIMIT = 3000;

/** UTF-8 bytes of the text as posted. */
export function byteCount(text: string): number {
  return utf8ByteLength(prepareText(text));
}

/** Graphemes of the text as posted (Intl.Segmenter). Also used by the publish path, so there is ONE counter. */
export function count(text: string): number {
  return countGraphemes(prepareText(text));
}

export function check(text: string): RuleResult {
  const prepared = prepareText(text);
  if (!prepared) return finish(0, LIMIT, [EMPTY_PROBLEM]);
  const used = countGraphemes(prepared);
  const problems: Problem[] = [];
  if (used > LIMIT) {
    problems.push({ code: "too_long", severity: "error", message: `Bluesky allows ${LIMIT} characters per post. This one is ${used}.` });
  }
  const bytes = utf8ByteLength(prepared);
  if (bytes > BYTE_LIMIT) {
    problems.push({
      code: "too_long_bytes",
      severity: "error",
      message: `Bluesky limits a post to ${BYTE_LIMIT.toLocaleString("en-US")} bytes, and some scripts (Devanagari, emoji) use many bytes per character. This one is ${bytes.toLocaleString("en-US")} bytes. Shorten it.`,
    });
  }
  return finish(used, LIMIT, problems);
}

export const rules: PlatformRules = { id: "bluesky", label: "Bluesky", limit: LIMIT, count, check };
