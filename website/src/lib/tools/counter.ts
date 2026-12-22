// Tool 1: what the counter page shows for a piece of text. PURE (no React, no browser, no network): the page is a thin layer on top.
//
// ONE source of truth: every number comes from the app's own rules (../src/platforms/rules, the same code the composer and the
// server use). This file counts nothing itself; it only chooses what to show and the plain words for it. counter.test.ts checks
// the numbers against the app and against the S-030 reference counts, and checks that no second counter appears here.
import { PLATFORM_RULES, checkText, prepareText, type PlatformId, type Problem } from "@/platforms/rules";
import { BYTE_LIMIT, byteCount } from "@/platforms/rules/bluesky";
import { counterState, type CounterLevel } from "@/platforms/rules/counter";
import { FIT_MAX_CHARS, FIT_MAX_WORK, workWeight } from "@/platforms/rules/fit";
import { MAX_UNIQUE_LINKS, uniqueLinks } from "@/platforms/rules/threads";
import { extractUrlsWithIndices } from "@/platforms/rules/twitter";
import { PLATFORM_COPY } from "./copy";

/** The platforms the counter page shows, in this order. */
export const TOOL_PLATFORMS = ["x", "bluesky", "threads", "linkedin"] as const satisfies readonly PlatformId[];
export type ToolPlatform = (typeof TOOL_PLATFORMS)[number];

/** How much text the box takes: the app's own work limit (a bigger paste is refused, so the page never freezes). */
export const MAX_CHARS = FIT_MAX_CHARS;
const fmt = (n: number) => n.toLocaleString("en-US");

export type CounterRow = {
  platform: ToolPlatform;
  name: string;
  used: number;
  limit: number;
  /** limit - used; negative when over */
  remaining: number;
  level: CounterLevel;
  /** "123 / 280" */
  label: string;
  /** true when the app would accept this text on this platform */
  fits: boolean;
  /** one plain sentence: "Fits. 157 left." / "Over by 12." */
  status: string;
  /** short extra lines (links seen, bytes, length once backslashes are added) */
  extra: string[];
  /** what is wrong or worth knowing, in the app's own words */
  problems: Problem[];
};

export type CountResult = { status: "ok" | "empty"; message?: undefined; rows: CounterRow[] } | { status: "refused"; message: string; rows: [] };

/**
 * The app's own problem sentences are written for its composer; a couple of words in them need saying plainly on a public page ("CJK").
 * Only the words change here, never a number or a verdict.
 */
export function plainWords(message: string): string {
  return message.replace(/\bCJK\b/g, "Chinese, Japanese and Korean characters");
}

export const plainProblems = (problems: Problem[]): Problem[] => problems.map((p) => ({ ...p, message: plainWords(p.message) }));

export function statusWords(level: CounterLevel, remaining: number): string {
  switch (level) {
    case "empty":
      return "Nothing yet.";
    case "ok":
      return `Fits. ${fmt(remaining)} left.`;
    case "near":
      return remaining === 0 ? "Fits. 0 left." : `Close to the limit: ${fmt(remaining)} left.`;
    case "over":
      return `Over by ${fmt(-remaining)}.`;
    case "blocked":
      return "Not allowed as it is: see below.";
  }
}

function extraLines(platform: ToolPlatform, text: string, escapedUsed: number | undefined, used: number): string[] {
  const out: string[] = [];
  if (platform === "x") {
    const n = extractUrlsWithIndices(prepareText(text)).length;
    if (n > 0) out.push(`${n} ${n === 1 ? "link" : "links"}, each counted as 23.`);
  } else if (platform === "bluesky") {
    out.push(`${fmt(byteCount(text))} of ${fmt(BYTE_LIMIT)} bytes.`);
  } else if (platform === "threads") {
    const n = uniqueLinks(text).length;
    if (n > 0) out.push(`${n} of ${MAX_UNIQUE_LINKS} different links.`);
  } else if (platform === "linkedin" && escapedUsed !== undefined && escapedUsed !== used) {
    out.push(`${fmt(escapedUsed)} once backslashes are added before special characters (see below).`);
  }
  return out;
}

/** The counts for every platform. A text the page cannot count safely is refused with a sentence, never silently miscounted. */
export function countAll(text: string): CountResult {
  if (text.length > MAX_CHARS) return { status: "refused", message: `This box takes up to ${fmt(MAX_CHARS)} characters. Paste a shorter text.`, rows: [] };
  if (workWeight(text) > FIT_MAX_WORK) {
    return { status: "refused", message: "This text has a very long stretch with no spaces and many dots in it, which this page cannot count safely. Add spaces or shorten it.", rows: [] };
  }
  const rows = TOOL_PLATFORMS.map((platform): CounterRow => {
    const s = counterState(platform, text);
    const rule = PLATFORM_RULES[platform];
    const problems = plainProblems(s.problems.filter((p) => p.code !== "empty"));
    return {
      platform,
      name: PLATFORM_COPY[platform].name,
      used: s.used,
      limit: rule.limit,
      remaining: s.remaining,
      level: s.level,
      label: s.label,
      fits: s.ok,
      status: statusWords(s.level, s.remaining),
      extra: s.level === "empty" ? [] : extraLines(platform, text, platform === "linkedin" ? checkText("linkedin", text).escapedUsed : undefined, s.used),
      problems,
    };
  });
  return { status: rows.every((r) => r.level === "empty") ? "empty" : "ok", rows };
}


/** One sentence for a screen reader (and the page): which platforms the text does not fit, or that it fits all of them. "" when there is nothing yet. */
export function fitSummary(result: CountResult): string {
  if (result.status === "refused") return result.message;
  if (result.status === "empty") return "";
  const bad = result.rows.filter((r) => !r.fits);
  if (bad.length === 0) return "Fits all four platforms.";
  const words = bad.map((r) => (r.remaining < 0 ? `${r.name} by ${fmt(-r.remaining)}` : `${r.name} (not allowed as it is)`));
  return `Does not fit: ${words.join(", ")}.`;
}
