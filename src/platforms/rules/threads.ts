// Threads: 500 characters, where an emoji counts as the number of bytes it takes in UTF-8;
// at most 5 unique links; only ONE topic tag (the first valid #tag); the first link becomes the preview.
// Source (read 5 Dec 2026, "Updated Oct 30, 2026"): https://developers.facebook.com/documentation/threads/posts
// How ZWJ emoji sequences count is NOT stated (UNVERIFIED). We count one whole emoji sequence (a
// grapheme) as its UTF-8 byte length, which is the largest sensible reading: it can over-count, never under-count.
import { extractHashtags, extractUrlsWithIndices } from "twitter-text";
import { EMPTY_PROBLEM, finish, graphemes, prepareText, utf8ByteLength, type PlatformRules, type RuleResult } from "./common";

export const LIMIT = 500;
export const MAX_UNIQUE_LINKS = 5;

// Emoji, flags (regional indicators) and keycaps. Plain digits and "#" are NOT emoji here.
const EMOJI_GRAPHEME = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u;

export function count(text: string): number {
  let n = 0;
  for (const g of graphemes(prepareText(text))) n += EMOJI_GRAPHEME.test(g) ? utf8ByteLength(g) : 1;
  return n;
}

/** Distinct links in the text, in order of first appearance (compared case-insensitively). */
export function uniqueLinks(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const u of extractUrlsWithIndices(prepareText(text))) {
    const key = u.url.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(u.url);
    }
  }
  return out;
}

export function check(text: string): RuleResult {
  const prepared = prepareText(text);
  if (!prepared) return finish(0, LIMIT, [EMPTY_PROBLEM]);
  const used = count(prepared);
  const problems = [];
  if (used > LIMIT) {
    problems.push({ code: "too_long", severity: "error" as const, message: `Threads allows ${LIMIT} characters per post (an emoji counts as its bytes). This one is ${used}.` });
  }
  const links = uniqueLinks(prepared);
  if (links.length > MAX_UNIQUE_LINKS) {
    problems.push({ code: "too_many_links", severity: "error" as const, message: `Threads allows ${MAX_UNIQUE_LINKS} different links per post. This one has ${links.length}.` });
  }
  const tags = [...new Set(extractHashtags(prepared).map((t) => t.toLowerCase()))];
  if (tags.length > 1) {
    problems.push({
      code: "extra_tags",
      severity: "warning" as const,
      message: `Threads uses only one topic tag (#${tags[0]}). The other ${tags.length - 1} stay as plain text.`,
    });
  }
  return finish(used, LIMIT, problems);
}

export const rules: PlatformRules = { id: "threads", label: "Threads", limit: LIMIT, count, check };
