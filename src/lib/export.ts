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
//
// MEMORY: an export is STREAMED, never loaded whole. Posts (and the publish attempts) are read in keyset-paged batches of EXPORT_BATCH rows
// (`where (created_at, id) > last-seen ... order by ... limit N`), each batch is turned into text and handed to the response before the next
// batch is read, so the server holds at most one batch (plus the few variants, tries, copies and suggestions of those posts) at a time, however
// long the history is. The route pulls one chunk per request from the browser, so a slow download also slows the reading (back-pressure).
// Not bounded, on purpose: the connected accounts (a handful of rows), and the variants/tries/copies/suggestions OF ONE BATCH of posts.
// Keyset paging (not OFFSET) keeps every batch cheap and makes a row written during the download show up once or not at all, never twice.
// Posts made after the export started (created_at after the database's clock at the start) are left out: the file is a clean cut.
import { getPool } from "@/lib/db";
import { readAlertConfig, scrub, type AlertConfig } from "@/lib/alerts";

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

/** Posts (and publish attempts) read per query. Small enough to hold in memory, big enough that a year of posting is a few dozen queries. */
export const EXPORT_BATCH = 200;

// What can be asked for. JSON is one nested document. CSV is one flat table per file (a spreadsheet has no nesting):
//   posts     one row per platform version of each post (post text, that version's text, status, times, link, tries, last error)
//   schedule  only the versions that have a scheduled or retry time: when, in which zone, and where it stands
//   attempts  one row per publish try (the summary: number, status, times, the scrubbed plain sentence, the live link)
//   accounts  the connected accounts (platform, account name, status, dates; never a login)
export const CSV_TABLES = ["posts", "schedule", "attempts", "accounts"] as const;
export type CsvTable = (typeof CSV_TABLES)[number];
export type ExportRequest = { format: "json" } | { format: "csv"; table: CsvTable };
export type ExportWho = { workspaceId: string; userId: string };
type Rows = Array<Record<string, unknown>>;
type Db = { query: (text: string, values?: unknown[]) => Promise<{ rows: Rows }> };
export type ExportOptions = { batchSize?: number; db?: Db; /** Leave out rows made after this instant. Default: the database's own clock at the start (tests only set it). */ cut?: Date };

const group = <T,>(rows: Rows, key: string, map: (r: Record<string, unknown>) => T): Map<string, T[]> => {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const k = r[key] as string;
    const list = m.get(k);
    if (list) list.push(map(r));
    else m.set(k, [map(r)]);
  }
  return m;
};
const toAttempt =
  (config: AlertConfig) =>
  (r: Record<string, unknown>): ExportAttempt => ({
    number: r.attempt_number as number,
    status: r.status as string,
    startedAt: isoReq(r.started_at),
    finishedAt: iso(r.finished_at),
    errorCode: (r.error_code as string | null) ?? null,
    errorMessage: r.error_message ? scrub(r.error_message as string, config) : null,
    link: (r.external_url as string | null) ?? null,
  });

async function loadAccounts(db: Db, ws: string): Promise<ExportAccount[]> {
  const r = await db.query("select platform, account_label, status, created_at, hard_expires_at from connections where workspace_id = $1 order by platform, created_at, id", [ws]);
  return r.rows.map((x) => ({ platform: x.platform as string, account: x.account_label as string, status: x.status as string, connectedAt: isoReq(x.created_at), loginEndsAt: iso(x.hard_expires_at) }));
}

type Cursor = { ts: string; id: string } | null;
// The cursor timestamp travels as TEXT so Postgres' microseconds survive the round trip (a JS Date keeps only milliseconds, and a rounded
// cursor would repeat or skip rows).
const POSTS_PAGE = `select id, body, created_at, updated_at, created_at::text as cursor_ts
     from posts
    where workspace_id = $1 and created_at <= $2::timestamptz
      and ($3::timestamptz is null or (created_at, id) > ($3::timestamptz, $4::uuid))
    order by created_at, id
    limit $5`;

type Want = { attempts: boolean; copies: boolean; suggestions: boolean };

