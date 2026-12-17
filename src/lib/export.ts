// Export everything (M6, S-146): the person's posts, each platform's text, status and times, as JSON and as CSV.
//
// THE RULE: nothing secret leaves. This is enforced three ways:
//   1. By construction: every query below NAMES its columns (no `select *`), and none of them is a secret column. The columns that
//      hold secrets (the encrypted tokens and app keys, the password hash, session and state hashes, key versions, the two-factor data,
//      alert webhook data) are not named anywhere in this file; a test fails if any of them appears here (src/lib/export.test.ts).
//   2. By data: a test seeds a workspace with real-shaped secrets in all those columns, exports, and greps the output for the values and
//      for secret shapes (src/lib/export.int.test.ts).
//   3. The one free-text field a platform's failure can fill (the plain sentence of a failed attempt) goes through the alerts scrub().
// What IS in it is the person's own content: their post text, their account names, times, links, and the plain sentences of failures.
// Every query is limited to the signed-in workspace.
import { getPool } from "@/lib/db";
import { scrub } from "@/lib/alerts";

export const EXPORT_FORMAT = "spectravo-export";
export const EXPORT_VERSION = 1;

export type ExportAttempt = { number: number; status: string; startedAt: string; finishedAt: string | null; errorCode: string | null; errorMessage: string | null; link: string | null };
export type ExportCopy = { text: string; copiedAt: string };
export type ExportSuggestion = { source: string; producer: string; baseText: string; suggestedText: string; suggestedParts: unknown; status: string; createdAt: string; resolvedAt: string | null };
export type ExportVariant = {
  id: string;
  platform: string | null;
  /** The connected account's name, or null for a platform that was never connected (a tab to copy from). */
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
  attempts: ExportAttempt[];
  copies: ExportCopy[];
  suggestions: ExportSuggestion[];
};
export type ExportPost = { id: string; text: string; createdAt: string; updatedAt: string; variants: ExportVariant[] };
export type ExportAccount = { platform: string; account: string; status: string; connectedAt: string; loginEndsAt: string | null };
export type ExportData = {
  format: typeof EXPORT_FORMAT;
  version: typeof EXPORT_VERSION;
  exportedAt: string;
  timezone: string;
  accounts: ExportAccount[];
  posts: ExportPost[];
};

const iso = (d: unknown): string | null => (d ? new Date(d as string | number | Date).toISOString() : null);
const isoReq = (d: unknown): string => new Date(d as string | number | Date).toISOString();

