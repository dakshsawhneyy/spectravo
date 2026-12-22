// LinkedIn text: what we count, and what we send. Pure (no network, no database): one function in, one string out.
//
// LinkedIn reads `commentary` in its "little text" format: these 15 characters are reserved and show up wrongly (or cut the post off:
// a lone `(` was REPORTED to give 201 and a cut-off post) unless a backslash is put in front of them:
//     |  {  }  @  [  ]  (  )  <  >  #  \  *  _  ~
//
// WHAT A0 PROVED on the real LinkedIn (18 Dec 2026, work/builder/a0-facts.md; this file does exactly that and nothing cleverer):
//   * the fully escaped text is the default: all 15 characters, escaped by this rule, displayed correctly (test 29);
//   * a URL escaped the same way (backslashes before _ ~ ( )) shows NO backslashes and stays a complete, clickable link (F25),
//     so there is no "only parentheses" variant and no URL exception;
//   * hashtags are sent RAW (`#devlog #my_tag #coding`): all three became links (F24);
//   * the 3,000 limit is counted on the RAW text: 2,990 raw characters (4,202 after escaping) were accepted, whole (F25).
//     So length is checked on the text the person sees, never on the escaped text;
//   * emoji, CRLF, a trailing newline, `@name`, `C#` and a lone `(` all displayed correctly.
//
// What A0 did NOT prove stays conservative here (LA-05 in linkedin-facts.ts): a `#` is left raw ONLY when it starts a word and the word
// starts with a letter and does not end with `_`. `#123`, `#_x`, `#tag_` and a `#` after a bracket are escaped (plain text, never a link):
// a hashtag that is not linked is a small loss, an unproven raw `#` is a risk nobody has looked at.
//
// `@name` is always escaped: a mention needs a member URN we do not have, so `@name` is plain text (A0: displayed correctly).
import { count as countRaw, LIMIT } from "@/platforms/rules/linkedin";
import { prepareText } from "@/platforms/rules/common";

export const LINKEDIN_LIMIT = LIMIT;

/** The 15 reserved characters of the little text format (the same list the composer uses, written out here so the golden test can pin it). */
export const LITTLE_RESERVED = ["|", "{", "}", "@", "[", "]", "(", ")", "<", ">", "#", "\\", "*", "_", "~"] as const;

const RESERVED_RE = /[|{}@[\]()<>#\\*_~]/g;
const escapeAll = (s: string) => s.replace(RESERVED_RE, (m) => `\\${m}`);

// A hashtag candidate: start of text or whitespace, then `#`, then a run of letters, digits and underscores.
const HASHTAG_RE = /(^|\s)#([\p{L}\p{N}_]+)|[|{}@[\]()<>#\\*_~]/gu;

/** A0 proved `#devlog`, `#my_tag`, `#coding`. Everything else about a tag is unproven, so only the proven shape stays raw (see the header). */
function isProvenHashtag(tag: string): boolean {
  return /^\p{L}/u.test(tag) && !tag.endsWith("_");
}

/** Put a backslash before every reserved character, except the `#` of a proven hashtag. The input is used as it is (call prepareText first). */
export function toLittle(text: string): string {
  return text.replace(HASHTAG_RE, (match: string, pre: string | undefined, tag: string | undefined) => {
    if (tag === undefined) return `\\${match}`; // a single reserved character
    return isProvenHashtag(tag) ? `${pre}#${tag}` : `${pre}${escapeAll(`#${tag}`)}`;
  });
}

/** The inverse of toLittle: what a reader of the little text sees. Only for the round-trip test and previews. */
export function fromLittle(escaped: string): string {
  return escaped.replace(/\\([|{}@[\]()<>#\\*_~])/g, "$1");
}

export type LinkedInTextCheck =
  | { ok: true; /** what the person sees, normalised (LF, trimmed): this is what is counted */ text: string; /** what goes in `commentary` */ sent: string; used: number }
  | { ok: false; code: "empty" | "too_long"; used: number };

/**
 * The ONE check before a LinkedIn post leaves this machine. Counted on the RAW prepared text (A0 / F25), never on the escaped text:
 * the escaped length may be longer than 3,000 and LinkedIn still accepts it. A refusal here is proof that nothing was sent.
 */
export function prepareLinkedInText(body: string): LinkedInTextCheck {
  const text = prepareText(body);
  if (text === "") return { ok: false, code: "empty", used: 0 };
  const used = countRaw(text);
  if (used > LINKEDIN_LIMIT) return { ok: false, code: "too_long", used };
  return { ok: true, text, sent: toLittle(text), used };
}
