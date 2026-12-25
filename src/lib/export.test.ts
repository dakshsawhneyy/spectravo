import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CSV_COLUMNS, CSV_COLUMNS_BY_TABLE, CSV_TABLES, collectExport, csvCell, csvHeader, csvLine, exportCsv, exportFileName, exportJson, streamExport, EXPORT_BATCH, type ExportData, type ExportVariant } from "@/lib/export";
import { parseCsv } from "@/test-support/csv-parse";

// M6 (S-146): export, the parts that need no database. The data side (and the secret grep over a real export) is export.int.test.ts.

const variant = (over: Partial<ExportVariant> = {}): ExportVariant => ({
  id: "v1", platform: "bluesky", account: "me.test", status: "published", text: "Shipped it", followsMainText: true, includedInSchedule: true, position: 0,
  scheduledAt: "2026-12-16T09:00:00.000Z", scheduledTimezone: "Asia/Kolkata", retryAt: null, publishedAt: "2026-12-16T09:00:04.000Z", link: "https://bsky.app/profile/me.test/post/1",
  platformPostId: "rk1", createdAt: "2026-12-15T10:00:00.000Z", updatedAt: "2026-12-16T09:00:04.000Z", attempts: [], copies: [], suggestions: [], ...over,
});
const data = (variants: ExportVariant[], text = "Shipped it"): ExportData => ({
  format: "spectravo-export", version: 1, exportedAt: "2026-12-17T08:00:00.000Z", timezone: "Asia/Kolkata", accounts: [],
  posts: [{ id: "p1", text, createdAt: "2026-12-15T10:00:00.000Z", updatedAt: "2026-12-16T09:00:04.000Z", variants }],
});

