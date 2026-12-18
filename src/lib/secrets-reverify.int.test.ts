import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { assertNoSecrets, captureOutput } from "@/test-support/no-secrets";
import { FakeAlertEndpoint } from "@/test-support/fake-alert-endpoint";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";

// S-136 step 6 (behavioural half): RE-VERIFY, on the code as it is after M3-M4 and this branch, two promises from M1/M2:
//   A. a token is bound to its own row AND column (copy it anywhere else and it will not decrypt), and is never plaintext in the database;
//   B. no secret reaches a log line, a stored error message, an alert, or a redirect, in real flows against the fake servers,
//      INCLUDING when the platform itself echoes our token back in an error answer.
// Everything secret in here is made up for this run. Real Postgres + fake Bluesky + fake alert endpoint. Skipped without TEST_DATABASE_URL.
const url = process.env.TEST_DATABASE_URL;

const browser = vi.hoisted(() => ({ jar: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (browser.jar.has(name) ? { name, value: browser.jar.get(name)! } : undefined),
    set: (name: string, value: string) => void browser.jar.set(name, value),
    delete: (name: string) => void browser.jar.delete(name),
  }),
  headers: async () => ({ get: () => null }),
}));

describe("S-136 step 6: every encrypt/decrypt call site passes a context (the row/column binding)", () => {
  const NATURAL_KEY_CONTEXTS = [
    { file: "src/lib/oauth/state-store.ts", call: /verifierContext\(hash\)/, definedIn: "src/lib/oauth/state.ts", definition: "export const verifierContext = (stateHash: string) => `oauth_state:${stateHash}:verifier`;" },
    { file: "src/lib/platform-apps.ts", call: /appSecretContext\(workspaceId, platform\)/, definedIn: "src/lib/platform-apps.ts", definition: "export const appSecretContext = (workspaceId: string, platform: string) => `platform_app:${workspaceId}:${platform}:client_secret`;" },
  ];
  const root = path.resolve(__dirname, "../..");
  const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(path.join(d, n)).isDirectory() ? walk(path.join(d, n)) : [path.join(d, n)]));
  it("outside crypto.ts and the tests, no call to encrypt( or decrypt( omits the context argument, and contexts name the row id", () => {
    const sites: string[] = [];
    const bad: string[] = [];
    for (const f of walk(path.join(root, "src"))) {
      const rel = path.relative(root, f).split(path.sep).join("/");
      if (!/\.(ts|tsx)$/.test(rel) || /\.test\.ts$/.test(rel) || rel === "src/lib/crypto.ts" || rel.startsWith("src/test-support/")) continue;
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(/(?<![\w.])(encrypt|decrypt)\(([^\n]*)/g)) {
        if (/^\s*\*|^\s*\/\//.test(src.slice(src.lastIndexOf("\n", m.index!) + 1, m.index!))) continue; // inside a comment line
        sites.push(`${rel}: ${m[0].trim()}`);
        if (/ctx\w+\(\w+(\.\w+)?\)/.test(m[2])) continue; // the rule: the context names the row id
        // S-142 (merge with m5-engine, S-140 N2): the M5 tables bind to their NATURAL KEY instead, on purpose: it is known BEFORE the row exists, so
        // the secret can be encrypted before the upsert with no "AAD names an id that is not there yet" race (S-135 A1-A3). Two named exceptions,
        // each only in its own file and only with its own helper; the helpers themselves are pinned below.
        const exception = NATURAL_KEY_CONTEXTS.find((e) => e.file === rel && e.call.test(m[2]));
        if (!exception) bad.push(`${rel}: ${m[0].trim()}`);
      }
    }
    expect(sites.length).toBeGreaterThanOrEqual(6);
    expect(bad).toEqual([]);
    // the exceptions are exactly these four call sites (2 files x encrypt + decrypt), nothing more
    const viaException = sites.filter((s) => NATURAL_KEY_CONTEXTS.some((e) => s.startsWith(`${e.file}: `) && e.call.test(s)));
    expect(viaException).toHaveLength(4);
    // the helpers bind what the exception says they bind: the platform and the workspace (or the state hash), and a column name, so a secret
    // copied to another workspace, platform or column does not decrypt
    for (const e of NATURAL_KEY_CONTEXTS) expect(readFileSync(path.join(root, e.definedIn), "utf8"), e.definedIn).toContain(e.definition);
    const connections = readFileSync(path.join(root, "src/lib/connections.ts"), "utf8");
    expect(connections).toContain("`connection:${id}:access`");
    expect(connections).toContain("`connection:${id}:refresh`");
  });
});

