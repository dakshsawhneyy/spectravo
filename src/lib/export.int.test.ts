import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { encrypt } from "@/lib/crypto";
import { collectExport, CSV_COLUMNS_BY_TABLE, CSV_TABLES, type CsvTable } from "@/lib/export";
import { parseCsv } from "@/test-support/csv-parse";

// M6 (S-146): the export of a REAL database, and the test that no secret is in it.
// Real Postgres; skipped when TEST_DATABASE_URL is not set (CI sets it).
const url = process.env.TEST_DATABASE_URL;

// A token-shaped string for the planted leaks, joined at run time: a literal one in the source is (rightly) flagged by the repository secret scan.
const FAKE_JWT = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjMifQ", "c2lnbmF0dXJl"].join(".");

// ---- the grep: shapes a secret has, whatever it is called ---------------------------------------------------------------
const SECRET_SHAPES: Array<[string, RegExp]> = [
  ["a password hash (scrypt$...)", /scrypt\$/i],
  ["a JSON web token (eyJ...)", /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/],
  ["a bearer token", /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/i],
  ["a private key or certificate", /-----BEGIN [A-Z ]*(PRIVATE KEY|CERTIFICATE)/],
  ["an API key (sk-, ghp_, xox..., AKIA...)", /\b(?:sk-|ghp_|gho_|xox[abprs]-|AKIA)[A-Za-z0-9_-]{12,}/],
  ["a Discord webhook address", /discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\//i],
  ["a long unbroken blob (base64 / hex, 40+ characters)", /[A-Za-z0-9+/=_-]{40,}/],
];
const SECRET_KEY_NAMES = /token|secret|password|passwd|hash|cipher|credential|cookie|session|totp|recovery|encrypt|key_?version|api_?key|apikey|webhook/i;

/** Names of the secret shapes found in `text` (never the content). */
function findSecretShapes(text: string): string[] {
  // A platform's own link (https://x.com/<handle>/status/<18 digits>) is a long unbroken run of letters, digits, / and _, but it is a
  // public address, not a secret: it is taken out for the blob rule only. Every other rule still sees it.
  const withoutLinks = text.replace(/https?:\/\/[^\s"',)]+/g, "<link>");
  return SECRET_SHAPES.filter(([name, re]) => re.test(name.startsWith("a long unbroken blob") ? withoutLinks : text)).map(([name]) => name);
}
function keyNames(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const v of value) keyNames(v, out);
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) { out.add(k); keyNames(v, out); }
  return out;
}

describe("the secret grep itself has teeth", () => {
  it("finds each shape in a planted leak, and nothing in ordinary export text", () => {
    const leaks: Record<string, string> = {
      "a password hash (scrypt$...)": 'x "scrypt$16384$8$1$c2FsdA==$aGFzaA==" y',
      "a JSON web token (eyJ...)": FAKE_JWT,
      "a bearer token": "Authorization: Bearer abcdefgh12345678",
      "a private key or certificate": "-----BEGIN PRIVATE KEY-----",
      "an API key (sk-, ghp_, xox..., AKIA...)": "key sk-abcdefghijklmnop1234",
      "a Discord webhook address": "https://discord.com/api/webhooks/123/abc",
      "a long unbroken blob (base64 / hex, 40+ characters)": "blob " + "A1b2".repeat(12),
    };
    for (const [name, text] of Object.entries(leaks)) expect(findSecretShapes(text), name).toContain(name);
    expect(findSecretShapes('{"id":"3bf64ddc-b166-4003-98c6-65a0c82c12c7","text":"Shipped the week view","link":"https://bsky.app/profile/me.test/post/3k44"}')).toEqual([]);
    // a real X link has a long path: not a secret. The same run of characters outside a link IS flagged, and a blob stuck in a CSV cell too.
    expect(findSecretShapes('"link": "https://x.com/demo_example/status/100000000000000001",')).toEqual([]);
    expect(findSecretShapes("someone_example/status/100000000000000001 and more text")).toEqual(["a long unbroken blob (base64 / hex, 40+ characters)"]);
    expect(findSecretShapes(`a,b,${"Zm9vYmFy".repeat(8)},c`)).toEqual(["a long unbroken blob (base64 / hex, 40+ characters)"]);
    expect(findSecretShapes(`"link": "https://evil.example/?k=${FAKE_JWT}"`)).toContain("a JSON web token (eyJ...)");
  });
});

describe.skipIf(!url)("export of a real database (Postgres)", () => {
  let p: Pipeline;
  let otherWs: string;
  const secrets: Record<string, string> = {};
  let json = "";
  let csv = "";
  const csvTables = {} as Record<CsvTable, string>;
  let hostileVariantId = "";

  beforeAll(async () => {
    for (const m of ["log", "warn", "info"] as const) vi.spyOn(console, m).mockImplementation(() => {});
    p = await setupPipeline();
    const pool = p.pool;
    const ws = p.workspaceId;

    // --- a connection with real, encrypted tokens (the plaintext and the stored ciphertext are both "secrets" here)
    const c = await pool.query("select access_token_enc, refresh_token_enc from connections where id = $1", [p.connectionId]);
    secrets["connection access ciphertext"] = c.rows[0].access_token_enc;
    secrets["connection refresh ciphertext"] = c.rows[0].refresh_token_enc;
    const login = await (await import("@/providers")).getProvider("bluesky")!.validate({ identifier: p.fake.handle, secret: p.fake.appPassword });
    if (!login.ok) throw new Error("fake login failed");
    secrets["connection access token"] = login.credentials.accessToken;
    secrets["connection refresh token"] = login.credentials.refreshToken;
    secrets["the app password"] = p.fake.appPassword;
    secrets["the encryption key"] = process.env.ENCRYPTION_KEY ?? "";

    // --- the account's password hash, a session, an app's client secret, a pending connect
    const hash = `scrypt$16384$8$1$${randomBytes(16).toString("base64")}$${randomBytes(32).toString("base64")}`;
    await pool.query("update users set password_hash = $2, display_name = 'Tester' where id = $1", [p.userId, hash]);
    secrets["password hash"] = hash;
    const sessionHash = randomBytes(32).toString("hex");
    await pool.query("insert into sessions (workspace_id, user_id, token_hash, expires_at) values ($1, $2, $3, now() + interval '1 day')", [ws, p.userId, sessionHash]);
    secrets["session token hash"] = sessionHash;
    const clientSecret = `cs-${randomBytes(18).toString("hex")}`;
    const encApp = encrypt(clientSecret, `platform_app:${ws}:x:client_secret`);
    await pool.query("insert into platform_apps (workspace_id, platform, client_id, client_secret_enc, key_version, redirect_uri) values ($1, 'x', 'client-id-public', $2, $3, 'http://localhost:3000/api/oauth/x/callback')", [ws, encApp.ciphertext, encApp.keyVersion]);
    secrets["client secret"] = clientSecret;
    secrets["client secret ciphertext"] = encApp.ciphertext;
    const stateHash = randomBytes(32).toString("hex");
    const verifier = encrypt(randomBytes(32).toString("base64url"), `oauth_state:${stateHash}:verifier`);
    await pool.query(
      "insert into oauth_states (workspace_id, user_id, platform, state_hash, code_verifier_enc, key_version, redirect_uri, purpose, expires_at) values ($1, $2, 'x', $3, $4, $5, 'http://localhost:3000/api/oauth/x/callback', 'connect', now() + interval '10 minutes')",
      [ws, p.userId, stateHash, verifier.ciphertext, verifier.keyVersion],
    );
    secrets["oauth state hash"] = stateHash;
    secrets["oauth verifier ciphertext"] = verifier.ciphertext;

    // --- the security branch's tables, when this database has them (after the two branches meet)
    const has = async (table: string, column?: string) =>
      ((await pool.query(column ? "select 1 from information_schema.columns where table_name = $1 and column_name = $2" : "select 1 from information_schema.tables where table_name = $1", column ? [table, column] : [table])).rowCount ?? 0) > 0;
    if (await has("users", "totp_secret_enc")) {
      const totp = encrypt(randomBytes(20).toString("base64"), `user:${p.userId}:totp_secret`);
      await pool.query("update users set totp_secret_enc = $2, totp_key_version = $3, totp_enabled_at = now() where id = $1", [p.userId, totp.ciphertext, totp.keyVersion]);
      secrets["two-factor secret"] = totp.ciphertext;
    }
    if (await has("recovery_codes")) {
      const codeHash = randomBytes(32).toString("hex");
      await pool.query("insert into recovery_codes (workspace_id, user_id, code_hash) values ($1, $2, $3)", [ws, p.userId, codeHash]);
      secrets["recovery code hash"] = codeHash;
    }
    if (await has("known_browsers")) {
      const kb = randomBytes(32).toString("hex");
      await pool.query("insert into known_browsers (workspace_id, user_id, token_hash, expires_at) values ($1, $2, $3, now() + interval '1 day')", [ws, p.userId, kb]);
      secrets["known browser hash"] = kb;
    }

    // --- real content: a live post, a failed one whose error text carries a token (it must come out scrubbed), a copy and a suggestion
    const mk = async (body: string, status: string, extra: { publishedAt?: Date; url?: string; error?: string; text?: string } = {}) => {
      const post = await pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, $3, $4) returning id", [ws, p.userId, randomUUID(), body]);
      const v = await pool.query(
        `insert into post_variants (workspace_id, post_id, connection_id, body, status, scheduled_at, scheduled_timezone, published_at, external_url, external_post_id)
         values ($1, $2, $3, $4, $5, $6, 'Asia/Kolkata', $7, $8, $9) returning id`,
        [ws, post.rows[0].id, p.connectionId, extra.text ?? body, status, new Date("2026-12-16T09:00:00Z"), extra.publishedAt ?? null, extra.url ?? null, extra.url ? "rk-live" : null],
      );
      const id = v.rows[0].id as string;
      if (extra.error) {
        await pool.query("insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, error_code, error_message) values ($1, $2, 1, $3, 'failed', 'rejected', $4)", [ws, id, `${id}:1`, extra.error]);
      }
      return { postId: post.rows[0].id as string, variantId: id };
    };
    await mk('He said "ship it", then\nleft \u{1F680}', "published", { publishedAt: new Date("2026-12-16T09:00:05Z"), url: "https://bsky.app/profile/me.test/post/3k44" });
    await mk("Same post on X, with a long link", "published", { publishedAt: new Date("2026-12-16T09:00:06Z"), url: "https://x.com/demo_example/status/100000000000000001" });
    const leakyError = `Bluesky refused: Bearer abcdefgh12345678xyz and ${FAKE_JWT}`;
    const failed = await mk("This one failed", "failed", { error: leakyError });
    await pool.query("insert into variant_copies (workspace_id, post_variant_id, text) values ($1, $2, 'copied text')", [ws, failed.variantId]);
    await pool.query(
      "insert into variant_suggestions (workspace_id, post_variant_id, source, producer, base_text, suggested_text, content_hash) values ($1, $2, 'rules', 'fit@1', 'base', 'shorter', $3)",
      [ws, failed.variantId, randomBytes(8).toString("hex")],
    );
    await pool.query("insert into alerts (workspace_id, post_variant_id, kind, channel, dedupe_key, last_error) values ($1, $2, 'failed', 'ntfy', $3, 'HTTP 429')", [ws, failed.variantId, `k-${randomUUID()}`]);

    // --- another workspace's post: never in this export
    const o = await pool.query("insert into workspaces (name) values ('m6 export other') returning id");
    otherWs = o.rows[0].id as string;
    const ou = await pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [otherWs, `m6x-${randomUUID()}@example.test`]);
    const otherPost = await pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, $3, 'TOP SECRET OF SOMEONE ELSE') returning id", [otherWs, ou.rows[0].id, randomUUID()]);
    // ...with a variant and publish attempts of its own (S-157, S-156 finding 4 / E2): the attempts table is read by a query with its own
    // workspace filter, and only a row of ANOTHER workspace can show whether that filter is there.
    const otherConn = await pool.query(
      "insert into connections (workspace_id, user_id, platform, external_account_id, account_label, access_token_enc, key_version) values ($1, $2, 'bluesky', 'other-did', 'other.example.test', 'not-a-real-ciphertext', 1) returning id",
      [otherWs, ou.rows[0].id],
    );
    const otherVariant = await pool.query(
      "insert into post_variants (workspace_id, post_id, connection_id, body, status, scheduled_at, scheduled_timezone) values ($1, $2, $3, 'TOP SECRET OF SOMEONE ELSE', 'failed', $4, 'UTC') returning id",
      [otherWs, otherPost.rows[0].id, otherConn.rows[0].id, new Date("2026-12-16T09:30:00Z")],
    );
    for (const n of [1, 2]) {
      await pool.query(
        "insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, error_code, error_message) values ($1, $2, $3, $4, 'failed', 'OTHERWS_CODE', 'OTHERWS_ATTEMPT_TEXT')",
        [otherWs, otherVariant.rows[0].id, n, `${otherVariant.rows[0].id}:${n}`],
      );
    }

    // --- a hostile text in every place a spreadsheet would read it: it must come out of every CSV table defanged
    const evilPost = await mk("=HYPERLINK(\"http://evil.example\",\"x\")", "failed", { error: "@SUM(1+1) refused" });
    await pool.query("update post_variants set scheduled_timezone = '-1+1' where id = $1", [evilPost.variantId]);
    await pool.query("update connections set account_label = '+evil.test' where id = $1", [p.connectionId]);

    const now = new Date("2026-12-17T08:00:00Z");
    const who = { workspaceId: ws, userId: p.userId };
    json = await collectExport(who, { format: "json" }, now);
    csv = await collectExport(who, { format: "csv", table: "posts" }, now);
    for (const table of CSV_TABLES) csvTables[table] = await collectExport(who, { format: "csv", table }, now);
    hostileVariantId = evilPost.variantId;
  }, 90_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    if (otherWs) await p.pool.query("delete from workspaces where id = $1", [otherWs]);
    await p?.cleanup();
  }, 60_000);

  it("seeded every kind of secret the database can hold (so the grep below is not empty)", async () => {
    const names = Object.keys(secrets);
    expect(names.length).toBeGreaterThanOrEqual(12);
    for (const [name, value] of Object.entries(secrets)) expect(value.length, name).toBeGreaterThanOrEqual(16);
    // after the security branch is merged this database also has the two-factor and known-browser tables: they must have been seeded too
    const sec = await p.pool.query("select 1 from information_schema.tables where table_name = 'recovery_codes'");
    if ((sec.rowCount ?? 0) > 0) expect(names).toEqual(expect.arrayContaining(["two-factor secret", "recovery code hash", "known browser hash"]));
  });

  it("neither the JSON nor any CSV table contains any seeded secret value (token, ciphertext, hash, key, app password)", () => {
    for (const [file, text] of [["json", json], ...Object.entries(csvTables)] as Array<[string, string]>) {
      const leaked = Object.entries(secrets).filter(([, v]) => v && text.includes(v)).map(([n]) => n);
      expect(leaked, `${file} leaks`).toEqual([]);
    }
  });

  it("neither file has the SHAPE of a secret (hash, token, key, webhook, long blob), whatever it is called", () => {
    expect(findSecretShapes(json), "json").toEqual([]);
    for (const [table, text] of Object.entries(csvTables)) expect(findSecretShapes(text), `csv ${table}`).toEqual([]);
  });

  it("no key in the JSON is named like a secret, and no CSV table has a column named like one", () => {
    const names = [...keyNames(JSON.parse(json))].filter((k) => SECRET_KEY_NAMES.test(k));
    expect(names).toEqual([]);
    for (const [table, text] of Object.entries(csvTables)) {
      const header = text.replace(/^\uFEFF/, "").split("\r\n")[0].split(",");
      expect(header.filter((h) => SECRET_KEY_NAMES.test(h)), `csv ${table}`).toEqual([]);
    }
  });

  it("a token that a failure message carried is scrubbed out of the export", () => {
    expect(json).toContain("Bluesky refused: [hidden] and [hidden]");
    expect(json).not.toContain("abcdefgh12345678xyz");
    expect(csv).toContain("[hidden]");
  });

  it("has the person's content: posts, each platform's text, status, times, the live link, the account NAME, copies and suggestions", () => {
    const d = JSON.parse(json);
    expect(d.format).toBe("spectravo-export");
    expect(d.timezone).toBe("UTC");
    expect(d.accounts).toHaveLength(1);
    expect(Object.keys(d.accounts[0]).sort()).toEqual(["account", "connectedAt", "loginEndsAt", "platform", "status"]);
    expect(d.accounts[0].platform).toBe("bluesky");
    const live = d.posts.find((x: { text: string }) => x.text.startsWith("He said"));
    expect(live.text).toBe('He said "ship it", then\nleft \u{1F680}');
    expect(live.variants[0]).toMatchObject({ status: "published", platform: "bluesky", link: "https://bsky.app/profile/me.test/post/3k44", scheduledAt: "2026-12-16T09:00:00.000Z", scheduledTimezone: "Asia/Kolkata", publishedAt: "2026-12-16T09:00:05.000Z" });
    const failed = d.posts.find((x: { text: string }) => x.text === "This one failed").variants[0];
    expect(failed.attempts).toHaveLength(1);
    expect(failed.attempts[0]).toMatchObject({ number: 1, status: "failed", errorCode: "rejected" });
    expect(failed.copies.map((c: { text: string }) => c.text)).toEqual(["copied text"]);
    expect(failed.suggestions.map((s: { suggestedText: string }) => s.suggestedText)).toEqual(["shorter"]);
  });

  it("does not hold another workspace's data", () => {
    expect(json).not.toContain("TOP SECRET OF SOMEONE ELSE");
    expect(csv).not.toContain("TOP SECRET OF SOMEONE ELSE");
    expect(JSON.parse(json).posts).toHaveLength(4);
  });

  it("S-157: another workspace's publish attempts are in no file (the attempts table has its own workspace filter, and this is the test that sees it)", async () => {
    const other = await p.pool.query("select count(*)::int as n from publish_attempts where workspace_id = $1", [otherWs]);
    expect(other.rows[0].n).toBe(2); // the seed really is there
    for (const [file, text] of [["json", json], ["csv posts", csv], ...Object.entries(csvTables)] as Array<[string, string]>) {
      expect(text, file).not.toContain("OTHERWS_ATTEMPT_TEXT");
      expect(text, file).not.toContain("OTHERWS_CODE");
      expect(text, file).not.toContain("TOP SECRET OF SOMEONE ELSE");
    }
    // and this workspace's attempts table still has exactly its own rows (the failed post, and the hostile one)
    const mine = await p.pool.query("select count(*)::int as n from publish_attempts where workspace_id = $1", [p.workspaceId]);
    expect(parseCsv(csvTables.attempts)).toHaveLength(mine.rows[0].n + 1); // + header
  });

  it("the CSV has one line per platform of each post and the text survives (quotes, comma, line break, emoji)", () => {
    const body = csv.replace(/^\uFEFF/, "");
    expect(body.split("\r\n")[0]).toContain("post_id,post_created_at,post_text,variant_id,platform");
    expect(body).toContain('"He said ""ship it"", then\nleft \u{1F680}"');
  });

  // ---- the other tables, the formula defence end to end, and the bounded batches --------------------------------------
  const col = (table: CsvTable, name: string) => CSV_COLUMNS_BY_TABLE[table].indexOf(name);

  it("every CSV table has its header and one line per row, and every line has the header's width", () => {
    const rows = Object.fromEntries(CSV_TABLES.map((t) => [t, parseCsv(csvTables[t])])) as Record<CsvTable, string[][]>;
    for (const t of CSV_TABLES) {
      expect(rows[t][0], t).toEqual([...CSV_COLUMNS_BY_TABLE[t]]);
      for (const r of rows[t]) expect(r, t).toHaveLength(CSV_COLUMNS_BY_TABLE[t].length);
    }
    expect(rows.posts).toHaveLength(1 + 4); // four posts, one version each
    expect(rows.schedule).toHaveLength(1 + 4); // all four have a scheduled time
    expect(rows.attempts).toHaveLength(1 + 2); // the two failed ones tried once
    expect(rows.accounts).toHaveLength(1 + 1);
    expect(rows.accounts[1][col("accounts", "platform")]).toBe("bluesky");
  });

  it("the attempts table is a summary: number, status, times, a scrubbed sentence; the live link", () => {
    const rows = parseCsv(csvTables.attempts).slice(1);
    const leaky = rows.find((r) => r[col("attempts", "error_message")].startsWith("Bluesky refused"))!;
    expect(leaky[col("attempts", "error_message")]).toBe("Bluesky refused: [hidden] and [hidden]");
    expect(leaky[col("attempts", "attempt")]).toBe("1");
    expect(leaky[col("attempts", "status")]).toBe("failed");
    expect(leaky[col("attempts", "error_code")]).toBe("rejected");
  });

  it("a text a spreadsheet would run is defanged in EVERY table that carries it (post, zone, error sentence, account name)", () => {
    const cell = (t: CsvTable, name: string, pick: (r: string[]) => boolean = () => true) => parseCsv(csvTables[t]).slice(1).find(pick)![col(t, name)];
    expect(cell("posts", "post_text", (r) => r[3] === hostileVariantId)).toBe("'=HYPERLINK(\"http://evil.example\",\"x\")");
    expect(cell("posts", "text", (r) => r[3] === hostileVariantId)).toBe("'=HYPERLINK(\"http://evil.example\",\"x\")");
    expect(cell("posts", "last_error", (r) => r[3] === hostileVariantId)).toBe("'@SUM(1+1) refused");
    expect(cell("posts", "account")).toBe("'+evil.test");
    expect(cell("schedule", "scheduled_timezone", (r) => r[1] === hostileVariantId)).toBe("'-1+1");
    expect(cell("schedule", "text", (r) => r[1] === hostileVariantId)).toBe("'=HYPERLINK(\"http://evil.example\",\"x\")");
    expect(cell("attempts", "error_message", (r) => r[1] === hostileVariantId)).toBe("'@SUM(1+1) refused");
    expect(cell("accounts", "account")).toBe("'+evil.test");
    // and no cell in any table starts with a formula character any more
    for (const t of CSV_TABLES) for (const r of parseCsv(csvTables[t]).slice(1)) for (const c of r) expect(c, `${t}: ${c.slice(0, 20)}`).not.toMatch(/^[=+\-@\t\r]/);
  });

  it("JSON keeps the text exactly (only the spreadsheet files are defended)", () => {
    const d = JSON.parse(json);
    expect(d.posts.find((x: { id: string }) => x.id).text).toBeTruthy();
    expect(d.posts.some((x: { text: string }) => x.text === '=HYPERLINK("http://evil.example","x")')).toBe(true);
    expect(d.accounts[0].account).toBe("+evil.test");
  });

  it("small batches give byte-for-byte the same files as big ones, and no query reads more rows than a batch", async () => {
    const who = { workspaceId: p.workspaceId, userId: p.userId };
    const now = new Date("2026-12-17T08:00:00Z");
    const big = 200;
    for (const size of [1, 2, 3]) {
      const seen: number[] = [];
      const db = { query: async (t: string, v?: unknown[]) => { const r = await p.pool.query(t, v); if (/from posts|from publish_attempts a/.test(t)) seen.push(r.rows.length); return r; } };
      const reqs = [{ format: "json" as const }, ...CSV_TABLES.map((table) => ({ format: "csv" as const, table }))];
      for (const req of reqs) {
        const small = await collectExport(who, req, now, { batchSize: size, db });
        const whole = await collectExport(who, req, now, { batchSize: big });
        expect(small, `${JSON.stringify(req)} at ${size}`).toBe(whole);
      }
      expect(Math.max(...seen), `batch ${size}`).toBeLessThanOrEqual(size);
    }
  });

  it("a long history streams in pages: 1,000 posts created in the same instant, none lost or doubled, no page over 200 rows", async () => {
    const o = await p.pool.query("insert into workspaces (name) values ('m6 export bulk') returning id");
    const bulkWs = o.rows[0].id as string;
    try {
      const u = await p.pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [bulkWs, `m6b-${randomUUID()}@example.test`]);
      // one statement = one transaction = ONE created_at for all 1,000 rows: the paging has to tell them apart by id
      await p.pool.query(
        "insert into posts (workspace_id, user_id, client_request_id, body) select $1, $2, gen_random_uuid(), 'bulk post ' || g from generate_series(1, 1000) g",
        [bulkWs, u.rows[0].id],
      );
      await p.pool.query("insert into post_variants (workspace_id, post_id, pending_platform, body, status) select workspace_id, id, 'bluesky', body, 'draft' from posts where workspace_id = $1", [bulkWs]);
      const pages: number[] = [];
      const db = { query: async (t: string, v?: unknown[]) => { const r = await p.pool.query(t, v); if (/from posts\s+where workspace_id/.test(t)) pages.push(r.rows.length); return r; } };
      const who = { workspaceId: bulkWs, userId: u.rows[0].id as string };
      const cut = new Date(Date.now() + 60_000);
      const out = await collectExport(who, { format: "csv", table: "posts" }, cut, { db });
      const rows = parseCsv(out).slice(1);
      expect(rows).toHaveLength(1000);
      expect(new Set(rows.map((r) => r[0])).size).toBe(1000);
      expect(pages).toEqual([200, 200, 200, 200, 200, 0]);
      const doc = JSON.parse(await collectExport(who, { format: "json" }, cut, { db }));
      expect(doc.posts).toHaveLength(1000);
      expect(new Set(doc.posts.map((x: { id: string }) => x.id)).size).toBe(1000);
    } finally {
      await p.pool.query("delete from workspaces where id = $1", [bulkWs]);
    }
  }, 60_000);

  it("a post made after the export started is not in it", async () => {
    const who = { workspaceId: p.workspaceId, userId: p.userId };
    const early = await collectExport(who, { format: "json" }, new Date(), { cut: new Date("2020-01-01T00:00:00Z") });
    expect(JSON.parse(early).posts).toHaveLength(0);
    expect(early).toMatch(/"posts": \[\]\n\}\n$/);
  });
});
