import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CSV_COLUMNS, csvCell, exportCsv, exportFileName, exportJson, type ExportData, type ExportVariant } from "@/lib/export";

// M6 (S-146): export, the parts that need no database. The data side (and the secret grep over a real export) is export.int.test.ts.

// ---- a tiny RFC 4180 reader, so the tests check what a spreadsheet would see, not what the writer meant ----
function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\r" && src[i + 1] === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; i++; }
    else cell += ch;
  }
  if (cell !== "" || row.length > 0) { row.push(cell); rows.push(row); }
  return rows;
}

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
    "sessions", "oauth_states", "platform_apps", "recovery_codes", "login_attempts", "known_browsers", "alerts", "settings", "hello_log",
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
    const queries = [...code.matchAll(/pool\.query\(\s*(?:`([^`]*)`|"([^"]*)")/g)].map((m) => m[1] ?? m[2]);
    expect(queries).toHaveLength(7);
    for (const q of queries) expect(q, q).toMatch(/workspace_id\s*=\s*\$[12]/);
  });
  it("the user's row is read for the time zone only (not the password hash, not the two-factor secret)", () => {
    expect(code).toContain('"select timezone from users where id = $1 and workspace_id = $2"');
  });
  it("the route checks the session, never caches, and forces a download", () => {
    expect(route).toContain("getCurrentUser()");
    expect(route).toMatch(/if \(!user\) return new Response\([^)]*\{ status: 401/);
    expect(route).toContain('"Cache-Control": "no-store"');
    expect(route).toContain("attachment; filename=");
    expect(route).toContain('"X-Content-Type-Options": "nosniff"');
  });
});
