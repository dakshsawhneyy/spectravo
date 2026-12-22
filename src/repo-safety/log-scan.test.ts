import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import util from "node:util";
import { describe, expect, it } from "vitest";
import pg from "pg";

// S-136 step 6 (static half): "never logged" re-checked over the WHOLE app as it is now (after M3-M4), not just the M1/M2 slice.
//   1. every console.* call in shipped code (src, not tests, not test-support) is listed here with the reason it is safe; a new one fails
//      this test until somebody looks at it and adds it;
//   2. no call names a secret-looking thing (token, password, secret, key, cookie, authorization, jwt, credential, webhook) in its arguments;
//   3. the one place that prints a whole error OBJECT (migrate, worker start) is safe because the database driver's errors carry no
//      credentials: checked against the real driver with a made-up password in the connection string.
// The behavioural half (real flows with fake credentials, output captured and grepped) is src/lib/secrets-reverify.int.test.ts.

const root = path.resolve(__dirname, "../..");
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(path.join(d, n)).isDirectory() ? walk(path.join(d, n)) : [path.join(d, n)]));
const shipped = walk(path.join(root, "src"))
  .map((f) => path.relative(root, f).split(path.sep).join("/"))
  .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.ts$/.test(f) && !f.startsWith("src/test-support/"));