export async function loadExport(who: { workspaceId: string; userId: string }, now: Date = new Date()): Promise<ExportData> {
  const pool = getPool();
  const ws = who.workspaceId;
  const [u, accs, posts, vars, atts, copies, sugg] = await Promise.all([
    pool.query("select timezone from users where id = $1 and workspace_id = $2", [who.userId, ws]),
    pool.query("select platform, account_label, status, created_at, hard_expires_at from connections where workspace_id = $1 order by platform, created_at, id", [ws]),
    pool.query("select id, body, created_at, updated_at from posts where workspace_id = $1 order by created_at, id", [ws]),
    pool.query(
      `select v.id, v.post_id, coalesce(c.platform, v.pending_platform) as platform, c.account_label, v.status, v.body, v.linked, v.included,
              v.thread_position, v.scheduled_at, v.scheduled_timezone, v.retry_at, v.published_at, v.external_url, v.external_post_id, v.created_at, v.updated_at
         from post_variants v
         left join connections c on c.workspace_id = v.workspace_id and c.id = v.connection_id
        where v.workspace_id = $1
        order by v.created_at, v.thread_position, v.id`,
      [ws],
    ),
    pool.query(
      `select post_variant_id, attempt_number, status, started_at, finished_at, error_code, error_message, external_url
         from publish_attempts where workspace_id = $1 order by post_variant_id, attempt_number`,
      [ws],
    ),
    pool.query("select post_variant_id, text, copied_at from variant_copies where workspace_id = $1 order by copied_at, id", [ws]),
    pool.query(
      `select post_variant_id, source, producer, base_text, suggested_text, suggested_parts, status, created_at, resolved_at
         from variant_suggestions where workspace_id = $1 order by created_at, id`,
      [ws],
    ),
  ]);

  const group = <T,>(rows: Array<Record<string, unknown>>, key: string, map: (r: Record<string, unknown>) => T): Map<string, T[]> => {
    const m = new Map<string, T[]>();
    for (const r of rows) {
      const k = r[key] as string;
      const list = m.get(k);
      if (list) list.push(map(r));
      else m.set(k, [map(r)]);
    }
    return m;
  };
  const attemptsBy = group<ExportAttempt>(atts.rows, "post_variant_id", (r) => ({
    number: r.attempt_number as number,
    status: r.status as string,
    startedAt: isoReq(r.started_at),
    finishedAt: iso(r.finished_at),
    errorCode: (r.error_code as string | null) ?? null,
    errorMessage: r.error_message ? scrub(r.error_message as string) : null,
    link: (r.external_url as string | null) ?? null,
  }));
  const copiesBy = group<ExportCopy>(copies.rows, "post_variant_id", (r) => ({ text: r.text as string, copiedAt: isoReq(r.copied_at) }));
  const suggestionsBy = group<ExportSuggestion>(sugg.rows, "post_variant_id", (r) => ({
    source: r.source as string,
    producer: r.producer as string,
    baseText: r.base_text as string,
    suggestedText: r.suggested_text as string,
    suggestedParts: r.suggested_parts ?? null,
    status: r.status as string,
    createdAt: isoReq(r.created_at),
    resolvedAt: iso(r.resolved_at),
  }));
  const variantsBy = group<ExportVariant>(vars.rows, "post_id", (r) => ({
    id: r.id as string,
    platform: (r.platform as string | null) ?? null,
    account: (r.account_label as string | null) ?? null,
    status: r.status as string,
    text: r.body as string,
    followsMainText: r.linked as boolean,
    includedInSchedule: r.included as boolean,
    position: r.thread_position as number,
    scheduledAt: iso(r.scheduled_at),
    scheduledTimezone: (r.scheduled_timezone as string | null) ?? null,
    retryAt: iso(r.retry_at),
    publishedAt: iso(r.published_at),
    link: (r.external_url as string | null) ?? null,
    platformPostId: (r.external_post_id as string | null) ?? null,
    createdAt: isoReq(r.created_at),
    updatedAt: isoReq(r.updated_at),
    attempts: attemptsBy.get(r.id as string) ?? [],
    copies: copiesBy.get(r.id as string) ?? [],
    suggestions: suggestionsBy.get(r.id as string) ?? [],
  }));

  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: now.toISOString(),
    timezone: (u.rows[0]?.timezone as string | undefined) ?? "UTC",
    accounts: accs.rows.map((r) => ({
      platform: r.platform as string,
      account: r.account_label as string,
      status: r.status as string,
      connectedAt: isoReq(r.created_at),
      loginEndsAt: iso(r.hard_expires_at),
    })),
    posts: posts.rows.map((r) => ({
      id: r.id as string,
      text: r.body as string,
      createdAt: isoReq(r.created_at),
      updatedAt: isoReq(r.updated_at),
      variants: variantsBy.get(r.id as string) ?? [],
    })),
  };
}

// ---- JSON -------------------------------------------------------------------------------------------------------------

export function exportJson(data: ExportData): string {
  return `${JSON.stringify(data, null, 2)}\n`;
}

// ---- CSV --------------------------------------------------------------------------------------------------------------
// One row per platform of each post. RFC 4180 quoting; UTF-8 with a byte-order mark so Excel reads emoji and accents right.

export const CSV_COLUMNS = [
  "post_id", "post_created_at", "post_text", "variant_id", "platform", "account", "status", "text", "follows_main_text", "included_in_schedule",
  "scheduled_at", "scheduled_timezone", "retry_at", "published_at", "link", "tries", "last_error",
] as const;

/**
 * One CSV cell. A cell that starts with = + - @ (or a tab or carriage return) would be read as a FORMULA by Excel and Sheets: the text of
 * a post is not trusted (a pasted "=HYPERLINK(...)" must not run when the file is opened), so such a cell gets a leading apostrophe.
 */
export function csvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return "";
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function exportCsv(data: ExportData): string {
  const lines: string[] = [CSV_COLUMNS.join(",")];
  for (const p of data.posts) {
    const base = [p.id, p.createdAt, p.text];
    if (p.variants.length === 0) {
      lines.push([...base, ...Array(CSV_COLUMNS.length - base.length).fill("")].map(csvCell).join(","));
      continue;
    }
    for (const v of p.variants) {
      const last = v.attempts[v.attempts.length - 1];
      lines.push(
        [
          ...base, v.id, v.platform, v.account, v.status, v.text, v.followsMainText, v.includedInSchedule,
          v.scheduledAt, v.scheduledTimezone, v.retryAt, v.publishedAt, v.link, v.attempts.length, last?.errorMessage ?? "",
        ]
          .map(csvCell)
          .join(","),
      );
    }
  }
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

/** The file name the browser offers: spectravo-export-2026-12-17.json */
export function exportFileName(format: "json" | "csv", now: Date = new Date()): string {
  return `spectravo-export-${now.toISOString().slice(0, 10)}.${format}`;
}
