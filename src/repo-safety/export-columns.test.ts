import { readFileSync } from "node:fs";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { EXPORT_COLUMNS, NOT_SECRET_DESPITE_NAME, classificationProblems, looksLikeCredential } from "@/repo-safety/export-columns";

// M6 (S-155): the export's column ALLOW-LIST. Every column of every table has a written decision (src/repo-safety/export-columns.ts); a column
// nobody decided about fails here. The database side (the migrated tables) is export-columns.int.test.ts.

function schemaColumns(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const v of Object.values(schema)) {
    if (v instanceof PgTable) {
      const c = getTableConfig(v);
      out[c.name] = c.columns.map((x) => x.name);
    }
  }
  return out;
}

describe("the allow-list agrees with schema.ts", () => {
  const real = schemaColumns();

  it("has found the tables (the scan itself works)", () => {
    expect(Object.keys(real).length).toBeGreaterThanOrEqual(17);
    expect(real.users).toContain("totp_secret_enc");
    expect(real.known_browsers).toContain("token_hash");
  });

  it("every table and every column is classified, and nothing classified is gone: no problems", () => {
    expect(classificationProblems(real)).toEqual([]);
  });

  it("the test has teeth: a NEW column on an existing table is a problem until somebody classifies it", () => {
    const withNew = { ...real, posts: [...real.posts, "some_new_column"] };
    expect(classificationProblems(withNew)).toEqual(['column "posts.some_new_column" is not classified in export-columns.ts']);
    // ...even when the name is innocent, and also when it is plainly secret
    const withSecret = { ...real, users: [...real.users, "backup_code_hash"] };
    expect(classificationProblems(withSecret)).toHaveLength(1);
  });

  it("a NEW table is a problem until it is classified", () => {
    expect(classificationProblems({ ...real, some_new_table: ["id", "token_hash"] })).toEqual([expect.stringContaining('table "some_new_table" is not classified')]);
  });

  it("a removed or renamed column leaves a stale line, which is a problem too", () => {
    const without = { ...real, users: real.users.filter((c) => c !== "totp_last_step") };
    expect(classificationProblems(without)).toEqual([expect.stringContaining('lists "users.totp_last_step"')]);
  });

  it("a credential-looking name cannot be filed as exported / filter / left_out (only `secret`, or a named exception with a reason)", () => {
    const sneaky = structuredClone(EXPORT_COLUMNS);
    sneaky.connections.access_token_enc = "exported";
    sneaky.sessions.token_hash = "left_out";
    expect(classificationProblems(real, sneaky).sort()).toEqual([expect.stringContaining("connections.access_token_enc"), expect.stringContaining("sessions.token_hash")]);
  });

  it("every name that looks like a credential in the real schema is `secret`, except the named exceptions", () => {
    for (const [t, cols] of Object.entries(real)) {
      for (const c of cols) {
        if (looksLikeCredential(c) && !NOT_SECRET_DESPITE_NAME[`${t}.${c}`]) expect(EXPORT_COLUMNS[t][c], `${t}.${c}`).toBe("secret");
      }
    }
    for (const reason of Object.values(NOT_SECRET_DESPITE_NAME)) expect(reason.length).toBeGreaterThan(20);
  });

  it("S-157: M6/M7-style names (auth_blob, bearer_jwt, login_pat ...) cannot be filed as anything but `secret`; ordinary words are left alone", () => {
    for (const name of ["auth_blob", "bearer_jwt", "jwt", "login_pat", "pat", "pin", "otp_code", "pin_hash", "password_salt", "salt", "signature", "request_signature", "private_note", "passphrase", "Authorization", "oauth_state"]) {
      expect(looksLikeCredential(name), name).toBe(true);
    }
    for (const name of ["author", "author_name", "co_author", "authored_at", "path", "file_path", "pattern", "mapping", "pinned_at", "spinner", "patch", "body", "scheduled_at", "external_url"]) {
      expect(looksLikeCredential(name), name).toBe(false);
    }
    // and the check really bites: a new `auth_blob` on a table, filed as exported (or left_out, or not at all), is a problem
    const real = schemaColumns();
    for (const filed of ["exported", "left_out", "filter"] as const) {
      const sneaky = structuredClone(EXPORT_COLUMNS);
      sneaky.users.auth_blob = filed;
      sneaky.connections.bearer_jwt = filed;
      const problems = classificationProblems({ ...real, users: [...real.users, "auth_blob"], connections: [...real.connections, "bearer_jwt"] }, sneaky);
      expect(problems.sort(), filed).toEqual([expect.stringContaining('"connections.bearer_jwt" looks like a credential'), expect.stringContaining('"users.auth_blob" looks like a credential')]);
    }
    // filed deliberately as secret: fine
    const ok = structuredClone(EXPORT_COLUMNS);
    ok.users.auth_blob = "secret";
    ok.connections.bearer_jwt = "secret";
    expect(classificationProblems({ ...real, users: [...real.users, "auth_blob"], connections: [...real.connections, "bearer_jwt"] }, ok)).toEqual([]);
    // an innocent word that only contains a piece of a credential name is not a problem
    const author = structuredClone(EXPORT_COLUMNS);
    author.posts.author_name = "exported";
    expect(classificationProblems({ ...real, posts: [...real.posts, "author_name"] }, author)).toEqual([]);
  });

  it("the columns S-155 had to look at (new on main since M6 branched) are classified on purpose", () => {
    // known_browsers, recovery_codes, login_attempts and the 2FA columns are secret or left out; the spend estimate is harmless but not exported.
    expect(EXPORT_COLUMNS.users.totp_secret_enc).toBe("secret");
    expect(EXPORT_COLUMNS.users.totp_last_step).toBe("secret");
    expect(EXPORT_COLUMNS.recovery_codes.code_hash).toBe("secret");
    expect(EXPORT_COLUMNS.known_browsers.token_hash).toBe("secret");
    expect(EXPORT_COLUMNS.login_attempts.key_hash).toBe("secret");
    expect(EXPORT_COLUMNS.sessions.id).toBe("secret");
    expect(EXPORT_COLUMNS.publish_attempts.est_cost_micro_usd).toBe("left_out");
    expect(EXPORT_COLUMNS.publish_attempts.cost_basis).toBe("left_out");
  });
});

