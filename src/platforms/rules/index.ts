// The one door to the platform rules. The browser composer and the server both call these,
// so a number on screen and the number the server checks can never disagree.
import { PLATFORM_IDS, type PlatformId, type PlatformRules, type RuleResult } from "./common";
import { rules as bluesky } from "./bluesky";
import { rules as linkedin } from "./linkedin";
import { rules as threads } from "./threads";
import { rules as x } from "./x";

export { PLATFORM_IDS, normalizeNewlines, prepareText } from "./common";
export type { PlatformId, PlatformRules, Problem, RuleResult, Severity } from "./common";

export const PLATFORM_RULES: Record<PlatformId, PlatformRules> = { bluesky, x, linkedin, threads };

export function isPlatformId(value: unknown): value is PlatformId {
  return typeof value === "string" && (PLATFORM_IDS as readonly string[]).includes(value);
}

/** Does `text` fit `platform`? Normalises line endings itself, so callers need not. */
export function checkText(platform: PlatformId, text: string): RuleResult {
  return PLATFORM_RULES[platform].check(text);
}

export function countText(platform: PlatformId, text: string): number {
  return PLATFORM_RULES[platform].count(text);
}

export { countGraphemes } from "./common";
export { xCost, xCostLines, X_PRICE } from "./cost";
export type { XCost } from "./cost";
export { linksIn, previewPieces, PREVIEW_MAX_CHARS } from "./preview";
export type { PreviewPiece } from "./preview";
