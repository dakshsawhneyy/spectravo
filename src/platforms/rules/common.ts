// Shared building blocks for the per-platform text rules (M4, slice S1).
//
// HARD RULE (design N6): everything in src/platforms/rules/ imports ONLY other files in this
// folder and the `twitter-text` package. No "@/lib/*", no "@/db/*", no Node modules, no network.
// Why: the browser composer and the server (and later the free tool pages, which build from
// these files) must give the SAME answer, and a rules file that pulls in the database or an HTTP
// client would drag it into a browser bundle. rules-purity.test.ts enforces this.

export const PLATFORM_IDS = ["bluesky", "x", "linkedin", "threads"] as const;
export type PlatformId = (typeof PLATFORM_IDS)[number];

export type Severity = "error" | "warning";

export type Problem = {
  /** A short machine word ("too_long", "empty", ...). The UI picks wording from it; tests assert on it. */
  code: string;
  /** "error" blocks scheduling this tab. "warning" is shown but never blocks. */
  severity: Severity;
  message: string;
};

export type RuleResult = {
  /** True when there is text and no problem has severity "error". */
  ok: boolean;
  /** How much of the limit the text uses, counted the way THIS platform counts. */
  used: number;
  limit: number;
  problems: Problem[];
  /** LinkedIn only: the length once reserved characters are backslash-escaped (see linkedin.ts). */
  escapedUsed?: number;
};

/** What every platform file exports (the registry in index.ts relies on this shape). */
export type PlatformRules = {
  id: PlatformId;
  label: string;
  limit: number;
  /** The platform's own length of `text` (after prepareText). */
  count: (text: string) => number;
  check: (text: string) => RuleResult;
};

/**
 * Line endings: Windows browsers and form posts send CRLF, a lone CR is rare but exists.
 * Everything becomes "\n" BEFORE counting, in the browser and on the server, so the same text
 * can never count differently depending on who counted it.
 */
export function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

/**
 * The text exactly as it would be posted: LF line endings, no leading/trailing whitespace.
 *
 * ONE NORMALISATION (S-051, review R2): drafts store the body UNTRIMMED (autosave must not eat the
 * trailing newline a person is typing), the counter counts prepareText(body), and EVERY publish path
 * (moveToScheduled, which every schedule / Post now / Schedule again goes through, and every provider) must check and send prepareText(body).
 * That way "OK" in the composer always means the provider accepts exactly that string. A new provider
 * (X, LinkedIn, Threads in M5) must do the same; never count or send the raw stored body.
 */
export function prepareText(text: string): string {
  return normalizeNewlines(text).trim();
}

type SegmenterCtor = new (locale?: string, options?: object) => { segment(s: string): Iterable<{ segment: string }> };

let segmenter: InstanceType<SegmenterCtor> | null | undefined;
function getSegmenter() {
  if (segmenter === undefined) {
    const Ctor = (Intl as unknown as { Segmenter?: SegmenterCtor }).Segmenter;
    segmenter = Ctor ? new Ctor(undefined, { granularity: "grapheme" }) : null;
  }
  return segmenter;
}

/** What a person sees as one character (a family emoji is ONE grapheme made of 7 code points). */
export function graphemes(text: string): string[] {
  const s = getSegmenter();
  if (!s) return Array.from(text); // very old runtime: code points are the closest honest fallback
  const out: string[] = [];
  for (const part of s.segment(text)) out.push(part.segment);
  return out;
}

export function countGraphemes(text: string): number {
  const s = getSegmenter();
  if (!s) return Array.from(text).length;
  let n = 0;
  for (const part of s.segment(text)) {
    void part;
    n += 1;
  }
  return n;
}

export function countCodePoints(text: string): number {
  let n = 0;
  for (const ch of text) {
    void ch;
    n += 1;
  }
  return n;
}

export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    bytes += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
  }
  return bytes;
}

export const EMPTY_PROBLEM: Problem = { code: "empty", severity: "error", message: "Write something first." };

/** `ok` is derived in ONE place so no platform can forget a blocking problem. */
export function finish(used: number, limit: number, problems: Problem[], extra: { escapedUsed?: number } = {}): RuleResult {
  return { ok: !problems.some((p) => p.severity === "error"), used, limit, problems, ...extra };
}
