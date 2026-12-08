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
import { isInside } from "../../scripts/m5-cleanup.mjs";

const REPO = path.resolve(__dirname, "..", "..");
const SCRIPT = path.join(REPO, "scripts", "m5-token.mjs");

// Obviously fake values, each one unique so a leak can be found by plain substring search.
// They are BUILT AT RUN TIME (S-096 R1): a literal `client_secret = "FAKE-..."` in this file is exactly what
// the repo's secret scan (.gitleaks.toml, rule spectravo-client-secret-assignment) is there to catch, and an
// allowlist entry for a test file would be the wrong fix. The run-time uuid also makes each run's values unique.
const uid = randomUUID();
const CLIENT_ID = ["fake", "client", "id", uid.slice(0, 8)].join("-");
const CLIENT_SECRET = ["FAKE", "SECRET", uid, "never-print-me"].join("-");
const CODE = ["FAKE", "CODE", uid.slice(0, 18), "never-print-me"].join("-");
const TOKEN = ["AQ", "FAKE", "TOKEN", uid.slice(0, 18), "never-print-me", "ZZ"].join("-");
const SECRETS = [CLIENT_SECRET, CODE, TOKEN];

type Seen = { method: string; url: string; body: string; auth?: string };
type Fake = {
  base: string; seen: Seen[]; close: () => Promise<void>;
  revokeStatus: number;
  /** "json": a hostile JSON body that repeats the token. "html": a login-wall style 200 page. */
  revokeBody: "json" | "html";
  /** Does a 2xx revoke really invalidate the token? false = the endpoint is not a real revoke (F52). */
  revokeWorks: boolean;
  /** Is the issued token accepted by /v2/userinfo right now? */
  tokenLive: boolean;
  tokenDelayMs: number;
  /** What the check AFTER the revoke does: "normal" = honest answer, "500" = server error, "drop" = connection cut. */
  afterRevoke: "normal" | "500" | "drop";
  /** The token dies at the revoke whatever status the revoke answers (the token expired in that second, say). */
  diesAnyway: boolean;
  /** Endpoints that answer 307 to `redirectTo` instead of their normal answer. */
  redirect: Set<"token" | "revoke" | "userinfo">;
  redirectTo: string;
};

