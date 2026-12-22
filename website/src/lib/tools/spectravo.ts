// The one honest line each tool page ends with, and the status sentence under it.
// The status sentence is built from the site's own "what works today" list (lib/site.ts), so it can never say more than the front page does.
//
// Rule (S-193 F3): the line says what Spectravo does TODAY, per page. It used to be one shared sentence ("does this for you, from one calendar")
// that on the thread splitter promised posting a thread (the composer says "Spectravo cannot post a thread yet") and a calendar (planned).
import { PLATFORMS } from "~/lib/site";
import claims from "./not-true-yet.json";
import type { ToolPage } from "./pages";

/**
 * Words the tool pages must NOT say until the app can really do it (not-true-yet.json, which scripts/check-export.mjs reads too). When one
 * becomes true, delete its row there (and rewrite the page line on purpose).
 */
export const NOT_TRUE_YET: readonly { phrase: string; why: string }[] = claims.claims;

const squash = (s: string) => s.toLowerCase().replace(/\s+/g, " ");

/** The phrases from NOT_TRUE_YET that `text` contains (any case, any spacing). */
export function claimsNotTrueYet(text: string): string[] {
  const flat = squash(text);
  return NOT_TRUE_YET.filter((c) => flat.includes(c.phrase)).map((c) => c.phrase);
}

/** The line under each tool page. What the composer in the app's code does today; the status sentence below says it is not released yet. */
export const SPECTRAVO_LINES: Record<ToolPage["slug"], string> = {
  "character-counter": "Spectravo's composer shows a count for every platform as you write.",
  "thread-splitter": "Spectravo's composer can split a long post into a thread for you to copy. It cannot post a thread yet.",
};

export const spectravoLine = (slug: ToolPage["slug"]): string => SPECTRAVO_LINES[slug];

const list = (names: string[]) => (names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

/** "Not released yet. Bluesky works today; X and LinkedIn are in progress." (from PLATFORMS in lib/site.ts) */
export function spectravoStatus(): string {
  const live = PLATFORMS.filter((p) => p.state === "live").map((p) => p.name);
  const wip = PLATFORMS.filter((p) => p.state === "wip").map((p) => p.name);
  const parts: string[] = [];
  if (live.length) parts.push(`${list(live)} ${live.length === 1 ? "works" : "work"} today`);
  if (wip.length) parts.push(`${list(wip)} ${wip.length === 1 ? "is" : "are"} in progress`);
  return `Not released yet. ${parts.join("; ")}.`;
}