// ---- export.ts against the allow-list ---------------------------------------------------------------------------------------
describe("export.ts reads only allowed columns", () => {
  const src = readFileSync("src/lib/export.ts", "utf8");
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/^import .*$/gm, "");
  const queries = [...code.matchAll(/(?:`([^`]*)`|"([^"]*)")/g)].map((m) => m[1] ?? m[2]).filter((q) => /^\s*select\b/i.test(q));

  /** Words of a query that are column names of one of the query's own tables, with the tables they were found in. */
  function columnsRead(q: string): Array<{ word: string; tables: string[] }> {
    const tables = [...q.matchAll(/\b(?:from|join)\s+([a-z_]+)/gi)].map((m) => m[1].toLowerCase());
    const words = new Set([...q.replace(/'[^']*'/g, " ").matchAll(/[a-z_][a-z_0-9]*/gi)].map((m) => m[0].toLowerCase()));
    const out: Array<{ word: string; tables: string[] }> = [];
    for (const w of words) {
      const hits = tables.filter((t) => EXPORT_COLUMNS[t]?.[w]);
      if (hits.length) out.push({ word: w, tables: hits });
    }
    return out;
  }

  it("finds the queries (7 selects: accounts, posts page, versions, tries, copies, suggestions, attempts page; plus the user's time zone)", () => {
    expect(queries.length).toBeGreaterThanOrEqual(7);
    expect(queries.length).toBeLessThanOrEqual(9);
    expect(queries.filter((q) => !/now\(\)/i.test(q)).every((q) => columnsRead(q).length > 0)).toBe(true);
  });

  it("reads only tables that are in the allow-list with at least one exported column", () => {
    const tables = new Set(queries.flatMap((q) => [...q.matchAll(/\b(?:from|join)\s+([a-z_]+)/gi)].map((m) => m[1].toLowerCase())));
    for (const t of tables) {
      expect(EXPORT_COLUMNS[t], t).toBeDefined();
      expect(Object.values(EXPORT_COLUMNS[t]).includes("exported"), `${t} has an exported column`).toBe(true);
    }
  });

  /** The words of a query that break the allow-list: a column that is secret or left out in every table of the query that has it. */
  function offending(q: string): string[] {
    return columnsRead(q)
      .filter(({ word, tables }) => {
        const classes = tables.map((t) => EXPORT_COLUMNS[t][word]);
        return !classes.some((c) => c === "exported" || c === "filter") || classes.includes("secret");
      })
      .map((x) => x.word);
  }

  it("every column a query names is `exported` or `filter` in a table of that query, and none is secret there", () => {
    for (const q of queries) expect(offending(q), q.slice(0, 80)).toEqual([]);
  });

  it("no secret column name appears anywhere in the export code (comments stripped), from the allow-list, not from a hand-kept list", () => {
    for (const [t, cols] of Object.entries(EXPORT_COLUMNS)) {
      for (const [c, cls] of Object.entries(cols)) {
        if (cls !== "secret") continue;
        // a secret column that shares its name with an exported column of another table cannot be policed by name (none does today)
        const shared = Object.entries(EXPORT_COLUMNS).some(([t2, c2]) => t2 !== t && (c2[c] === "exported" || c2[c] === "filter"));
        if (shared) continue;
        // `key` and `value` (the generic settings store) are ordinary words in code; that table is policed by the table check above
        if (c === "key" || c === "value" || c === "id") continue;
        // `last_error` is also the name of a CSV header here (the scrubbed sentence of the last try, built from publish_attempts.error_message);
        // as a quoted header it is not a read of alerts.last_error, and any other use of the word still fails.
        const text = c === "last_error" ? code.replace(/"last_error"/g, '""') : code;
        expect(text, `export.ts names ${t}.${c}`).not.toMatch(new RegExp(`\\b${c}\\b`));
      }
    }
  });

  it("the query scan has teeth: a secret column, a left-out column and a read of the users password hash are all caught", () => {
    expect(offending("select id, access_token_enc from connections where workspace_id = $1")).toEqual(["access_token_enc"]);
    expect(offending("select id, user_id from posts where workspace_id = $1")).toEqual(["user_id"]);
    expect(offending("select timezone, password_hash from users where id = $1 and workspace_id = $2")).toEqual(["password_hash"]);
    expect(offending("select a.id, a.est_cost_micro_usd from publish_attempts a where a.workspace_id = $1")).toEqual(["id", "est_cost_micro_usd"]);
    expect(offending("select timezone from users where id = $1 and workspace_id = $2")).toEqual([]);
  });
});