type Call = { file: string; line: number; text: string };
function calls(): Call[] {
  const out: Call[] = [];
  for (const f of shipped) {
    const src = readFileSync(path.join(root, f), "utf8");
    const re = /console\.(?:log|error|warn|info|debug)\(/g;
    for (const m of src.matchAll(re)) {
      // the call's text: up to the matching close paren (strings and template literals are good enough for this code base)
      let depth = 0;
      let i = m.index! + m[0].length - 1;
      const start = i;
      for (; i < src.length; i++) {
        if (src[i] === "(") depth++;
        else if (src[i] === ")" && --depth === 0) break;
      }
      out.push({ file: f, line: src.slice(0, m.index!).split("\n").length, text: src.slice(start, i + 1) });
    }
  }
  return out;
}

// file -> number of console calls it may have, and why they are safe. The test fails if the number changes: look, then update.
const ALLOWED: Record<string, { count: number; why: string }> = {
  "src/app/api/health/route.ts": { count: 1, why: "driver error name, code and message of a failed `select 1` (no query text, no credentials: see the driver check below)" },
  "src/app/api/hello/route.ts": { count: 1, why: "err.message of the queue send" },
  "src/db/migrate.ts": { count: 4, why: "fixed phrases; the folder path; the failure prints the error object (driver errors carry no credentials: checked below)" },
  "src/lib/alerts.ts": { count: 1, why: "a fixed phrase naming WHICH setting is wrong, never its value (the comment on the line says so)" },
  "src/lib/boot-check.ts": { count: 1, why: "M5: the refusal to start in a deployment mode this build does not have: the fixed sentence 'spectravo: refusing to start.' plus the mode error's own message (it names the setting and the allowed values, never a secret); the line is printed once and the process exits 1 (src/worker/boot-refusal.test.ts, scripts/check-callback-logging.mjs)" },
  "src/lib/check-by-hand.ts": { count: 1, why: "M5a A5: err.message of a database client (the same line as drafts.ts and move-to-scheduled.ts)" },
  "src/lib/db.ts": { count: 1, why: "err.message of an idle pool connection" },
  "src/lib/drafts.ts": { count: 1, why: "err.message of a database client" },
  "src/lib/login-limit.ts": { count: 1, why: "one fixed sentence, once per process, naming the configured TRUSTED_PROXY_HOPS number (no header value, no address) when a request carries fewer X-Forwarded-For entries than that" },
  "src/lib/move-to-scheduled.ts": { count: 1, why: "err.message of a database client" },
  "src/lib/oauth/callback-route.ts": { count: 1, why: "M5: one fixed sentence when the OAuth callback throws, plus the error's CLASS NAME only (never the message, the `code`, the `state` or the URL: scripts/check-callback-logging.mjs fails the build if any of them reaches a log)" },
  "src/lib/queue.ts": { count: 1, why: "err.message of pg-boss" },
  "src/lib/text-mode.ts": { count: 1, why: "err.message of a database client" },
  "src/lib/two-factor.ts": { count: 1, why: "a fixed phrase when the saved authenticator key cannot be decrypted (no value in it)" },
  "src/worker/index.ts": { count: 6, why: "fixed phrases, job names, err.message; the start failure prints the error object (driver errors carry no credentials: checked below)" },
  "src/worker/jobs/hello.ts": { count: 1, why: "a job id" },
  "src/worker/jobs/health.ts": { count: 6, why: "M5a A3 + S-165 F3: the platform name and connection/variant ids, a day count, counts of posts given back or Missed, err.message of a database client, a numeric summary; no token, no account name (the health job reads no credential at all)" },
  "src/worker/jobs/publish.ts": { count: 3, why: "variant ids, attempt number, the outcome word, err.message (provider errors are fixed sentences, tested in the integration half)" },
  "src/worker/jobs/resolve-unknown.ts": { count: 2, why: "attempt id, err.message, a numeric summary" },
  "src/worker/jobs/send-alerts.ts": { count: 3, why: "the alert kind and channel, the try count, result.error (a fixed phrase: dispatchAlerts keeps only fixed words)" },
  "src/worker/jobs/sweep-due.ts": { count: 3, why: "variant ids, a timestamp, err.message, a numeric summary" },
};

describe("S-136 step 6: every console call in shipped code is accounted for", () => {
  const all = calls();

  it("the scan finds the calls (it is not silently empty)", () => {
    expect(all.length).toBeGreaterThanOrEqual(25);
  });

  it("the files that log, and how many calls each has, are exactly the reviewed list", () => {
    const seen: Record<string, number> = {};
    for (const c of all) seen[c.file] = (seen[c.file] ?? 0) + 1;
    expect(seen).toEqual(Object.fromEntries(Object.entries(ALLOWED).map(([f, v]) => [f, v.count])));
  });

  it("no console call mentions a secret-looking name in its arguments", () => {
    const bad = all.filter((c) => /\b(token|password|passwd|secret|apikey|api_key|encryption_key|cookie|authorization|bearer|jwt|credential|webhook|ntfy|session)\w*/i.test(c.text.replace(/"[^"]*"|`[^`]*`/g, (s) => (/\$\{/.test(s) ? s : ""))));
    expect(bad.map((c) => `${c.file}:${c.line} ${c.text.slice(0, 80)}`)).toEqual([]);
  });

  it("nothing prints the environment, a request, headers or cookies as a whole", () => {
    const bad = all.filter((c) => /process\.env|\brequest\b|\breq\b|headers|cookies|JSON\.stringify\((?!summary)/i.test(c.text));
    expect(bad.map((c) => `${c.file}:${c.line} ${c.text.slice(0, 80)}`)).toEqual([]);
  });

  it("nothing in shipped code writes to stdout/stderr by another route (process.stdout/stderr.write, debugger)", () => {
    const bad = shipped.filter((f) => /process\.(stdout|stderr)\.write|\bdebugger\b/.test(readFileSync(path.join(root, f), "utf8")));
    expect(bad).toEqual([]);
  });
});

describe("S-136 step 6: the database driver's errors carry no credentials (so printing the whole error is safe)", () => {
  const secret = "ZzMadeUpPw0rd9Qx";
  const url = process.env.TEST_DATABASE_URL;

  async function failure(connectionString: string) {
    const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 2500 });
    try {
      await pool.query("select 1");
      return null;
    } catch (e) {
      return e as Error;
    } finally {
      await pool.end().catch(() => {});
    }
  }
  const cases: Array<[string, string]> = [
    ["nothing listens on the port", `postgres://spectravo:${secret}@127.0.0.1:1/spectravo`],
    ["a malformed URL", `postgres://spectravo:${secret}@host:notaport/spectravo`],
    ["a broken percent-escape in the password", `postgres://spectravo:${secret}%ZZ@127.0.0.1:1/spectravo`],
  ];
  for (const [name, cs] of cases) {
    it(`${name}: neither the message nor the full printed error contains the password`, async () => {
      const e = await failure(cs);
      expect(e).not.toBeNull();
      expect(String(e!.message)).not.toContain(secret);
      expect(util.inspect(e, { depth: 6 })).not.toContain(secret);
    });
  }
  it.skipIf(!url)("a real server refusing the password: same", async () => {
    const u = new URL(url!);
    const e = await failure(`postgres://${u.username}:${secret}@${u.host}${u.pathname}`);
    expect(e).not.toBeNull();
    expect(e!.message).toMatch(/password authentication failed/);
    expect(util.inspect(e, { depth: 6 })).not.toContain(secret);
  });
});
