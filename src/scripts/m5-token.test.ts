// Tests for scripts/m5-token.mjs (S-095, design test 45 and the secret rules of 62/64).
// The script runs for real as a child process. LinkedIn is a fake HTTP server on 127.0.0.1;
// the real LinkedIn is never contacted. The "browser" is this test.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawn, execFileSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

const REPO = path.resolve(__dirname, "..", "..");
const SCRIPT = path.join(REPO, "scripts", "m5-token.mjs");

// Obviously fake values, each one unique so a leak can be found by plain substring search.
// They are BUILT AT RUN TIME: a literal `client_secret = "FAKE-..."` in a test file is exactly what the repo's
// secret scan (.gitleaks.toml, rule spectravo-client-secret-assignment) exists to catch, and an allowlist entry
// for a test file would be the wrong fix. The run-time uuid also makes each run's values unique.
const uid = randomUUID();
const CLIENT_ID = ["fake", "client", "id", uid.slice(0, 8)].join("-");
const CLIENT_SECRET = ["FAKE", "SECRET", uid, "never-print-me"].join("-");
const CODE = ["FAKE", "CODE", uid.slice(0, 18), "never-print-me"].join("-");
const TOKEN = ["AQ", "FAKE", "TOKEN", uid.slice(0, 18), "never-print-me", "ZZ"].join("-");
const SECRETS = [CLIENT_SECRET, CODE, TOKEN];

type Seen = { method: string; url: string; body: string };
type Fake = { base: string; seen: Seen[]; revokeStatus: number; tokenDelayMs: number; close: () => Promise<void> };

async function startFake(): Promise<Fake> {
  const fake = { seen: [] as Seen[], revokeStatus: 200, tokenDelayMs: 0 } as Fake;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      fake.seen.push({ method: req.method ?? "", url: req.url ?? "", body });
      const url = new URL(req.url ?? "/", "http://fake");
      if (req.method === "GET" && url.pathname === "/oauth/v2/authorization") {
        // What LinkedIn does after consent: send the browser back with code + the same state.
        const back = new URL(url.searchParams.get("redirect_uri") ?? "");
        back.searchParams.set("code", CODE);
        back.searchParams.set("state", url.searchParams.get("state") ?? "");
        res.writeHead(302, { location: back.toString() });
        return res.end();
      }
      const form = new URLSearchParams(body);
      if (req.method === "POST" && url.pathname === "/oauth/v2/accessToken") {
        const ok =
          form.get("grant_type") === "authorization_code" && form.get("code") === CODE &&
          form.get("client_id") === CLIENT_ID && form.get("client_secret") === CLIENT_SECRET;
        setTimeout(() => {
          res.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
          res.end(JSON.stringify(ok
            ? { access_token: TOKEN, expires_in: 5184000, scope: "openid,profile,w_member_social" }
            : { error: "invalid_request", error_description: `bad request, you sent ${CLIENT_SECRET}` }));
        }, fake.tokenDelayMs);
        return;
      }
      if (req.method === "POST" && url.pathname === "/oauth/v2/revoke") {
        res.writeHead(fake.revokeStatus);
        return res.end(JSON.stringify({ echo: form.get("token") })); // a hostile body that repeats the token
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  fake.base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
  fake.close = () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); });
  return fake;
}

async function freePort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const p = (s.address() as net.AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return p;
}

type Run = { child: ChildProcessWithoutNullStreams; argv: string[]; out: () => string; err: () => string; exit: Promise<number | null> };

function run(argv: string[], env: Record<string, string | undefined>): Run {
  const clean = { ...process.env } as Record<string, string | undefined>;
  for (const k of Object.keys(clean)) if (k.startsWith("M5_") || k === "NODE_ENV") delete clean[k];
  const child = spawn(process.execPath, [SCRIPT, ...argv], { env: { ...clean, ...env } as NodeJS.ProcessEnv });
  let o = "", e = "";
  child.stdout.on("data", (c) => (o += c));
  child.stderr.on("data", (c) => (e += c));
  const exit = new Promise<number | null>((r) => child.on("close", (code) => r(code)));
  return { child, argv, out: () => o, err: () => e, exit };
}