describe("CSV", () => {
  it("quotes commas, quotes and line breaks, and nothing else", () => {
    expect(csvCell("plain")).toBe("plain");
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("two\nlines")).toBe('"two\nlines"');
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
    expect(csvCell(true)).toBe("true");
    expect(csvCell(3)).toBe("3");
  });
  it("a cell that a spreadsheet would run as a formula gets a leading apostrophe", () => {
    for (const evil of ["=HYPERLINK(\"http://evil.example\",\"x\")", "+1+1", "-2+3", "@SUM(A1)", "\tcmd", "\rcmd"]) {
      expect(csvCell(evil).replace(/^"/, "").startsWith("'")).toBe(true);
    }
    expect(csvCell("not = a formula")).toBe("not = a formula");
  });
  it("starts with the byte-order mark Excel needs, uses CRLF, and has the header the docs name", () => {
    const csv = exportCsv(data([variant()]));
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain("\r\n");
    const rows = parseCsv(csv);
    expect(rows[0]).toEqual([...CSV_COLUMNS]);
    expect(rows).toHaveLength(2);
  });
  it("round-trips hard text: commas, quotes, newlines, emoji, accents, a formula, a post with no platform at all", () => {
    const hard = 'He said "ship it", then\nleft \u{1F680} caf\u00e9';
    const rows = parseCsv(exportCsv(data([variant({ text: hard }), variant({ id: "v2", text: "=1+1", platform: null, account: null, status: "draft", link: null, publishedAt: null })], hard)));
    const col = (name: string) => CSV_COLUMNS.indexOf(name as (typeof CSV_COLUMNS)[number]);
    expect(rows).toHaveLength(3);
    expect(rows[1][col("text")]).toBe(hard);
    expect(rows[1][col("post_text")]).toBe(hard);
    expect(rows[2][col("text")]).toBe("'=1+1");
    expect(rows[2][col("platform")]).toBe("");
    for (const r of rows) expect(r).toHaveLength(CSV_COLUMNS.length);
  });
  it("a post with no variants still has a line, and the last error of the last try is on the variant's line", () => {
    const empty = parseCsv(exportCsv(data([])));
    expect(empty).toHaveLength(2);
    expect(empty[1]).toHaveLength(CSV_COLUMNS.length);
    const failed = parseCsv(exportCsv(data([variant({ status: "failed", attempts: [
      { number: 1, status: "failed", startedAt: "2026-12-16T09:00:00.000Z", finishedAt: null, errorCode: "x", errorMessage: "first", link: null },
      { number: 2, status: "failed", startedAt: "2026-12-16T09:05:00.000Z", finishedAt: null, errorCode: "x", errorMessage: "Bluesky said no. Nothing was posted.", link: null },
    ] })])));
    expect(failed[1][CSV_COLUMNS.indexOf("tries")]).toBe("2");
    expect(failed[1][CSV_COLUMNS.indexOf("last_error")]).toBe("Bluesky said no. Nothing was posted.");
  });
});

describe("JSON", () => {
  it("is valid JSON that says what it is, with the times as UTC instants", () => {
    const parsed = JSON.parse(exportJson(data([variant()])));
    expect(parsed.format).toBe("spectravo-export");
    expect(parsed.version).toBe(1);
    expect(parsed.posts[0].variants[0].scheduledAt).toBe("2026-12-16T09:00:00.000Z");
    expect(parsed.posts[0].variants[0].scheduledTimezone).toBe("Asia/Kolkata");
  });
  it("keeps the person's text exactly, formulas and all (only the spreadsheet file is defended)", () => {
    const parsed = JSON.parse(exportJson(data([variant({ text: "=1+1" })], "=1+1")));
    expect(parsed.posts[0].text).toBe("=1+1");
  });
  it("names the file with the day, never anything from the data", () => {
    expect(exportFileName("json", new Date("2026-12-17T08:00:00Z"))).toBe("spectravo-export-2026-12-17.json");
    expect(exportFileName("csv", new Date("2026-12-17T08:00:00Z"))).toBe("spectravo-export-2026-12-17.csv");
  });
});

// ---- the source guard: the export code can only read the tables and columns that are safe -----------------------------
describe("the export code cannot reach a secret column or table", () => {
  const src = readFileSync("src/lib/export.ts", "utf8");
  const route = readFileSync("src/app/api/export/route.ts", "utf8");
  // Strip comments first: they name the rule in words; the CODE must not name a secret.
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/^import .*$/gm, "");
  const FORBIDDEN = [
    "access_token_enc", "refresh_token_enc", "client_secret_enc", "password_hash", "token_hash", "code_verifier_enc", "state_hash", "key_version",
    "totp_secret_enc", "totp", "code_hash", "key_hash", "idempotency_key", "platform_key", "last_check", "scopes",
    "sessions", "oauth_states", "platform_apps", "recovery_codes", "login_attempts", "known_browsers", "alerts", "settings", "hello_log", "api_tokens", "mcp_calls", "post_ai_meta",
  ];
  it("names none of the secret columns or tables", () => {
    for (const bad of FORBIDDEN) expect(code, `export.ts names "${bad}"`).not.toMatch(new RegExp(`\\b${bad}\\b`, "i"));
  });
  it("reads only these tables, and never with select *", () => {
    const tables = new Set([...code.matchAll(/\b(?:from|join)\s+([a-z_]+)/gi)].map((m) => m[1].toLowerCase()));
    expect([...tables].sort()).toEqual(["connections", "post_variants", "posts", "publish_attempts", "users", "variant_copies", "variant_suggestions"]);
    expect(code).not.toMatch(/select\s+\*/i);
    expect(code).not.toMatch(/\b\w+\.\*/);
  });
  it("every query is limited to the signed-in workspace", () => {
    // every SQL text in the file: a quoted/back-ticked string that starts a select (the paging query lives in a named constant).
    // The user's time-zone query is a db.query call too; it is pinned word for word by the next test. So is the one that reads the clock.
    const queries = [...code.matchAll(/(?:`([^`]*)`|"([^"]*)")/g)].map((m) => m[1] ?? m[2]).filter((q) => /^\s*select\b/i.test(q) && !/^\s*select now\(\)/i.test(q));
    expect([...code.matchAll(/\bdb\.query\(/g)]).toHaveLength(9);
    expect(queries).toHaveLength(7);
    for (const q of queries) expect(q, q).toMatch(/workspace_id\s*=\s*\$[12]/);
  });
  it("no query is unbounded: the ones that page carry a limit and a cursor, the rest are one small table or one batch of ids", () => {
    const queries = [...code.matchAll(/(?:`([^`]*)`|"([^"]*)")/g)].map((m) => m[1] ?? m[2]).filter((q) => /^\s*select\b/i.test(q));
    const paged = queries.filter((q) => /from posts\b|from publish_attempts a\b/i.test(q));
    expect(paged).toHaveLength(2);
    for (const q of paged) { expect(q).toMatch(/\blimit \$\d/i); expect(q).toMatch(/order by/i); expect(q).toMatch(/\$\d::timestamptz is null or|\$\d::uuid is null or/); }
    const others = queries.filter((q) => !paged.includes(q));
    for (const q of others) expect(q, q).toMatch(/any\(\$2::uuid\[\]\)|from connections where workspace_id = \$1|from users where id = \$1/);
  });
  it("the user's row is read for the time zone only (not the password hash, not the two-factor secret)", () => {
    expect(code).toContain('"select timezone from users where id = $1 and workspace_id = $2"');
  });
  it("the route checks the session, never caches, and forces a download", () => {
    expect(route).toContain("getCurrentUser()");
    expect(route).toMatch(/if \(!user\) return new Response\([^)]*\{ status: 401/);
    expect(route.indexOf("getCurrentUser()")).toBeLessThan(route.indexOf("streamExport("));
    expect(route).toContain('"Cache-Control": "no-store"');
    expect(route).toContain("attachment; filename=");
    expect(route).toContain('"X-Content-Type-Options": "nosniff"');
  });
  it("the route is a GET only (a read, so no CSRF token applies) and streams: it never collects the whole export", () => {
    expect(route).toMatch(/export async function GET\(/);
    expect(route).not.toMatch(/export async function (POST|PUT|PATCH|DELETE)\b/);
    expect(route).toContain("new ReadableStream");
    expect(route).not.toMatch(/collectExport|exportJson\(|exportCsv\(/);
  });
  it("the route does not log (a driver error can carry connection details)", () => {
    expect(route.replace(/^\s*\/\/.*$/gm, "")).not.toMatch(/console\./);
  });
});

// ---- the stream is lazy and bounded --------------------------------------------------------------------------------------
type Call = { text: string; values: unknown[] };
function fakeDb(pages: Array<Array<Record<string, unknown>>>) {
  const calls: Call[] = [];
  let postPage = 0;
  return {
    calls,
    db: {
      query: async (text: string, values: unknown[] = []) => {
        calls.push({ text, values });
        if (/from posts\b/.test(text)) return { rows: pages[postPage++] ?? [] };
        if (/from users/.test(text)) return { rows: [{ timezone: "Asia/Kolkata" }] };
        return { rows: [] }; // connections, variants, attempts...: none
      },
    },
  };
}
const postRow = (n: number) => ({ id: `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`, body: `post ${n}`, created_at: new Date("2026-12-01T00:00:00Z"), updated_at: new Date("2026-12-01T00:00:00Z"), cursor_ts: "2026-12-01 00:00:00+00" });
const who = { workspaceId: "w", userId: "u" };

describe("streaming", () => {
  it("reads one batch only when the reader asks for the next piece, and stops reading when the reader leaves", async () => {
    const { db, calls } = fakeDb([[postRow(1), postRow(2)], [postRow(3), postRow(4)], [postRow(5)]]);
    const gen = streamExport(who, { format: "csv", table: "posts" }, new Date("2026-12-17T00:00:00Z"), { db, batchSize: 2 });
    const postQueries = () => calls.filter((c) => /from posts\b/.test(c.text)).length;
    expect((await gen.next()).value).toBe(csvHeader("posts"));
    expect(postQueries()).toBe(0); // header sent, nothing read yet
    await gen.next();
    expect(postQueries()).toBe(1); // one batch for the first piece
    await gen.next();
    expect(postQueries()).toBe(2);
    await gen.return(undefined); // the browser went away
    expect(postQueries()).toBe(2); // and the third batch was never read
    for (const c of calls.filter((x) => /from posts\b/.test(x.text))) expect(c.values[4]).toBe(2); // limit = the batch size
  });
  it("walks the pages with the last row as the cursor, and ends on a short page", async () => {
    const { db, calls } = fakeDb([[postRow(1), postRow(2)], [postRow(3)]]);
    const out = await collectExport(who, { format: "csv", table: "posts" }, new Date("2026-12-17T00:00:00Z"), { db, batchSize: 2 });
    expect(parseCsv(out)).toHaveLength(1 + 3);
    const page = calls.filter((c) => /from posts\b/.test(c.text));
    expect(page).toHaveLength(2); // the short second page ended it: no wasted third query
    expect(page[0].values.slice(2, 4)).toEqual([null, null]);
    expect(page[1].values.slice(2, 4)).toEqual(["2026-12-01 00:00:00+00", postRow(2).id]);
  });
  it("JSON from pages is one valid document, with the pages joined by commas", async () => {
    const { db } = fakeDb([[postRow(1), postRow(2)], [postRow(3)]]);
    const out = await collectExport(who, { format: "json" }, new Date("2026-12-17T00:00:00Z"), { db, batchSize: 2 });
    const d = JSON.parse(out);
    expect(d.posts.map((p: { text: string }) => p.text)).toEqual(["post 1", "post 2", "post 3"]);
    expect(d.timezone).toBe("Asia/Kolkata");
    expect(d.accounts).toEqual([]);
    const none = JSON.parse(await collectExport(who, { format: "json" }, new Date(), { db: fakeDb([]).db }));
    expect(none.posts).toEqual([]);
  });
  it("the default batch is a few hundred rows, not a table", () => {
    expect(EXPORT_BATCH).toBeGreaterThanOrEqual(50);
    expect(EXPORT_BATCH).toBeLessThanOrEqual(1000);
  });
});

// ---- the formula defence, every character, every table -------------------------------------------------------------------
describe("CSV formula protection", () => {
  const STARTS = ["=", "+", "-", "@", "\t", "\r"];
  it("a cell that starts with = + - @ tab or CR gets a leading apostrophe (and the plain forms do not)", () => {
    for (const ch of STARTS) {
      const cell = csvCell(`${ch}2+5`);
      expect(cell.replace(/^"/, "").startsWith(`'${ch}`), JSON.stringify(ch)).toBe(true);
    }
    for (const safe of ["a=b", "1+1", "hello -", "x@y.test", " =1", "'=1"]) expect(csvCell(safe)).toBe(safe);
  });
  it("the defence applies in the middle of a line too: every cell of every table goes through csvCell", () => {
    const evil = STARTS.map((c) => `${c}x`);
    const line = csvLine(evil);
    const cells = parseCsv(line)[0];
    expect(cells).toHaveLength(STARTS.length);
    cells.forEach((c, i) => expect(c).toBe(`'${evil[i]}`));
  });
  it("posts and schedule tables defang the text, the zone and the error sentence (pure rows, no database)", async () => {
    const hostile = variant({ text: "=1+1", scheduledTimezone: "-1", account: "@me", link: "+http://x", attempts: [{ number: 1, status: "failed", startedAt: "2026-12-16T09:00:00.000Z", finishedAt: null, errorCode: null, errorMessage: "\tboom", link: null }] });
    const rows = parseCsv(exportCsv(data([hostile], "=post")));
    const col = (n: string) => CSV_COLUMNS.indexOf(n as (typeof CSV_COLUMNS)[number]);
    for (const [name, want] of [["post_text", "'=post"], ["text", "'=1+1"], ["scheduled_timezone", "'-1"], ["account", "'@me"], ["link", "'+http://x"], ["last_error", "'\tboom"]] as const) expect(rows[1][col(name)], name).toBe(want);
  });
  it("every table has a header with only named, non-secret columns", () => {
    for (const t of CSV_TABLES) {
      expect(parseCsv(csvHeader(t))[0]).toEqual([...CSV_COLUMNS_BY_TABLE[t]]);
      for (const c of CSV_COLUMNS_BY_TABLE[t]) expect(c).not.toMatch(/token|secret|password|hash|cipher|key|session|cookie|totp|credential/i);
    }
  });
});
