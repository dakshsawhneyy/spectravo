// X: 280 "weighted" characters, counted by X's own library (twitter-text, parseTweet).
// Source (read 5 Dec 2026): https://docs.x.com/fundamentals/counting-characters
//   emoji = 2, CJK = 2, every URL = 23 whatever its length, text is NFC-normalised first.
// twitter-text 3.1.0 is from 2020. Newer emoji it does not know are counted as separate emoji,
// which OVER-counts: the safe direction (we may warn early, never let an over-long post through).
// Premium long posts: not in v1 (UNVERIFIED).
import { hasInvalidCharacters, parseTweet } from "twitter-text";
import { EMPTY_PROBLEM, finish, prepareText, type PlatformRules, type RuleResult } from "./common";

export const LIMIT = 280;

export function count(text: string): number {
  const prepared = prepareText(text);
  return prepared ? parseTweet(prepared).weightedLength : 0;
}

export function check(text: string): RuleResult {
  const prepared = prepareText(text);
  if (!prepared) return finish(0, LIMIT, [EMPTY_PROBLEM]);
  const used = parseTweet(prepared).weightedLength;
  const problems = [];
  if (used > LIMIT) {
    problems.push({ code: "too_long", severity: "error" as const, message: `X allows ${LIMIT} characters per post (emoji and CJK count 2, every link counts 23). This one is ${used}.` });
  }
  if (hasInvalidCharacters(prepared)) {
    problems.push({ code: "invalid_characters", severity: "error" as const, message: "X refuses this text: it contains a character X does not allow." });
  }
  return finish(used, LIMIT, problems);
}

export const rules: PlatformRules = { id: "x", label: "X", limit: LIMIT, count, check };
