// LinkedIn: 3,000 characters (code points).
// 3,000 is VERIFIED on the UGC post page only (https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/ugc-post-api);
// the Posts API page names no number (UNVERIFIED there).
//
// The Posts API reads the text in the "little" format, where these 15 characters are reserved and
// need a backslash in front of them to be plain text:   | { } @ [ ] ( ) < > # \ * _ ~
// (https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/little-text-format)
// The docs do not say whether 3,000 applies before or after escaping. So `used` is the text as
// the user sees it, `escapedUsed` is the length once escaped, and we only WARN when escaping could
// push it over: we block nothing we cannot prove.
// Note: escaping "#" makes a hashtag plain text, so the M5 provider must emit hashtags on purpose.
import { EMPTY_PROBLEM, countCodePoints, finish, prepareText, type PlatformRules, type RuleResult } from "./common";

export const LIMIT = 3000;

export const RESERVED_CHARACTERS = ["|", "{", "}", "@", "[", "]", "(", ")", "<", ">", "#", "\\", "*", "_", "~"] as const;
const RESERVED = new Set<string>(RESERVED_CHARACTERS);

export function count(text: string): number {
  return countCodePoints(prepareText(text));
}

/** Length after putting a backslash before every reserved character (what `little` would see). */
export function escapedCount(text: string): number {
  const prepared = prepareText(text);
  let n = 0;
  for (const ch of prepared) n += RESERVED.has(ch) ? 2 : 1;
  return n;
}

export function check(text: string): RuleResult {
  const prepared = prepareText(text);
  if (!prepared) return finish(0, LIMIT, [EMPTY_PROBLEM]);
  const used = countCodePoints(prepared);
  const escapedUsed = escapedCount(prepared);
  const problems = [];
  if (used > LIMIT) {
    problems.push({ code: "too_long", severity: "error" as const, message: `LinkedIn allows ${LIMIT} characters per post. This one is ${used}.` });
  } else if (escapedUsed > LIMIT) {
    problems.push({
      code: "escaped_may_exceed",
      severity: "warning" as const,
      message: `About ${escapedUsed} characters after escaping special characters (| { } @ [ ] ( ) < > # \\ * _ ~). LinkedIn may refuse this; shorten it to be safe.`,
    });
  }
  return finish(used, LIMIT, problems, { escapedUsed });
}

export const rules: PlatformRules = { id: "linkedin", label: "LinkedIn", limit: LIMIT, count, check };
