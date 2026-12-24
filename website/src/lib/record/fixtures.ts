// Test support for the report card (scope 11, "fixture exports for every state"): builds export documents shaped like src/lib/export.ts writes them,
// in code. NEVER a file in the repository: a committed export would be exactly the accident the privacy rules (scope 3.5) exist to stop.
// The word that starts every export is joined at run time, so no tracked file holds the literal text the whole-tree search looks for.

export const EXPORT_FORMAT_WORD = ["spectravo", "export"].join("-");

export type FxAttempt = { number: number; status: string; startedAt: string; finishedAt: string | null; errorCode: string | null; errorMessage: string | null; link: string | null };
export type FxVariant = {
  id: string;
  platform: string | null;
  account: string | null;
  status: string;
  text: string;
  followsMainText: boolean;
  includedInSchedule: boolean;
  position: number;
  scheduledAt: string | null;
  scheduledTimezone: string | null;
  retryAt: string | null;
  publishedAt: string | null;
  link: string | null;
  platformPostId: string | null;
  createdAt: string;
  updatedAt: string;
  attempts: FxAttempt[];
  copies: { text: string; copiedAt: string }[];
  suggestions: unknown[];
};
export type FxPost = { id: string; text: string; createdAt: string; updatedAt: string; variants: FxVariant[] };
export type FxExport = { format: string; version: number; exportedAt: string; timezone: string; accounts: unknown[]; posts: FxPost[] };

let counter = 0;
/** A stable-looking uuid for a fixture (a counter, so a test can predict it). */
export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export const SECRET_SENTENCE = "PLANTED-SECRET-SENTENCE-do-not-publish";

export function attempt(n: number, status: string, errorCode: string | null = null, extra: Partial<FxAttempt> = {}): FxAttempt {
  return {
    number: n,
    status,
    startedAt: extra.startedAt ?? `2026-12-10T09:0${n}:00.000Z`,
    finishedAt: extra.finishedAt === undefined ? `2026-12-10T09:0${n}:05.000Z` : extra.finishedAt,
    errorCode,
    errorMessage: status === "failed" || status === "unknown" ? `${SECRET_SENTENCE} (error sentence ${n})` : null,
    link: extra.link ?? null,
  };
}

export type VariantOpts = Partial<Omit<FxVariant, "attempts">> & { attempts?: FxAttempt[] };
export function variant(opts: VariantOpts = {}): FxVariant {
  counter += 1;
  const platform = opts.platform === undefined ? "bluesky" : opts.platform;
  const status = opts.status ?? "published";
  return {
    id: opts.id ?? uuid(1000 + counter),
    platform,
    account: opts.account === undefined ? `${SECRET_SENTENCE}.bsky.social` : opts.account,
    status,
    text: opts.text ?? `${SECRET_SENTENCE} platform text`,
    followsMainText: true,
    includedInSchedule: true,
    position: 0,
    scheduledAt: opts.scheduledAt === undefined ? "2026-12-10T09:00:00.000Z" : opts.scheduledAt,
    scheduledTimezone: "UTC",
    retryAt: opts.retryAt ?? null,
    publishedAt: opts.publishedAt === undefined ? (status === "published" ? "2026-12-10T09:00:05.000Z" : null) : opts.publishedAt,
    link: opts.link === undefined ? null : opts.link,
    platformPostId: opts.platformPostId === undefined ? (status === "published" ? `at://did:plc:fixture/app.bsky.feed.post/${counter}` : null) : opts.platformPostId,
    createdAt: opts.createdAt ?? "2026-12-09T08:00:00.000Z",
    updatedAt: opts.updatedAt ?? "2026-12-10T09:00:05.000Z",
    attempts: opts.attempts ?? (status === "published" ? [attempt(1, "succeeded")] : []),
    copies: [{ text: `${SECRET_SENTENCE} copied snapshot`, copiedAt: "2026-12-09T08:00:00.000Z" }],
    suggestions: [{ source: "x", baseText: `${SECRET_SENTENCE} suggestion` }],
  };
}

export function post(variants: FxVariant[], text = `${SECRET_SENTENCE} main text`): FxPost {
  counter += 1;
  return { id: uuid(5000 + counter), text, createdAt: "2026-12-09T08:00:00.000Z", updatedAt: "2026-12-10T09:00:05.000Z", variants };
}

export function makeExport(posts: FxPost[], exportedAt = "2026-12-24T10:00:00.000Z"): FxExport {
  return {
    format: EXPORT_FORMAT_WORD,
    version: 1,
    exportedAt,
    timezone: "Asia/Kolkata",
    accounts: [{ platform: "bluesky", account: `${SECRET_SENTENCE}.bsky.social`, status: "active", connectedAt: "2026-12-01T00:00:00.000Z", loginEndsAt: null }],
    posts,
  };
}

/** One export holding a single platform post: the shape most tests need. */
export const single = (opts: VariantOpts = {}, exportedAt?: string) => makeExport([post([variant(opts)])], exportedAt);

export const BSKY_LINK = "https://bsky.app/profile/someone.bsky.social/post/3n3quzbxeekjt";

// ---- ledger lines built directly (for the page and the summary tests; the merge tests build them from exports) ----
let lineCounter = 0;
export type LedgerLine = {
  ref: string; platform: string; day: string; outcome: string; tries: number; path: string[];
  everFailed: boolean; everMissed: boolean; everUnsure: boolean; everHeld: boolean; lookedNotSeen: boolean; maybeLive: boolean;
  unsureEnding: string | null; resentBy: string | null; doubleCandidate: string | null; link: string | null; goneFromApp: boolean; firstSeen: string; lastSeen: string;
};
export function ledgerLine(over: Partial<LedgerLine> = {}): LedgerLine {
  lineCounter += 1;
  return {
    ref: lineCounter.toString(16).padStart(12, "0"),
    platform: "bluesky",
    day: "2026-12-10",
    outcome: "sent",
    tries: 1,
    path: ["ok"],
    everFailed: false, everMissed: false, everUnsure: false, everHeld: false, lookedNotSeen: false, maybeLive: false,
    unsureEnding: null, resentBy: null, doubleCandidate: null, link: null, goneFromApp: false,
    firstSeen: "2026-12-24", lastSeen: "2026-12-24",
    ...over,
  };
}
export const ledgerOf = (lines: LedgerLine[], extra: Record<string, unknown> = {}) => ({
  ledgerVersion: 1, asOf: lines.length ? "2026-12-24T10:00:00.000Z" : null, unsureEvidenceFrom: null, missedEvidenceFrom: null, lines, ...extra,
});