describe.skipIf(!url)("S-136 step 6: encryption binding and no secrets in logs, on the whole app (real Postgres, fake servers)", () => {
  let p: Pipeline;
  let alert: FakeAlertEndpoint;
  let crypto: typeof import("@/lib/crypto");
  let conns: typeof import("@/lib/connections");
  let auth: typeof import("@/lib/auth");
  const savedEnv: Record<string, string | undefined> = {};
  const userPassword = `user-pw-${randomBytes(6).toString("hex")}`;
  const wrongApp = `wrong-app-pw-${randomBytes(6).toString("hex")}`;
  const typedWrong = `typed-wrong-pw-${randomBytes(6).toString("hex")}`;

  const rowOf = async (id: string) => (await p.pool.query("select * from connections where id = $1", [id])).rows[0] as import("@/lib/connections").ConnectionRow;

  beforeAll(async () => {
    for (const k of ["DISCORD_WEBHOOK_URL", "APP_BASE_URL", "NTFY_TOPIC", "NTFY_URL", "NTFY_TOKEN"]) savedEnv[k] = process.env[k];
    alert = new FakeAlertEndpoint();
    await alert.start();
    process.env.DISCORD_WEBHOOK_URL = alert.webhookUrl;
    process.env.APP_BASE_URL = "http://localhost:3000";
    delete process.env.NTFY_TOPIC;
    p = await setupPipeline();
    crypto = await import("@/lib/crypto");
    conns = await import("@/lib/connections");
    auth = await import("@/lib/auth");
    await p.pool.query("update users set password_hash = $2 where id = $1", [p.userId, await auth.hashPassword(userPassword)]);
  }, 60_000);

  afterAll(async () => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await p?.pool.query("delete from login_attempts");
    await p?.pool.query("delete from alerts where workspace_id = $1", [p.workspaceId]).catch(() => {});
    await alert?.stop();
    await p?.cleanup();
  }, 60_000);

  // ---- A. row and column binding ---------------------------------------------------------------------------------------

  describe("A. a token is bound to its own row and column", () => {
    it("the database holds no plaintext token: neither the raw columns nor their base64 decoding contain it", async () => {
      const row = await rowOf(p.connectionId);
      const plain = conns.credentialsFromRow(row);
      expect(plain.accessToken.length).toBeGreaterThan(20);
      for (const [col, tok] of [["access_token_enc", plain.accessToken], ["refresh_token_enc", plain.refreshToken]] as const) {
        const stored = row[col]!;
        expect(stored, col).not.toContain(tok);
        expect(Buffer.from(stored, "base64").toString("latin1"), col).not.toContain(tok);
        expect(Buffer.from(stored, "base64").toString("latin1"), col).not.toContain(tok.split(".")[1]); // not even the payload part of the JWT
      }
    });

    it("decrypts with its own row id and column, and with nothing else (wrong row, wrong column, no context, wrong key version)", async () => {
      const row = await rowOf(p.connectionId);
      const kv = row.key_version;
      const own = `connection:${row.id}:access`;
      expect(crypto.decrypt(row.access_token_enc, kv, own)).toContain(".");
      const other = (await p.pool.query("select gen_random_uuid() as id")).rows[0].id as string;
      for (const [label, ctx] of [
        ["another row's id", `connection:${other}:access`],
        ["the refresh column's context", `connection:${row.id}:refresh`],
        ["no context at all", undefined],
        ["a different shape", `access:${row.id}`],
        ["the id without the column", `connection:${row.id}`],
      ] as const) {
        expect(() => crypto.decrypt(row.access_token_enc, kv, ctx), label).toThrow(/Could not decrypt/);
      }
      expect(() => crypto.decrypt(row.access_token_enc, kv + 1, own)).toThrow(/key version/);
    });

    it("a ciphertext moved to another row (the swap an attacker with database write access would try) does not decrypt, and says nothing about the token", async () => {
      const second = await conns.saveConnection({
        workspaceId: p.workspaceId,
        userId: p.userId,
        platform: "bluesky",
        credentials: { accessToken: `second-access-${randomBytes(12).toString("hex")}`, refreshToken: `second-refresh-${randomBytes(12).toString("hex")}`, accountId: "did:plc:second00000000000000000000", accountLabel: "second.test" },
      });
      const a = await rowOf(p.connectionId);
      const b = await rowOf(second);
      const plainA = conns.credentialsFromRow(a);
      try {
        await p.pool.query("update connections set access_token_enc = $2 where id = $1", [a.id, b.access_token_enc]);
        const swapped = await rowOf(a.id);
        let message = "";
        try {
          conns.credentialsFromRow(swapped);
        } catch (e) {
          message = (e as Error).message;
        }
        expect(message).toMatch(/Could not decrypt/);
        assertNoSecrets(message, { access: plainA.accessToken, refresh: plainA.refreshToken, second: conns.credentialsFromRow(b).accessToken }, "the decrypt error");
      } finally {
        await p.pool.query("update connections set access_token_enc = $2 where id = $1", [a.id, a.access_token_enc]);
      }
      expect(conns.credentialsFromRow(await rowOf(a.id)).accessToken).toBe(plainA.accessToken);
    });

    it("the access ciphertext copied into the refresh column of the SAME row does not decrypt either", async () => {
      const a = await rowOf(p.connectionId);
      try {
        await p.pool.query("update connections set refresh_token_enc = access_token_enc where id = $1", [a.id]);
        const moved = await rowOf(a.id);
        expect(() => conns.credentialsFromRow(moved)).toThrow(/Could not decrypt/);
      } finally {
        await p.pool.query("update connections set refresh_token_enc = $2 where id = $1", [a.id, a.refresh_token_enc]);
      }
    });

    it("one flipped bit anywhere in the stored value is detected", async () => {
      const a = await rowOf(p.connectionId);
      const raw = Buffer.from(a.access_token_enc, "base64");
      for (const at of [0, 12, 20, raw.length - 1]) {
        const t = Buffer.from(raw);
        t[at] ^= 1;
        expect(() => crypto.decrypt(t.toString("base64"), a.key_version, `connection:${a.id}:access`), `byte ${at}`).toThrow(/Could not decrypt/);
      }
    });

    it("tokens saved again (a refresh) are bound to the same row and are different ciphertext (fresh IV)", async () => {
      const before = await rowOf(p.connectionId);
      const plain = conns.credentialsFromRow(before);
      await conns.saveRenewedCredentials(p.connectionId, p.workspaceId, plain);
      const after = await rowOf(p.connectionId);
      expect(after.access_token_enc).not.toBe(before.access_token_enc);
      expect(conns.credentialsFromRow(after).accessToken).toBe(plain.accessToken);
    });
  });

  // ---- B. no secrets in logs, errors, alerts, redirects -------------------------------------------------------------------

  describe("B. real flows with fake credentials: nothing secret is printed, stored as text, sent in an alert or put in a redirect", () => {
    it("connect, publish (ok, platform error that ECHOES our token, expired token + refresh, lost answer), alerts, sign-in, lockout, session, logout", async () => {
      const dbPassword = decodeURIComponent(new URL(url!).password);
      const row0 = await rowOf(p.connectionId);
      const creds = conns.credentialsFromRow(row0);
      const issuedBefore = p.fake.issued.length;
      const sessionToken: string[] = [];
      const visible: string[] = []; // every string a person (or the browser) is shown by these flows

      const cap = captureOutput();
      try {
        // 1. connect: wrong app password, the main password (must be refused), the right one
        for (const typed of [wrongApp, p.fake.mainPassword, p.fake.appPassword]) {
          visible.push(await (await import("@/lib/connect-flow")).connectAndReturn({ userId: p.userId, workspaceId: p.workspaceId }, { handle: p.fake.handle, appPassword: typed, next: "" }));
        }

        // 2. a normal publish
        const ok = await p.scheduled("a normal post", -1000);
        await p.publish.publishVariant(ok.variantId);

        // 3. the platform answers an error and ECHOES the tokens it was sent (in body and header). (It never sees the app password on this call.)
        const live = conns.credentialsFromRow(await rowOf(p.connectionId));
        for (const status of [500, 400, 401, 429]) {
          p.fake.createRecordBehavior = {
            status,
            body: { error: status === 400 ? "InvalidRequest" : "SomethingFailed", message: `echo ${live.accessToken} and ${live.refreshToken} and Bearer ${live.accessToken}` },
            headers: { "x-echo": live.accessToken, "retry-after": "1" },
          };
          const v = await p.scheduled(`error ${status}`, -1000);
          await p.publish.publishVariant(v.variantId);
        }
        p.fake.createRecordBehavior = "ok";

        // 4. an expired access token: the provider refreshes with the refresh token
        p.fake.expiredAccess.add(conns.credentialsFromRow(await rowOf(p.connectionId)).accessToken);
        const refreshed = await p.scheduled("after a refresh", -1000);
        await p.publish.publishVariant(refreshed.variantId);

        // 5. an answer that never comes (unknown outcome) and the resolver that looks it up
        p.fake.createRecordBehavior = "drop";
        const lost = await p.scheduled("lost answer", -1000);
        await p.publish.publishVariant(lost.variantId);
        p.fake.createRecordBehavior = "ok";
        await p.resolve.resolveUnknownAttempts();
        await p.sweep.sweepDue();

        // 6. alerts go out through the real sender to the fake endpoint, once healthy and once failing
        const { readAlertConfig } = await import("@/lib/alerts");
        const config = readAlertConfig({ DISCORD_WEBHOOK_URL: alert.webhookUrl, APP_BASE_URL: "http://localhost:3000" });
        await p.dispatch.dispatchAlerts(undefined, config);
        alert.behavior = { status: 500 };
        await p.pool.query("update alerts set status = 'pending', next_try_at = now() where workspace_id = $1 and status in ('sent','retrying')", [p.workspaceId]).catch(() => {});
        await p.dispatch.dispatchAlerts(undefined, config);
        alert.behavior = "ok";

        // 7. sign-in: wrong password x5, then locked, then (after the window) the right one, a session, a logout
        await p.pool.query("delete from login_attempts");
        const email = (await p.pool.query("select email from users where id = $1", [p.userId])).rows[0].email as string;
        for (let i = 0; i < 6; i++) await auth.signIn(email, typedWrong, "203.0.113.7");
        await p.pool.query("delete from login_attempts");
        const who = await auth.signIn(email, userPassword, "203.0.113.7");
        expect(who.kind).toBe("ok");
        if (who.kind === "ok") {
          await auth.startSession(who.userId, who.workspaceId);
          sessionToken.push(browser.jar.get(auth.SESSION_COOKIE)!);
          await auth.endSession();
        }
      } finally {
        cap.restore();
        p.fake.createRecordBehavior = "ok";
        alert.behavior = "ok";
      }

      // Every secret of this run, by label. (Values shorter than 4 characters are ignored by the harness.)
      const secrets: Record<string, string> = {
        "the Bluesky app password": p.fake.appPassword,
        "the main password typed by mistake": p.fake.mainPassword,
        "a wrong app password": wrongApp,
        "a wrong Spectravo password": typedWrong,
        "the Spectravo password": userPassword,
        "the session token": sessionToken[0],
        "ENCRYPTION_KEY": process.env.ENCRYPTION_KEY!,
        "the database password": dbPassword,
        "the webhook token": alert.secretToken,
        "the first access token": creds.accessToken,
        "the first refresh token": creds.refreshToken,
      };
      p.fake.issued.forEach((t, i) => (secrets[`issued token #${i}`] = t));
      expect(p.fake.issued.length).toBeGreaterThan(issuedBefore); // the flows really did log in and refresh
      expect(sessionToken[0]).toMatch(/^[A-Za-z0-9_-]{43}$/);

      // 1) everything printed
      const printed = cap.text();
      expect(printed.length).toBeGreaterThan(50); // the worker did log (the capture works)
      assertNoSecrets(printed, secrets, "the captured log output");

      // 2) everything shown on screen by the connect flow
      assertNoSecrets(visible.join("\n"), secrets, "the connect redirects");
      expect(visible[0]).toMatch(/^\/\?c=/); // refused, with a fixed code
      expect(visible[2]).toMatch(/connected/);

      // 3) everything STORED as text: every column of every table (the encrypted columns are ciphertext, so a plaintext token there would be a leak)
      const tables = (await p.pool.query(`select table_schema, table_name from information_schema.tables where table_type = 'BASE TABLE' and table_schema in ('public', 'pgboss')`)).rows as Array<{ table_schema: string; table_name: string }>;
      expect(tables.length).toBeGreaterThan(10);
      const stored: string[] = [];
      const leakedIn: string[] = [];
      for (const t of tables) {
        const r = await p.pool.query(`select row_to_json(t)::text as j from "${t.table_schema}"."${t.table_name}" t`);
        const rows = r.rows.map((x) => x.j as string);
        // name the table and column (never the value) so a failure says where it sits
        for (const j of rows) {
          const obj = JSON.parse(j) as Record<string, unknown>;
          for (const [col, val] of Object.entries(obj)) {
            const text = typeof val === "string" ? val : JSON.stringify(val);
            for (const [label, value] of Object.entries(secrets)) if (value.length >= 4 && text?.includes(value)) leakedIn.push(`${label} in ${t.table_schema}.${t.table_name}.${col}`);
          }
        }
        stored.push(...rows);
      }
      expect(leakedIn).toEqual([]);
      assertNoSecrets(stored.join("\n"), secrets, "the whole database (every table, public and pgboss)");

      // 4) what the alerts SENT OUT (the body; the webhook address itself is the secret and is of course in the request path)
      expect(alert.received.length).toBeGreaterThan(0);
      assertNoSecrets(alert.received.map((r) => JSON.stringify(r.body)).join("\n"), secrets, "the alert messages sent to Discord");

      // 5) the error text the provider produced for the platform's answers
      const errs = (await p.pool.query("select error_message from publish_attempts where post_variant_id in (select id from post_variants where workspace_id = $1) and error_message is not null", [p.workspaceId])).rows.map((r) => r.error_message as string);
      expect(errs.length).toBeGreaterThanOrEqual(4); // the four forced errors were really recorded
      assertNoSecrets(errs.join("\n"), secrets, "the stored attempt errors");
    }, 120_000);
  });
});
