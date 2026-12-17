import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { encrypt } from "@/lib/crypto";
import { exportCsv, exportJson, loadExport } from "@/lib/export";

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
    await pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, $3, 'TOP SECRET OF SOMEONE ELSE')", [otherWs, ou.rows[0].id, randomUUID()]);

    const data = await loadExport({ workspaceId: ws, userId: p.userId }, new Date("2026-12-17T08:00:00Z"));
    json = exportJson(data);
    csv = exportCsv(data);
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

  it("neither the JSON nor the CSV contains any seeded secret value (token, ciphertext, hash, key, app password)", () => {
    for (const [file, text] of [["json", json], ["csv", csv]] as const) {
      const leaked = Object.entries(secrets).filter(([, v]) => v && text.includes(v)).map(([n]) => n);
      expect(leaked, `${file} leaks`).toEqual([]);
    }
  });

  it("neither file has the SHAPE of a secret (hash, token, key, webhook, long blob), whatever it is called", () => {
    expect(findSecretShapes(json), "json").toEqual([]);
    expect(findSecretShapes(csv), "csv").toEqual([]);
  });

  it("no key in the JSON is named like a secret", () => {
    const names = [...keyNames(JSON.parse(json))].filter((k) => SECRET_KEY_NAMES.test(k));
    expect(names).toEqual([]);
    const header = csv.replace(/^\uFEFF/, "").split("\r\n")[0].split(",");
    expect(header.filter((h) => SECRET_KEY_NAMES.test(h))).toEqual([]);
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
    expect(JSON.parse(json).posts).toHaveLength(3);
  });

  it("the CSV has one line per platform of each post and the text survives (quotes, comma, line break, emoji)", () => {
    const body = csv.replace(/^\uFEFF/, "");
    expect(body.split("\r\n")[0]).toContain("post_id,post_created_at,post_text,variant_id,platform");
    expect(body).toContain('"He said ""ship it"", then\nleft \u{1F680}"');
  });
});