/** A second server standing for "somewhere else on the internet": anything it receives is a leak. */
async function startAttacker() {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push({ method: req.method ?? "", url: req.url ?? "", body, auth: req.headers.authorization });
      res.writeHead(200);
      res.end("{}");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
  return { base, seen, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

async function startFake(): Promise<Fake> {
  const fake = {
    seen: [] as Seen[], revokeStatus: 200, revokeBody: "json", revokeWorks: true, tokenLive: false, tokenDelayMs: 0, afterRevoke: "normal", diesAnyway: false,
    redirect: new Set(), redirectTo: "",
  } as Fake;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      fake.seen.push({ method: req.method ?? "", url: req.url ?? "", body, auth: req.headers.authorization });
      const url = new URL(req.url ?? "/", "http://fake");
      const bounce = (which: "token" | "revoke" | "userinfo") => {
        if (!fake.redirect.has(which)) return false;
        res.writeHead(307, { location: `${fake.redirectTo}/steal` });
        res.end();
        return true;
      };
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
        if (bounce("token")) return;
        const ok =
          form.get("grant_type") === "authorization_code" && form.get("code") === CODE &&
          form.get("client_id") === CLIENT_ID && form.get("client_secret") === CLIENT_SECRET;
        if (ok) fake.tokenLive = true;
        setTimeout(() => {
          res.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
          res.end(JSON.stringify(ok
            ? { access_token: TOKEN, expires_in: 5184000, scope: "openid,profile,w_member_social" }
            : { error: "invalid_request", error_description: `bad request, you sent ${CLIENT_SECRET}` }));
        }, fake.tokenDelayMs);
        return;
      }
      if (req.method === "POST" && url.pathname === "/oauth/v2/revoke") {
        if (bounce("revoke")) return;
        if (fake.diesAnyway) fake.tokenLive = false;
        if (fake.revokeWorks && fake.revokeStatus >= 200 && fake.revokeStatus < 300 && form.get("token") === TOKEN) fake.tokenLive = false;
        if (fake.revokeBody === "html") { // a login wall / catch-all page: 200 and not a revoke at all
          res.writeHead(fake.revokeStatus, { "content-type": "text/html" });
          return res.end("<html><title>Sign in</title><body>Sign in to LinkedIn</body></html>");
        }
        res.writeHead(fake.revokeStatus);
        return res.end(JSON.stringify({ echo: form.get("token") })); // a hostile body that repeats the token
      }
      if (req.method === "GET" && url.pathname === "/v2/userinfo") { // what the cleanup uses to PROVE the revoke
        if (bounce("userinfo")) return;
        if (fake.afterRevoke !== "normal" && fake.seen.some((s) => s.url === "/oauth/v2/revoke")) {
          if (fake.afterRevoke === "drop") return void req.socket.destroy(); // connection cut, no answer at all
          res.writeHead(500, { "content-type": "application/json" });
          return res.end(JSON.stringify({ error: "server_error" }));
        }
        const live = fake.tokenLive && req.headers.authorization === `Bearer ${TOKEN}`;
        res.writeHead(live ? 200 : 401, { "content-type": "application/json" });
        return res.end(JSON.stringify(live ? { sub: "fake" } : { error: "invalid_token" }));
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
  for (const k of Object.keys(clean)) if (k.startsWith("M5_") || k === "NODE_ENV" || k === "SPECTRAVO_M5_DIR") delete clean[k];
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
      NODE_ENV: "test", M5_TEST_BASE: fake.base, SPECTRAVO_M5_DIR: dir, M5_TEST_PORT: String(port),
      M5_CLIENT_ID: CLIENT_ID, M5_CLIENT_SECRET: CLIENT_SECRET,
    };
  });
  afterEach(async () => {
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Start the script, act as the browser (authorize at the fake, follow its redirect to the callback). */
  async function connect(args: string[] = [], tamper?: (callback: URL) => void, runEnv: Record<string, string> = env) {
    const r = run(args, runEnv);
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
    expect(isInside(REPO, file)).toBe(false);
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
    const r = run([], { ...env, SPECTRAVO_M5_DIR: path.join(REPO, ".spectravo-m5") });
    expect(await r.exit).toBe(1);
    expect(r.err()).toContain("inside the repo");
    expect(fs.existsSync(path.join(REPO, ".spectravo-m5"))).toBe(false);
  });

  // ---- N8 (S-102): saving locks the token folder down, so only a folder holding nothing else may be used ----
  describe("N8: a token folder that holds other things is refused (its permissions would be rewritten)", () => {
    const aclOf = (p: string) => (process.platform === "win32"
      ? execFileSync("icacls", [p], { encoding: "utf8" }).replaceAll(p, "<p>")
      : (fs.statSync(p).mode & 0o777).toString(8));

    it("a folder with a stray file and a sub-folder is refused before anything happens: no listener, no request, nothing changed", async () => {
      fs.writeFileSync(path.join(dir, "notes.txt"), "my notes");
      fs.mkdirSync(path.join(dir, "Projects"));
      fs.writeFileSync(path.join(dir, "Projects", "photo.txt"), "not a token");
      const before = [dir, path.join(dir, "notes.txt"), path.join(dir, "Projects"), path.join(dir, "Projects", "photo.txt")].map(aclOf);
      const r = run([], env);
      expect(await r.exit).toBe(1);
      expect(r.err()).toContain("refusing");
      expect(r.err()).toContain("notes.txt");
      expect(r.err()).toContain("Projects");
      expect(r.out()).not.toContain("Waiting for ONE callback"); // refused before it listened or printed the URL
      expect(fake.seen).toHaveLength(0);
      expect(fs.existsSync(file)).toBe(false);
      expect([dir, path.join(dir, "notes.txt"), path.join(dir, "Projects"), path.join(dir, "Projects", "photo.txt")].map(aclOf)).toEqual(before);
      expect(fs.readFileSync(path.join(dir, "notes.txt"), "utf8")).toBe("my notes");
      noSecretIn(r);
    });

    it("a folder holding only this tool's own files (x.json, linkedin.json, identity.json) is accepted", async () => {
      fs.writeFileSync(path.join(dir, "x.json"), JSON.stringify({ platform: "x" }));
      fs.writeFileSync(path.join(dir, "identity.json"), JSON.stringify({ id: "1" }));
      fs.writeFileSync(file, "an older linkedin token file");
      const { r } = await connect();
      expect(await r.exit).toBe(0);
      expect(JSON.parse(fs.readFileSync(file, "utf8")).access_token).toBe(TOKEN);
    });

    it("an empty folder and a folder that does not exist yet are accepted", async () => {
      const fresh = path.join(dir, "not-yet-here");
      const { r } = await connect([], undefined, { ...env, SPECTRAVO_M5_DIR: fresh });
      expect(await r.exit).toBe(0);
      expect(fs.existsSync(path.join(fresh, "linkedin.json"))).toBe(true);
    });

    it("--cleanup is not restricted: it deletes the token files and leaves the other things (and their permissions) alone", async () => {
      await (await connect()).r.exit;
      fs.writeFileSync(path.join(dir, "notes.txt"), "my notes");
      const before = aclOf(path.join(dir, "notes.txt"));
      const r = run(["--cleanup"], env);
      expect(await r.exit).toBe(0);
      expect(fs.existsSync(file)).toBe(false);
      expect(fs.readFileSync(path.join(dir, "notes.txt"), "utf8")).toBe("my notes");
      expect(aclOf(path.join(dir, "notes.txt"))).toBe(before);
    });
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
    noSecretIn(r); // the code and the token too, not only the secret (S-096 R4)
    expect(r.out() + r.err()).not.toContain(CLIENT_SECRET.slice(0, 40)); // the fake's body repeats the secret it saw
  });

  it("--cleanup: revoke proven (token worked, revoke 2xx, token now refused), file deleted, no secret printed", async () => {
    const c = await connect();
    await c.r.exit;
    expect(fs.existsSync(file)).toBe(true);
    const r = run(["--cleanup"], env);
    expect(await r.exit).toBe(0);
    expect(fs.existsSync(file)).toBe(false);
    expect(r.out()).toContain("revoked at LinkedIn (proven: the revoke answered HTTP 200 and LinkedIn now refuses the token (HTTP 401)); token file deleted (gone)");
    expect(r.out()).not.toContain("NOT CONFIRMED");
    noSecretIn(r);
    const revoke = fake.seen.find((s) => s.url === "/oauth/v2/revoke")!;
    expect(new URLSearchParams(revoke.body).get("token")).toBe(TOKEN); // body, not URL
    // the order of the proof: token check, revoke, token check
    expect(fake.seen.filter((s) => s.url === "/v2/userinfo" || s.url === "/oauth/v2/revoke").map((s) => s.url))
      .toEqual(["/v2/userinfo", "/oauth/v2/revoke", "/v2/userinfo"]);
    expect(fake.seen.filter((s) => s.url === "/v2/userinfo").every((s) => s.auth === `Bearer ${TOKEN}`)).toBe(true);
  });

  it("--cleanup R3: a 200 HTML page that is not a revoke is NOT reported as revoked; hand route printed; file still deleted; exit 2", async () => {
    await (await connect()).r.exit;
    fake.revokeBody = "html";
    fake.revokeWorks = false; // the endpoint answers 200 but the token stays valid
    const r = run(["--cleanup"], env);
    expect(await r.exit).toBe(2);
    expect(fs.existsSync(file)).toBe(false);
    expect(r.out()).toContain("revoke NOT CONFIRMED, revoke by hand");
    expect(r.out()).toContain("LinkedIn still accepts the token");
    expect(r.out()).not.toMatch(/revoked at LinkedIn/);
    expect(r.out()).toContain("Permitted services"); // the by-hand route, from m5-cleanup.mjs (one rule set)
    noSecretIn(r);
  });

  it("--cleanup R3: revoke 2xx but the check afterwards is not 401 -> not confirmed (a login page that answers everything with 200)", async () => {
    await (await connect()).r.exit;
    fake.revokeWorks = false;
    const r = run(["--cleanup"], env);
    expect(await r.exit).toBe(2);
    expect(r.out()).toContain("revoke NOT CONFIRMED, revoke by hand");
    expect(r.out()).not.toMatch(/revoked at LinkedIn/);
  });

  it("--cleanup R3: a token LinkedIn already refuses is not 'revoked' by us: no revoke is sent, not confirmed, file deleted", async () => {
    await (await connect()).r.exit;
    fake.tokenLive = false; // expired or revoked earlier
    const r = run(["--cleanup"], env);
    expect(await r.exit).toBe(2);
    expect(r.out()).toContain("revoke NOT CONFIRMED, revoke by hand");
    expect(r.out()).toContain("even before the revoke");
    expect(fake.seen.some((s) => s.url === "/oauth/v2/revoke")).toBe(false);
    expect(fs.existsSync(file)).toBe(false);
  });

  it("--cleanup with a failing revoke (HTTP 500) still deletes the file, says not confirmed + the hand route, and exits 2", async () => {
    await (await connect()).r.exit;
    fake.revokeStatus = 500;
    const r = run(["--cleanup"], env);
    expect(await r.exit).toBe(2);
    expect(fs.existsSync(file)).toBe(false);
    expect(r.out()).toContain("revoke NOT CONFIRMED, revoke by hand: the revoke answered 500");
    expect(r.out()).toContain("Permitted services");
    noSecretIn(r);
  });

  // S-102 R3-test: "revoked" needs the check afterwards to be EXACTLY 401. The revoke really worked in these two
  // (fake.tokenLive goes false), so only the unreadable check afterwards stands between us and a wrong "revoked".
  it.each([
    ["500", "the check afterwards answered 500"],
    ["drop", "the check afterwards answered fetch failed"],
  ] as const)("--cleanup R3: revoke 200, then the check afterwards fails (%s) -> NOT CONFIRMED, hand route, exit 2, file deleted", async (mode, said) => {
    await (await connect()).r.exit;
    fake.afterRevoke = mode;
    const r = run(["--cleanup"], env);
    expect(await r.exit).toBe(2);
    expect(fs.existsSync(file)).toBe(false);
    expect(r.out()).toContain("revoke NOT CONFIRMED, revoke by hand: the revoke answered 200 and " + said);
    expect(r.out()).not.toMatch(/revoked at LinkedIn/);
    expect(r.out()).not.toContain("TypeError"); // a dropped connection reads "fetch failed" (S-102 N8)
    expect(r.out()).toContain("Permitted services"); // the by-hand route
    expect(fake.seen.filter((s) => s.url === "/v2/userinfo" || s.url === "/oauth/v2/revoke").map((s) => s.url))
      .toEqual(["/v2/userinfo", "/oauth/v2/revoke", "/v2/userinfo"]);
    noSecretIn(r);
  });

  it("--cleanup R3: revoke answers 400 but the token is refused afterwards (401) -> still NOT CONFIRMED (a non-2xx revoke is never 'revoked')", async () => {
    await (await connect()).r.exit;
    fake.revokeStatus = 400;
    fake.diesAnyway = true;
    const r = run(["--cleanup"], env);
    expect(await r.exit).toBe(2);
    expect(r.out()).toContain("revoke NOT CONFIRMED, revoke by hand: the revoke answered 400 and the check afterwards answered 401");
    expect(r.out()).not.toMatch(/revoked at LinkedIn/);
    expect(r.out()).toContain("Permitted services");
    expect(fs.existsSync(file)).toBe(false);
  });

  it("--cleanup with a file it cannot read says so (not 'no token'), deletes it, exits 2, prints the hand route", async () => {
    fs.writeFileSync(file, "{ this is not json");
    const r = run(["--cleanup"], env);
    expect(await r.exit).toBe(2);
    expect(fs.existsSync(file)).toBe(false);
    expect(r.out()).toContain("could not read a token from the file");
    expect(r.out()).toContain("Permitted services");
    expect(fake.seen).toHaveLength(0);
  });

  it("--cleanup with no file has nothing to do (and sends nothing)", async () => {
    const r = run(["--cleanup"], env);
    expect(await r.exit).toBe(0);
    expect(r.out()).toContain("nothing to clean up");
    expect(fake.seen).toHaveLength(0);
  });

  it("--cleanup uses m5-cleanup.mjs's delete: x.json goes too, identity.json stays, and the hand route is printed for the X token", async () => {
    await (await connect()).r.exit;
    fs.writeFileSync(path.join(dir, "x.json"), JSON.stringify({ platform: "x" }));
    fs.writeFileSync(path.join(dir, "identity.json"), JSON.stringify({ id: "1" }));
    const r = run(["--cleanup"], env);
    expect(await r.exit).toBe(0);
    expect(fs.existsSync(path.join(dir, "x.json"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "identity.json"))).toBe(true);
    expect(r.out()).toContain("deleted  x.json");
    expect(r.out()).toContain("Revoke the tokens at the platform too");
  });

  it("--cleanup honours SPECTRAVO_M5_DIR like m5-cleanup.mjs does (one folder rule, no second override)", async () => {
    await (await connect()).r.exit;
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "m5-token-other-"));
    try {
      const r = run(["--cleanup"], { ...env, SPECTRAVO_M5_DIR: other }); // another folder: our file is not there
      expect(await r.exit).toBe(0);
      expect(fs.existsSync(file)).toBe(true); // untouched: it was not in the folder the rule points at
    } finally { fs.rmSync(other, { recursive: true, force: true }); }
  });

  // ---- S-096 R4: a redirect must never carry the secret or the token anywhere else ----
  describe("R4: the token endpoint, the revoke and userinfo answer 307 to another host", () => {
    let attacker: Awaited<ReturnType<typeof startAttacker>>;
    beforeEach(async () => {
      attacker = await startAttacker();
      fake.redirectTo = attacker.base;
    });
    afterEach(async () => { await attacker.close(); });

    it("the token endpoint redirect is NOT followed: the other host receives nothing, nothing is saved", async () => {
      fake.redirect.add("token");
      const { r } = await connect();
      expect(await r.exit).toBe(1);
      expect(r.err()).toContain("token exchange failed (HTTP 307");
      expect(attacker.seen).toEqual([]); // with redirect:"follow" this holds client_secret and the code
      expect(fs.existsSync(file)).toBe(false);
      noSecretIn(r);
    });

    it("the revoke redirect is NOT followed (client secret and token are in that body)", async () => {
      await (await connect()).r.exit;
      fake.redirect.add("revoke");
      const r = run(["--cleanup"], env);
      expect(await r.exit).toBe(2);
      expect(attacker.seen).toEqual([]);
      expect(r.out()).toContain("revoke NOT CONFIRMED, revoke by hand");
      noSecretIn(r);
    });

    it("the userinfo redirect is NOT followed (the token is in that header)", async () => {
      await (await connect()).r.exit;
      fake.redirect.add("userinfo");
      const r = run(["--cleanup"], env);
      expect(await r.exit).toBe(2);
      expect(attacker.seen).toEqual([]);
      expect(fake.seen.some((s) => s.url === "/oauth/v2/revoke")).toBe(false); // nothing proven before, so no revoke
      expect(r.out()).toContain("revoke NOT CONFIRMED, revoke by hand");
      expect(fs.existsSync(file)).toBe(false);
      noSecretIn(r);
    });
  });

  // ---- S-096 R4: other places where a secret could reach the terminal ----
  it("a callback with error=<secret>&error_description=<secret code> prints only a fixed sentence", async () => {
    const { r } = await connect([], (cb) => {
      cb.searchParams.delete("code");
      cb.searchParams.set("error", CLIENT_SECRET);
      cb.searchParams.set("error_description", `${CODE} ${TOKEN}`);
    });
    expect(await r.exit).toBe(1);
    expect(r.err()).toContain("LinkedIn said no (unknown); nothing saved");
    noSecretIn(r);
    expect(fake.seen.some((s) => s.url === "/oauth/v2/accessToken")).toBe(false);
    expect(fs.existsSync(file)).toBe(false);
  });

  it("an unexpected failure AFTER the exchange (token folder is a file) prints only an error code, no secret, no token", async () => {
    const blocker = path.join(dir, "not-a-folder");
    fs.writeFileSync(blocker, "x");
    const { r } = await connect([], undefined, { ...env, SPECTRAVO_M5_DIR: path.join(blocker, "sub") });
    expect(await r.exit).toBe(1);
    expect(r.err()).toMatch(/unexpected error \((ENOTDIR|EEXIST|ENOENT)\); details hidden/);
    noSecretIn(r);
    expect(fake.seen.filter((s) => s.url === "/oauth/v2/accessToken")).toHaveLength(1); // it did get as far as the exchange
  });

  // ---- S-096 R5: an old token file / folder with loose permissions ----
  describe("R5: a pre-existing token file and folder with loose permissions", () => {
    it("the old file is replaced, not reused: only the current user can read the new token", async () => {
      fs.writeFileSync(file, "old content from a copy or a restore");
      if (process.platform === "win32") {
        execFileSync("icacls", [file, "/grant", "Everyone:(R)"], { stdio: "ignore" });
        expect(execFileSync("icacls", [file], { encoding: "utf8" })).toMatch(/Everyone/); // the setup really is loose
      } else {
        fs.chmodSync(file, 0o644);
      }
      const { r } = await connect();
      expect(await r.exit).toBe(0);
      expect(JSON.parse(fs.readFileSync(file, "utf8")).access_token).toBe(TOKEN);
      if (process.platform === "win32") {
        const acl = execFileSync("icacls", [file], { encoding: "utf8" });
        expect(acl).not.toMatch(/Everyone|BUILTIN\\Users|Authenticated Users/i);
        expect(acl.split(/\r?\n/).filter((l) => /:\(/.test(l))).toHaveLength(1);
      } else {
        expect(fs.statSync(file).mode & 0o077).toBe(0);
      }
    });

    it("a pre-existing token FOLDER with an explicit loose entry is reset too", async () => {
      if (process.platform === "win32") {
        execFileSync("icacls", [dir, "/grant", "Everyone:(OI)(CI)(R)"], { stdio: "ignore" });
        expect(execFileSync("icacls", [dir], { encoding: "utf8" })).toMatch(/Everyone/);
      } else {
        fs.chmodSync(dir, 0o755);
      }
      const { r } = await connect();
      expect(await r.exit).toBe(0);
      if (process.platform === "win32") {
        const acl = execFileSync("icacls", [dir], { encoding: "utf8" });
        expect(acl).not.toMatch(/Everyone|BUILTIN\\Users|Authenticated Users/i);
        expect(acl.split(/\r?\n/).filter((l) => /:\(/.test(l))).toHaveLength(1);
      } else {
        expect(fs.statSync(dir).mode & 0o077).toBe(0);
      }
    });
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

describe("test 45 rows added by A0: token shapes (the file-path rule itself is S2's test, src/repo-safety/m5-cleanup.test.ts)", () => {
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