/** One batch of posts with their versions. `want` says which per-version lists are needed (each is one more query for the batch). */
async function loadPostBatch(db: Db, ws: string, cut: string, after: Cursor, size: number, config: AlertConfig, want: Want): Promise<{ posts: ExportPost[]; last: Cursor }> {
  const page = (await db.query(POSTS_PAGE, [ws, cut, after?.ts ?? null, after?.id ?? null, size])).rows;
  if (page.length === 0) return { posts: [], last: after };
  const postIds = page.map((r) => r.id as string);
  const vars = (
    await db.query(
      `select v.id, v.post_id, coalesce(c.platform, v.pending_platform) as platform, c.account_label, v.status, v.body, v.linked, v.included,
              v.thread_position, v.scheduled_at, v.scheduled_timezone, v.retry_at, v.published_at, v.external_url, v.external_post_id, v.created_at, v.updated_at
         from post_variants v
         left join connections c on c.workspace_id = v.workspace_id and c.id = v.connection_id
        where v.workspace_id = $1 and v.post_id = any($2::uuid[])
        order by v.created_at, v.thread_position, v.id`,
      [ws, postIds],
    )
  ).rows;
  const ids = vars.map((r) => r.id as string);
  const none: { rows: Rows } = { rows: [] };
  const [atts, copies, sugg] = await Promise.all([
    want.attempts && ids.length
      ? db.query(
          `select post_variant_id, attempt_number, status, started_at, finished_at, error_code, error_message, external_url
             from publish_attempts where workspace_id = $1 and post_variant_id = any($2::uuid[]) order by post_variant_id, attempt_number`,
          [ws, ids],
        )
      : none,
    want.copies && ids.length ? db.query("select post_variant_id, text, copied_at from variant_copies where workspace_id = $1 and post_variant_id = any($2::uuid[]) order by copied_at, id", [ws, ids]) : none,
    want.suggestions && ids.length
      ? db.query(
          `select post_variant_id, source, producer, base_text, suggested_text, suggested_parts, status, created_at, resolved_at
             from variant_suggestions where workspace_id = $1 and post_variant_id = any($2::uuid[]) order by created_at, id`,
          [ws, ids],
        )
      : none,
  ]);
  const attemptsBy = group<ExportAttempt>(atts.rows, "post_variant_id", toAttempt(config));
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
  const variantsBy = group<ExportVariant>(vars, "post_id", (r) => ({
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
  const posts = page.map((r) => ({ id: r.id as string, text: r.body as string, createdAt: isoReq(r.created_at), updatedAt: isoReq(r.updated_at), variants: variantsBy.get(r.id as string) ?? [] }));
  const lastRow = page[page.length - 1];
  return { posts, last: { ts: lastRow.cursor_ts as string, id: lastRow.id as string } };
}

type AttemptRow = ExportAttempt & { postId: string; variantId: string; platform: string | null; account: string | null };
type AttemptCursor = { variantId: string; number: number } | null;
async function loadAttemptBatch(db: Db, ws: string, cut: string, after: AttemptCursor, size: number, config: AlertConfig): Promise<{ rows: AttemptRow[]; last: AttemptCursor }> {
  const r = (
    await db.query(
      `select a.post_variant_id, a.attempt_number, a.status, a.started_at, a.finished_at, a.error_code, a.error_message, a.external_url,
              v.post_id, coalesce(c.platform, v.pending_platform) as platform, c.account_label
         from publish_attempts a
         join post_variants v on v.workspace_id = a.workspace_id and v.id = a.post_variant_id
         left join connections c on c.workspace_id = v.workspace_id and c.id = v.connection_id
        where a.workspace_id = $1 and a.started_at <= $5::timestamptz
          and ($2::uuid is null or (a.post_variant_id, a.attempt_number) > ($2::uuid, $3::int))
        order by a.post_variant_id, a.attempt_number
        limit $4`,
      [ws, after?.variantId ?? null, after?.number ?? null, size, cut],
    )
  ).rows;
  const map = toAttempt(config);
  const rows = r.map((x) => ({ ...map(x), postId: x.post_id as string, variantId: x.post_variant_id as string, platform: (x.platform as string | null) ?? null, account: (x.account_label as string | null) ?? null }));
  const lastRow = r[r.length - 1];
  return { rows, last: lastRow ? { variantId: lastRow.post_variant_id as string, number: lastRow.attempt_number as number } : after };
}

// ---- JSON -------------------------------------------------------------------------------------------------------------
// One document: { format, version, exportedAt, timezone, accounts: [...], posts: [ ... ] }. It is written piece by piece, one post at a time,
// and is the same text whether it came from the stream or from exportJson().

export type ExportMeta = Omit<ExportData, "posts">;
const indent = (text: string, pad: string) => text.replace(/^/gm, pad);

export function jsonHead(meta: ExportMeta): string {
  const doc = JSON.stringify(meta, null, 2); // ends with "\n}"
  return `${doc.slice(0, -2)},\n  "posts": [`;
}
export function jsonPost(post: ExportPost, first: boolean): string {
  return `${first ? "\n" : ",\n"}${indent(JSON.stringify(post, null, 2), "    ")}`;
}
export function jsonTail(anyPosts: boolean): string {
  return anyPosts ? "\n  ]\n}\n" : "]\n}\n";
}

/** The whole document as one string. For small data (tests, tools); the download route streams instead. */
export function exportJson(data: ExportData): string {
  const { posts, ...meta } = data;
  return jsonHead(meta) + posts.map((p, i) => jsonPost(p, i === 0)).join("") + jsonTail(posts.length > 0);
}

// ---- CSV --------------------------------------------------------------------------------------------------------------
// One flat table per file. RFC 4180 quoting; UTF-8 with a byte-order mark so Excel reads emoji and accents right; CRLF line ends.

export const CSV_COLUMNS = [
  "post_id", "post_created_at", "post_text", "variant_id", "platform", "account", "status", "text", "follows_main_text", "included_in_schedule",
  "scheduled_at", "scheduled_timezone", "retry_at", "published_at", "link", "tries", "last_error",
] as const;
export const CSV_SCHEDULE_COLUMNS = ["post_id", "variant_id", "platform", "account", "status", "included_in_schedule", "scheduled_at", "scheduled_timezone", "retry_at", "published_at", "text"] as const;
export const CSV_ATTEMPT_COLUMNS = ["post_id", "variant_id", "platform", "account", "attempt", "status", "started_at", "finished_at", "error_code", "error_message", "link"] as const;
export const CSV_ACCOUNT_COLUMNS = ["platform", "account", "status", "connected_at", "login_ends_at"] as const;
export const CSV_COLUMNS_BY_TABLE: Record<CsvTable, readonly string[]> = { posts: CSV_COLUMNS, schedule: CSV_SCHEDULE_COLUMNS, attempts: CSV_ATTEMPT_COLUMNS, accounts: CSV_ACCOUNT_COLUMNS };

/**
 * One CSV cell. A cell that starts with = + - @ (or a tab or carriage return) would be read as a FORMULA by Excel and Sheets: the text of
 * a post is not trusted (a pasted "=HYPERLINK(...)" must not run when the file is opened), so such a cell gets a leading apostrophe.
 * Every cell of every table goes through here, including links, account names and error sentences.
 */
export function csvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return "";
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const csvLine = (cells: Array<string | number | boolean | null | undefined>): string => `${cells.map(csvCell).join(",")}\r\n`;
export const csvHeader = (table: CsvTable): string => `\uFEFF${CSV_COLUMNS_BY_TABLE[table].join(",")}\r\n`;

export function csvPostLines(p: ExportPost): string[] {
  const base = [p.id, p.createdAt, p.text];
  if (p.variants.length === 0) return [csvLine([...base, ...Array(CSV_COLUMNS.length - base.length).fill("")])];
  return p.variants.map((v) => {
    const last = v.attempts[v.attempts.length - 1];
    return csvLine([...base, v.id, v.platform, v.account, v.status, v.text, v.followsMainText, v.includedInSchedule, v.scheduledAt, v.scheduledTimezone, v.retryAt, v.publishedAt, v.link, v.attempts.length, last?.errorMessage ?? ""]);
  });
}
export function csvScheduleLines(p: ExportPost): string[] {
  return p.variants
    .filter((v) => v.scheduledAt || v.retryAt)
    .map((v) => csvLine([p.id, v.id, v.platform, v.account, v.status, v.includedInSchedule, v.scheduledAt, v.scheduledTimezone, v.retryAt, v.publishedAt, v.text]));
}
export const csvAttemptLine = (a: AttemptRow): string => csvLine([a.postId, a.variantId, a.platform, a.account, a.number, a.status, a.startedAt, a.finishedAt, a.errorCode, a.errorMessage, a.link]);
export const csvAccountLine = (a: ExportAccount): string => csvLine([a.platform, a.account, a.status, a.connectedAt, a.loginEndsAt]);

/** The posts table of a whole ExportData as one string (small data: tests, tools). The route streams. */
export function exportCsv(data: ExportData): string {
  return csvHeader("posts") + data.posts.flatMap(csvPostLines).join("");
}

// ---- the stream ---------------------------------------------------------------------------------------------------------

/**
 * The export as text pieces, produced lazily: each next() reads at most one batch. Wrap it in a ReadableStream (the route does) and the
 * database is only asked for the next batch when the browser has taken the last one.
 */
export async function* streamExport(who: ExportWho, req: ExportRequest, now: Date = new Date(), opts: ExportOptions = {}): AsyncGenerator<string> {
  const db: Db = opts.db ?? (getPool() as unknown as Db);
  const size = Math.max(1, Math.floor(opts.batchSize ?? EXPORT_BATCH));
  const ws = who.workspaceId;
  const config = readAlertConfig();
  // "Posts made after the export started are left out" is judged by the DATABASE's clock (the one that stamped them), not this server's:
  // two clocks a few seconds apart must not hide a post made a moment ago. Passed as text so the microseconds survive.
  const cut = opts.cut?.toISOString() ?? ((await db.query("select now()::text as t")).rows[0]?.t as string | undefined) ?? now.toISOString();

  if (req.format === "csv" && req.table === "accounts") {
    yield csvHeader("accounts");
    const accounts = await loadAccounts(db, ws);
    if (accounts.length) yield accounts.map(csvAccountLine).join("");
    return;
  }
  if (req.format === "csv" && req.table === "attempts") {
    yield csvHeader("attempts");
    let after: AttemptCursor = null;
    for (;;) {
      const { rows, last } = await loadAttemptBatch(db, ws, cut, after, size, config);
      if (rows.length === 0) return;
      yield rows.map(csvAttemptLine).join("");
      if (rows.length < size) return;
      after = last;
    }
  }

  // JSON, and the CSV tables that are built from posts and their versions
  const want: Want = req.format === "json" ? { attempts: true, copies: true, suggestions: true } : { attempts: req.table === "posts", copies: false, suggestions: false };
  if (req.format === "json") {
    const tz = (await db.query("select timezone from users where id = $1 and workspace_id = $2", [who.userId, ws])).rows[0]?.timezone as string | undefined;
    yield jsonHead({ format: EXPORT_FORMAT, version: EXPORT_VERSION, exportedAt: now.toISOString(), timezone: tz ?? "UTC", accounts: await loadAccounts(db, ws) });
  } else {
    yield csvHeader(req.table);
  }
  let after: Cursor = null;
  let any = false;
  for (;;) {
    const { posts, last } = await loadPostBatch(db, ws, cut, after, size, config, want);
    if (posts.length === 0) break;
    if (req.format === "json") {
      yield posts.map((p, i) => jsonPost(p, !any && i === 0)).join("");
    } else {
      const lines = posts.flatMap(req.table === "schedule" ? csvScheduleLines : csvPostLines);
      if (lines.length) yield lines.join("");
    }
    any = true;
    if (posts.length < size) break;
    after = last;
  }
  if (req.format === "json") yield jsonTail(any);
}

/** Collects a whole export into one string. For tests and small tools: it defeats the point of streaming, so the route never calls it. */
export async function collectExport(who: ExportWho, req: ExportRequest, now?: Date, opts?: ExportOptions): Promise<string> {
  let out = "";
  for await (const piece of streamExport(who, req, now, opts)) out += piece;
  return out;
}

/** The file name the browser offers: spectravo-export-2026-12-17.json, or spectravo-export-attempts-2026-12-17.csv for the other tables. */
export function exportFileName(format: "json" | "csv", now: Date = new Date(), table: CsvTable = "posts"): string {
  const day = now.toISOString().slice(0, 10);
  return format === "csv" && table !== "posts" ? `spectravo-export-${table}-${day}.csv` : `spectravo-export-${day}.${format}`;
}