async function until(cond: () => boolean, what: string, ms = 8000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

const authUrlOf = (r: Run) => r.out().split("\n").find((l) => l.startsWith("http"))!;

// GET with a chosen Host header (fetch will not let us set one), so a callback for
// "localhost" can be delivered to 127.0.0.1 deterministically.
function get(port: number, p: string, hostHeader: string): Promise<{ status: number }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: p, headers: { host: hostHeader }, agent: false }, (res) => {
      res.resume();
      res.on("end", () => resolve({ status: res.statusCode ?? 0 }));
    });
    req.on("error", reject);
    req.end();
  });
}

describe("scripts/m5-token.mjs (against a fake LinkedIn)", () => {
  let fake: Fake;
  let port: number;
  let dir: string;
  let env: Record<string, string>;
  let file: string;

  beforeEach(async () => {
    fake = await startFake();
    port = await freePort();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "m5-token-test-"));
    file = path.join(dir, "linkedin.json");
    env = {
      NODE_ENV: "test", M5_TEST_BASE: fake.base, M5_TEST_DIR: dir, M5_TEST_PORT: String(port),
      M5_CLIENT_ID: CLIENT_ID, M5_CLIENT_SECRET: CLIENT_SECRET,
    };
  });
  afterEach(async () => {
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Start the script, act as the browser (authorize at the fake, follow its redirect to the callback). */
  async function connect(args: string[] = [], tamper?: (callback: URL) => void) {
    const r = run(args, env);
    await until(() => r.out().includes("Waiting for ONE callback"), "script to listen");
    const authRes = await fetch(authUrlOf(r), { redirect: "manual" });
    const callback = new URL(authRes.headers.get("location")!);
    tamper?.(callback);
    const host = args.includes("localhost") ? `localhost:${port}` : `127.0.0.1:${port}`;
    const cb = await get(port, callback.pathname + callback.search, host);
    return { r, callback, cb };
  }

  const noSecretIn = (r: Run) => {
    const all = [r.out(), r.err(), r.argv.join(" ")].join("\n");
    for (const s of SECRETS) expect(all, `leaked ${s.slice(0, 8)}...`).not.toContain(s);
  };

  it("happy path: prints only the one sentence, nothing secret reaches stdout, stderr or argv", async () => {
    const { r, cb } = await connect();
    expect(cb.status).toBe(200);
    expect(await r.exit).toBe(0);
    expect(r.out()).toMatch(/token saved \(ends \.\.ZZ\), expires in 5184000 s\n$/);
    expect(r.err()).toBe("");
    noSecretIn(r);
    // The authorize request: the right scopes and a state, no secret in any URL the script used.
    const authorize = new URL(fake.seen.find((s) => s.url.startsWith("/oauth/v2/authorization"))!.url, "http://x");
    expect(authorize.searchParams.get("scope")).toBe("openid profile w_member_social");
    expect(fake.seen.find((s) => s.url.startsWith("/oauth/v2/authorization"))!.url).toContain("scope=openid%20profile%20w_member_social");
    expect(authorize.searchParams.get("response_type")).toBe("code");
    expect(authorize.searchParams.get("state")).toMatch(/^[0-9a-f]{32}$/);
    const exchange = fake.seen.find((s) => s.url === "/oauth/v2/accessToken")!;
    expect(exchange.method).toBe("POST");
    expect(new URLSearchParams(exchange.body).get("client_secret")).toBe(CLIENT_SECRET); // in the body ...
    for (const s of fake.seen) for (const x of [CLIENT_SECRET, TOKEN]) expect(s.url).not.toContain(x); // ... never in a URL
  });

  it("saves the token OUTSIDE the repo, user-only (test 45)", async () => {
    const { r } = await connect();
    await r.exit;
    expect(fs.existsSync(file)).toBe(true);
    expect(path.relative(REPO, file).startsWith("..")).toBe(true);
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(saved.access_token).toBe(TOKEN);
    expect(JSON.stringify(saved)).not.toContain(CLIENT_SECRET);
    if (process.platform === "win32") {
      const acl = execFileSync("icacls", [file], { encoding: "utf8" });
      console.log(`[icacls ${path.basename(file)}]\n${acl.trim()}`);
      expect(acl).not.toMatch(/Everyone|BUILTIN\\Users|Authenticated Users/i);
      const principals = acl.split(/\r?\n/).filter((l) => /:\(/.test(l));
      expect(principals).toHaveLength(1);
    } else {
      expect(fs.statSync(file).mode & 0o077).toBe(0);
      expect(fs.statSync(dir).mode & 0o077).toBe(0);
    }
  });

  it("refuses a token folder inside the repo", async () => {
    const r = run([], { ...env, M5_TEST_DIR: path.join(REPO, ".spectravo-m5") });
    expect(await r.exit).toBe(1);
    expect(r.err()).toContain("inside the repo");
    expect(fs.existsSync(path.join(REPO, ".spectravo-m5"))).toBe(false);
  });

  it("a state mismatch is refused: no token exchange, no file", async () => {
    const { r } = await connect([], (cb) => cb.searchParams.set("state", "forged-state"));
    expect(await r.exit).toBe(1);
    expect(r.err()).toContain("state did not match");
    expect(fake.seen.some((s) => s.url === "/oauth/v2/accessToken")).toBe(false);
    expect(fs.existsSync(file)).toBe(false);
    noSecretIn(r);
  });

  it("a callback with no state is refused too", async () => {
    const { r } = await connect([], (cb) => cb.searchParams.delete("state"));
    expect(await r.exit).toBe(1);
    expect(fake.seen.some((s) => s.url === "/oauth/v2/accessToken")).toBe(false);
  });

  it("the listener closes after ONE callback (checked while the exchange is still in flight)", async () => {
    fake.tokenDelayMs = 1500;
    const { r, callback } = await connect();
    // The script is now waiting for the slow token endpoint, so the process is still alive:
    // the port must already refuse connections, and a replayed callback must not get through.
    await expect(get(port, callback.pathname + callback.search, `127.0.0.1:${port}`)).rejects.toMatchObject({ code: "ECONNREFUSED" });
    expect(r.child.exitCode).toBeNull();
    expect(await r.exit).toBe(0);
    expect(fake.seen.filter((s) => s.url === "/oauth/v2/accessToken")).toHaveLength(1);
  });

  it("a stray request (wrong path, wrong Host) does not use up the one shot", async () => {
    const r = run([], env);
    await until(() => r.out().includes("Waiting for ONE callback"), "script to listen");
    expect((await get(port, "/favicon.ico", `127.0.0.1:${port}`)).status).toBe(404);
    const authRes = await fetch(authUrlOf(r), { redirect: "manual" });
    const cbUrl = new URL(authRes.headers.get("location")!);
    const path_ = cbUrl.pathname + cbUrl.search;
    expect((await get(port, path_, `evil.example:${port}`)).status).toBe(404); // DNS-rebinding style Host
    expect((await get(port, path_, `127.0.0.1:${port}`)).status).toBe(200);
    expect(await r.exit).toBe(0);
  });

  it("--redirect-host localhost uses http://localhost:<port>/... as the redirect URI", async () => {
    const { r } = await connect(["--redirect-host", "localhost"]);
    expect(await r.exit).toBe(0);
    const uri = new URL(fake.seen.find((s) => s.url.startsWith("/oauth/v2/authorization"))!.url, "http://x").searchParams.get("redirect_uri");
    expect(uri).toBe(`http://localhost:${port}/api/oauth/linkedin/callback`);
    expect(new URLSearchParams(fake.seen.find((s) => s.url === "/oauth/v2/accessToken")!.body).get("redirect_uri")).toBe(uri);
  });

  it("a failed exchange prints a fixed sentence, never the response body, and saves nothing", async () => {
    env.M5_CLIENT_SECRET = "wrong-" + CLIENT_SECRET; // the fake answers 401 and its body repeats the secret it saw
    const { r } = await connect();
    expect(await r.exit).toBe(1);
    expect(r.err()).toContain("token exchange failed (HTTP 401, error: invalid_request)");
    expect(r.out() + r.err()).not.toContain("bad request");
    expect(r.out() + r.err()).not.toContain("wrong-");
    expect(fs.existsSync(file)).toBe(false);
  });

  it("--cleanup revokes at LinkedIn, deletes the file, and prints no secret (test 45: file gone)", async () => {
    const c = await connect();
    await c.r.exit;
    expect(fs.existsSync(file)).toBe(true);
    const r = run(["--cleanup"], env);
    expect(await r.exit).toBe(0);
    expect(fs.existsSync(file)).toBe(false);
    expect(r.out()).toContain("revoked at LinkedIn; token file deleted (gone)");
    noSecretIn(r);
    const revoke = fake.seen.find((s) => s.url === "/oauth/v2/revoke")!;
    expect(new URLSearchParams(revoke.body).get("token")).toBe(TOKEN); // body, not URL
  });

  it("--cleanup with a failing revoke still deletes the file, says so, and exits 2", async () => {
    await (await connect()).r.exit;
    fake.revokeStatus = 500;
    const r = run(["--cleanup"], env);
    expect(await r.exit).toBe(2);
    expect(fs.existsSync(file)).toBe(false);
    expect(r.out()).toContain("revoke FAILED (HTTP 500)");
    expect(r.out()).toContain("Permitted services");
    noSecretIn(r);
  });

  it("--cleanup with no file has nothing to do", async () => {
    const r = run(["--cleanup"], env);
    expect(await r.exit).toBe(0);
    expect(r.out()).toContain("nothing to clean up");
    expect(fake.seen).toHaveLength(0);
  });

  it("credentials come from the environment only: missing env is named, an argument secret is refused and not echoed", async () => {
    const a = run([], { ...env, M5_CLIENT_ID: undefined, M5_CLIENT_SECRET: undefined });
    expect(await a.exit).toBe(1);
    expect(a.err()).toContain("M5_CLIENT_ID and M5_CLIENT_SECRET");
    const b = run(["--client-secret", CLIENT_SECRET], env);
    expect(await b.exit).toBe(1);
    expect(b.err()).toContain("never from arguments");
    expect(b.out() + b.err()).not.toContain(CLIENT_SECRET); // the refusal does not echo what was typed
    const c = run(["--redirect-host", "evil.example"], env);
    expect(await c.exit).toBe(1);
    expect(fake.seen).toHaveLength(0);
  });

  it("the test overrides are ignored unless NODE_ENV=test (a stray variable cannot redirect the secret)", async () => {
    const r = run([], { ...env, NODE_ENV: undefined, M5_TEST_PORT: undefined });
    try {
      await until(() => /^https?:\/\//m.test(r.out()) || r.child.exitCode !== null, "script to print the URL");
      expect(authUrlOf(r)).toMatch(/^https:\/\/www\.linkedin\.com\/oauth\/v2\/authorization\?/);
      expect(r.out()).toContain("127.0.0.1:3100"); // the port override was ignored too
    } finally {
      r.child.kill();
      await r.exit;
    }
    expect(fake.seen).toHaveLength(0);
    expect(fs.readdirSync(dir)).toHaveLength(0);
  });
});

describe("test 45: the token file path and the repo", () => {
  it("the token folder is gitignored and nothing under .spectravo-m5/ is tracked", () => {
    expect(execFileSync("git", ["ls-files", ".spectravo-m5/"], { cwd: REPO, encoding: "utf8" }).trim()).toBe("");
    // exit status 0 = "this path is ignored"
    execFileSync("git", ["check-ignore", "-q", ".spectravo-m5/linkedin.json"], { cwd: REPO });
  });

  // Token-shaped strings that must never sit in a fixture or in the script itself.
  const TOKEN_SHAPES: [string, RegExp][] = [
    ["Bearer value", /Bearer\s+[A-Za-z0-9._~+/=-]{10,}/],
    ["JWT", /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/],
    ["LinkedIn-style token", /\bAQ[A-Za-z0-9_-]{30,}/],
    ["access_token value", /"?access_token"?\s*[:=]\s*"?[A-Za-z0-9._~+/-]{12,}/],
    ["refresh_token value", /"?refresh_token"?\s*[:=]\s*"?[A-Za-z0-9._~+/-]{12,}/],
    ["client_secret value", /client_secret"?\s*[:=]\s*"[^"]{8,}"/],
  ];
  const hits = (text: string) => TOKEN_SHAPES.filter(([, re]) => re.test(text)).map(([n]) => n);

  it("the grep has teeth: it flags a token endpoint success body and a Bearer line", () => {
    expect(hits(JSON.stringify({ access_token: TOKEN, expires_in: 5184000 }))).toContain("access_token value");
    expect(hits(`Authorization: Bearer ${TOKEN}`)).toContain("Bearer value");
    expect(hits("a normal sentence about tokens")).toEqual([]);
  });

  it("no fixture contains a token endpoint success body or a token shape (zero fixtures today passes)", () => {
    const root = path.join(REPO, "src", "providers", "fixtures");
    const files: string[] = [];
    const walk = (d: string) => {
      if (!fs.existsSync(d)) return;
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else files.push(p);
      }
    };
    walk(root);
    for (const f of files) expect(hits(fs.readFileSync(f, "utf8")), path.relative(REPO, f)).toEqual([]);
  });

  it("the script itself holds no token-shaped literal", () => {
    expect(hits(fs.readFileSync(SCRIPT, "utf8"))).toEqual([]);
  });
});
