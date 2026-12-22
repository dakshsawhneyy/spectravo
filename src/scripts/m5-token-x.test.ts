// Tests for scripts/m5-token.mjs --platform x (B0). The script runs for real as a child process; X is FakeX (synthetic, 127.0.0.1); the real X is
// never contacted. The "browser" is this test: it takes the authorize address the script prints, lets FakeX issue the one-time code
// (fake.consent) and delivers the callback to the script's one-shot listener. LinkedIn's own tests stay in m5-token.test.ts and must stay green.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isInside } from "../../scripts/m5-cleanup.mjs";
import { FakeX } from "@/test-support/fake-x";

const REPO = path.resolve(__dirname, "..", "..");
const SCRIPT = path.join(REPO, "scripts", "m5-token.mjs");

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
async function freePort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const p = (s.address() as net.AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return p;
}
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
const authUrlOf = (r: Run) => r.out().split("\n").find((l) => l.startsWith("http"))!;

describe("scripts/m5-token.mjs --platform x (against FakeX)", () => {
  let fake: FakeX;
  let port: number;
  let dir: string;
  let file: string;
  let env: Record<string, string>;

  beforeEach(async () => {
    fake = new FakeX();
    await fake.start();
    port = await freePort();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "m5-token-x-test-"));
    file = path.join(dir, "x.json");
    env = { NODE_ENV: "test", M5_TEST_BASE: fake.url, SPECTRAVO_M5_DIR: dir, M5_TEST_PORT: String(port), M5_CLIENT_ID: fake.clientId, M5_CLIENT_SECRET: fake.clientSecret };
  });
  afterEach(async () => {
    await fake.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function connect(args: string[] = []) {
    const r = run(["--platform", "x", ...args], env);
    await until(() => r.out().includes("Waiting for ONE callback"), "script to listen");
    const url = authUrlOf(r);
    const { code, state } = fake.consent(url);
    const host = args.includes("localhost") ? `localhost:${port}` : `127.0.0.1:${port}`;
    const cb = await get(port, `/api/oauth/x/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`, host);
    return { r, url, cb, code };
  }
  /** Nothing the fake ever handed out, nor the client secret, nor the PKCE verifier, may appear in anything the script printed. */
  const noSecretIn = (r: Run) => {
    const all = [r.out(), r.err(), r.argv.join(" ")].join("\n");
    for (const s of [...fake.issued, fake.clientSecret]) expect(all, `leaked ${s.slice(0, 8)}...`).not.toContain(s);
  };

  it("happy path: PKCE S256 + scopes in the address, Basic auth + verifier at the token endpoint, one fixed set of sentences, no secret printed", async () => {
    const { r, url, cb } = await connect();
    expect(cb.status).toBe(200);
    expect(await r.exit).toBe(0);
    const q = new URL(url).searchParams;
    expect(url.startsWith(`${fake.url}/i/oauth2/authorize?`)).toBe(true);
    expect(q.get("scope")).toBe("tweet.read tweet.write users.read offline.access");
    expect(url).toContain("scope=tweet.read%20tweet.write%20users.read%20offline.access");
    expect(q.get("code_challenge_method")).toBe("S256");
    expect(q.get("redirect_uri")).toBe(`http://127.0.0.1:${port}/api/oauth/x/callback`);
    const exchange = fake.requests.find((x) => x.url === "/2/oauth2/token")!;
    expect(exchange.headers.authorization).toBe(`Basic ${Buffer.from(`${fake.clientId}:${fake.clientSecret}`).toString("base64")}`);
    expect(new URLSearchParams(exchange.body).get("client_secret")).toBeNull(); // X wants Basic, not the body
    expect(fake.lastCodeVerifierSeen()).toBeTruthy();
    expect(r.out()).toMatch(/token saved \(ends \.\.[0-9a-f]{2}\), expires in 7200 s\n/);
    expect(r.out()).toContain("scope field in the answer: yes (tweet.read tweet.write users.read offline.access)");
    expect(r.out()).toContain("refresh token in the answer: yes");
    expect(r.out()).toContain("redirect host that worked: 127.0.0.1 (XA-06)");
    expect(r.err()).toBe("");
    noSecretIn(r);
    for (const x of fake.requests) for (const s of [...fake.issued, fake.clientSecret]) expect(x.url).not.toContain(s); // never in a URL
  });

  it("saves x.json OUTSIDE the repo with the access token, the refresh token, the scope and the host that worked; never the client secret", async () => {
    const { r } = await connect(["--redirect-host", "localhost"]);
    await r.exit;
    expect(isInside(REPO, file)).toBe(false);
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(saved).toMatchObject({ platform: "x", expires_in: 7200, scope_field_present: true, redirect_host: "localhost" });
    expect(saved.access_token).toMatch(/^access-/);
    expect(saved.refresh_token).toMatch(/^refresh-/);
    expect(JSON.stringify(saved)).not.toContain(fake.clientSecret);
    expect(fs.existsSync(path.join(dir, "linkedin.json"))).toBe(false);
  });

  it("XA-05 refuted world: no scope field in the answer is said plainly and recorded as such", async () => {
    fake.world.scopeInTokenResponse = false;
    const { r } = await connect();
    await r.exit;
    expect(r.out()).toContain("scope field in the answer: NO (XA-05");
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(saved.scope).toBeNull();
    expect(saved.scope_field_present).toBe(false);
  });

  it("a refused exchange (wrong Client Secret) prints a fixed sentence, never the body, and saves nothing", async () => {
    const r = run(["--platform", "x"], { ...env, M5_CLIENT_SECRET: "not-the-secret-0000" });
    await until(() => r.out().includes("Waiting for ONE callback"), "script to listen");
    const { code, state } = fake.consent(authUrlOf(r));
    await get(port, `/api/oauth/x/callback?code=${code}&state=${state}`, `127.0.0.1:${port}`);
    expect(await r.exit).toBe(1);
    expect(r.err()).toContain("token exchange failed (HTTP 401, error: invalid_client); nothing saved");
    expect(r.err()).not.toContain("Missing, invalid"); // the platform's own text is never echoed
    expect(fs.existsSync(file)).toBe(false);
  });

  it("--cleanup (X): the token worked, BOTH tokens are revoked with Basic auth, X now refuses the token -> 'revoked', file gone, nothing secret printed", async () => {
    const { r } = await connect();
    await r.exit;
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    fake.requests.length = 0;
    const c = run(["--platform", "x", "--cleanup"], env);
    expect(await c.exit).toBe(0);
    expect(c.out()).toMatch(/^revoked at X \(proven: the revoke answered HTTP 200 and X now refuses the token \(HTTP 401\); the refresh token revoke answered 200\); token file deleted \(gone\)/);
    const revokes = fake.requests.filter((x) => x.url === "/2/oauth2/revoke");
    expect(revokes).toHaveLength(2);
    expect(revokes.map((x) => new URLSearchParams(x.body).get("token_type_hint")).sort()).toEqual(["access_token", "refresh_token"]);
    expect(revokes.every((x) => String(x.headers.authorization).startsWith("Basic "))).toBe(true);
    expect(fs.existsSync(file)).toBe(false);
    noSecretIn(c);
    expect([c.out(), c.err()].join("\n")).not.toContain(saved.access_token);
  });

  it("--cleanup XA-20 refuted world (the revoke address answers 404): NOT CONFIRMED, the by-hand route is printed, the file is still deleted, exit 2", async () => {
    const { r } = await connect();
    await r.exit;
    fake.world.revokeWorks = false;
    const c = run(["--platform", "x", "--cleanup"], env);
    expect(await c.exit).toBe(2);
    expect(c.out()).toContain("revoke NOT CONFIRMED, revoke by hand");
    expect(c.out()).toContain("the revoke answered 404 and the check afterwards answered 200 (X still accepts the token)");
    expect(c.out()).toContain("Connected apps");
    expect(fs.existsSync(file)).toBe(false);
    noSecretIn(c);
  });

  it("--cleanup with no x.json has nothing to do and sends nothing", async () => {
    const c = run(["--platform", "x", "--cleanup"], env);
    expect(await c.exit).toBe(0);
    expect(c.out()).toContain("no X token file; nothing to clean up for X");
    expect(fake.requests).toHaveLength(0);
  });

  it("S-154 N1: --platform x --cleanup refuses (exit 1, nothing sent, no file touched) when SPECTRAVO_M5_DIR is not set or empty; LinkedIn --cleanup is not refused by this rule", async () => {
    fs.writeFileSync(file, JSON.stringify({ access_token: "dummy-not-a-token" }));
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "m5-token-x-home-"));
    const defaultDir = path.join(home, ".spectravo-m5"); // where the default folder rule looks (HOME / USERPROFILE point here)
    fs.mkdirSync(defaultDir);
    const other = path.join(defaultDir, "linkedin.json");
    fs.writeFileSync(other, JSON.stringify({ access_token: "dummy-not-a-token" }));
    try {
      const noDir: Record<string, string | undefined> = { ...env, SPECTRAVO_M5_DIR: undefined };
      for (const e of [noDir, { ...noDir, SPECTRAVO_M5_DIR: "" }]) {
        const c = run(["--platform", "x", "--cleanup"], { ...e, HOME: home, USERPROFILE: home });
        expect(await c.exit).toBe(1);
        expect(c.err()).toContain("needs SPECTRAVO_M5_DIR");
        expect(fake.requests).toHaveLength(0);
        expect(fs.existsSync(other)).toBe(true);
        expect(fs.existsSync(file)).toBe(true);
      }
      const li = run(["--cleanup"], { ...noDir, HOME: home, USERPROFILE: home });
      await li.exit;
      expect(li.err()).not.toContain("needs SPECTRAVO_M5_DIR");
    } finally { fs.rmSync(home, { recursive: true, force: true }); }
  });

  it("an unknown --platform value is refused; the default platform is still LinkedIn", async () => {
    const bad = run(["--platform", "mastodon"], env);
    expect(await bad.exit).toBe(1);
    expect(bad.err()).toContain("--platform must be linkedin or x");
    const li = run(["--cleanup"], env);
    expect(await li.exit).toBe(0);
    expect(li.out()).toContain("no LinkedIn token file");
  });

  it("the test overrides are ignored unless NODE_ENV=test: the X script then talks to the real address, never to the fake", async () => {
    // Without NODE_ENV=test the script would send the Basic credentials to api.x.com. Here it is stopped before any request is made
    // (--cleanup with no file sends nothing), and the printed address of a connect run is the real one.
    const r = run(["--platform", "x"], { ...env, NODE_ENV: "production" });
    await until(() => r.out().includes("Waiting for ONE callback"), "script to listen");
    expect(authUrlOf(r).startsWith("https://x.com/i/oauth2/authorize?")).toBe(true);
    r.child.kill();
    await r.exit;
    expect(fake.requests).toHaveLength(0);
  });
});
