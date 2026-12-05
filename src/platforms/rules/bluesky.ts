// Bluesky: 300 graphemes. Links count at their full length (no shortening).
// Source (read 5 Dec 2026): https://github.com/bluesky-social/atproto/blob/main/lexicons/app/bsky/feed/post.json
//   text: maxGraphemes 300 (and maxLength 3000 bytes, which 300 graphemes of normal text never reach).
import { EMPTY_PROBLEM, countGraphemes, finish, prepareText, type PlatformRules, type RuleResult } from "./common";

export const LIMIT = 300;

/** Graphemes of the text as posted (Intl.Segmenter). Also used by the publish path, so there is ONE counter. */
export function count(text: string): number {
  return countGraphemes(prepareText(text));
}

export function check(text: string): RuleResult {
  const prepared = prepareText(text);
  if (!prepared) return finish(0, LIMIT, [EMPTY_PROBLEM]);
  const used = countGraphemes(prepared);
  return finish(used, LIMIT, used > LIMIT ? [{ code: "too_long", severity: "error", message: `Bluesky allows ${LIMIT} characters per post. This one is ${used}.` }] : []);
}

export const rules: PlatformRules = { id: "bluesky", label: "Bluesky", limit: LIMIT, count, check };
