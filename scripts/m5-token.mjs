// M5 A0: one-shot LinkedIn token script (design section 11b). Plain Node, NOT imported by the app.
//
//   M5_CLIENT_ID=... M5_CLIENT_SECRET=... node scripts/m5-token.mjs [--redirect-host localhost|127.0.0.1]
//   M5_CLIENT_ID=... M5_CLIENT_SECRET=... node scripts/m5-token.mjs --cleanup
//
// Rules this file keeps (tests: src/scripts/m5-token.test.ts):
//  - Client ID and Secret come ONLY from the environment, never from argv (shell history).
//  - The token goes to ~/.spectravo-m5/linkedin.json, OUTSIDE the repo, user-only permissions.
//  - Output is a fixed set of sentences. The token, the code, the secret and the token
//    endpoint's response body are never printed. Error text never echoes a response body.
//  - The listener takes exactly ONE callback, then closes.
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

// Test-only overrides. Ignored unless NODE_ENV=test, so a stray variable can never send the
// Client Secret to another host or the token to another folder.
const T = process.env.NODE_ENV === "test";
const BASE = (T && process.env.M5_TEST_BASE) || "https://www.linkedin.com";
const DIR = (T && process.env.M5_TEST_DIR) || path.join(os.homedir(), ".spectravo-m5");
const PORT = Number((T && process.env.M5_TEST_PORT) || 3100);
const WAIT_MS = Number((T && process.env.M5_TEST_WAIT_MS) || 5 * 60 * 1000);
const FILE = path.join(DIR, "linkedin.json");
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CALLBACK = "/api/oauth/linkedin/callback";
const SCOPE = "openid profile w_member_social";
const HAND = "by hand: LinkedIn Settings -> Data privacy -> Permitted services -> remove the app";

const say = (s) => console.log(s);
const die = (s, code = 1) => { console.error(s); process.exit(code); };
// Only a short snake_case word from a response is ever shown (an OAuth `error` code), never a body.
const word = (v) => (typeof v === "string" && /^[a-z_]{1,40}$/.test(v) ? v : "unknown");
const netCode = (e) => (/^[A-Z_]{3,30}$/.test(e?.cause?.code ?? "") ? e.cause.code : e?.name ?? "error");

process.on("uncaughtException", (e) => die(`unexpected error (${netCode(e)}); details hidden so no secret can leak`));

// ---- arguments: flags only, a secret on the command line is refused ----
const args = process.argv.slice(2);
let cleanup = false;
let host = "127.0.0.1";
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--cleanup") cleanup = true;
  else if (args[i] === "--redirect-host") host = args[++i] ?? "";
  else die("usage: node scripts/m5-token.mjs [--redirect-host localhost|127.0.0.1] | --cleanup\n(the Client ID and Secret are read from M5_CLIENT_ID / M5_CLIENT_SECRET, never from arguments)");
}
if (host !== "localhost" && host !== "127.0.0.1") die("--redirect-host must be localhost or 127.0.0.1");
const id = process.env.M5_CLIENT_ID;
const secret = process.env.M5_CLIENT_SECRET;
if (!id || !secret) die("set M5_CLIENT_ID and M5_CLIENT_SECRET in the environment first (values are never printed)");
if (!path.relative(REPO, FILE).startsWith("..")) die("refusing to write a token inside the repo");

const post = async (url, form) => {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form),
    redirect: "manual", // never follow a redirect with a secret in the body
    signal: AbortSignal.timeout(12_000),
  });
  return res;
};

// ---- token file: user-only ----
function lockDown(target, isDir) {
  if (process.platform !== "win32") return fs.chmodSync(target, isDir ? 0o700 : 0o600);
  const user = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${os.userInfo().username}` : os.userInfo().username;
  try {
    // Best effort on Windows: drop inherited rights, grant only the current user.
    execFileSync("icacls", [target, "/inheritance:r", "/grant:r", `${user}:${isDir ? "(OI)(CI)F" : "F"}`], { stdio: "ignore" });
  } catch {
    console.error("warning: could not tighten Windows file permissions (the default per-user profile rules apply)");
  }
}

function save(token, expiresIn, scope) {
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  lockDown(DIR, true);
  fs.closeSync(fs.openSync(FILE, "w", 0o600)); // exists and is user-only BEFORE the token is written
  lockDown(FILE, false);
  const body = { platform: "linkedin", access_token: token, expires_in: expiresIn, scope, saved_at: new Date().toISOString() };
  fs.writeFileSync(FILE, JSON.stringify(body, null, 2));
}

// ---- --cleanup: revoke, then delete, then say what happened ----
async function doCleanup() {
  if (!fs.existsSync(FILE)) return say(`no token file at ${FILE}; nothing to clean up`);
  let token;
  try { token = JSON.parse(fs.readFileSync(FILE, "utf8")).access_token; } catch { /* unreadable: still deleted */ }
  let revoked = "not revoked (no token in the file)";
  let ok = false;
  if (typeof token === "string" && token) {
    try {
      // ASSUMED endpoint (F52): sources disagree whether LinkedIn documents one. Unverified.
      const res = await post(`${BASE}/oauth/v2/revoke`, { client_id: id, client_secret: secret, token });
      ok = res.status >= 200 && res.status < 300;
      revoked = ok ? "revoked at LinkedIn" : `revoke FAILED (HTTP ${res.status}); remove it ${HAND}`;
    } catch (e) {
      revoked = `revoke FAILED (${netCode(e)}); remove it ${HAND}`;
    }
  }
  fs.rmSync(FILE, { force: true }); // deleted even if the revoke failed: no plaintext token stays on disk
  say(`${revoked}; token file deleted (${fs.existsSync(FILE) ? "STILL THERE" : "gone"})`);
  process.exit(ok ? 0 : 2);
}
if (cleanup) { await doCleanup(); process.exit(0); } // never falls through into a new connect

// ---- connect: authorize, one callback, exchange, save ----
const state = crypto.randomBytes(16).toString("hex");
const redirect = `http://${host}:${PORT}${CALLBACK}`;
const authUrl = `${BASE}/oauth/v2/authorization?` + new URLSearchParams({
  response_type: "code", client_id: id, redirect_uri: redirect, state, scope: SCOPE,
}).toString().replaceAll("+", "%20"); // LinkedIn's docs show %20 between scopes; a literal plus is already %2B

const server = http.createServer();
const params = new Promise((resolve) => {
  server.on("request", (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    // Wrong path or Host header (DNS rebinding, favicon, scanners): ignored, does not use up the one shot.
    if (req.method !== "GET" || url.pathname !== CALLBACK || req.headers.host !== `${host}:${PORT}`) {
      res.writeHead(404, { "content-type": "text/plain" });
      return res.end("not found");
    }
    server.close(); // one callback only: stop accepting new connections right now
    res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store", "referrer-policy": "no-referrer", connection: "close" });
    res.end("<!doctype html><title>Spectravo</title><p>Got it. You can close this tab and go back to the terminal.");
    res.on("finish", () => server.closeAllConnections());
    resolve(url.searchParams);
  });
  server.listen(PORT, "127.0.0.1", () => {
    say(`Redirect URI used: ${redirect}  (it must be registered in the LinkedIn app exactly like this)`);
    say(`Open this URL in your browser, signed in as the account that will post:\n${authUrl}`);
    say(`Waiting for ONE callback on 127.0.0.1:${PORT} ...`);
  });
  server.on("error", (e) => die(`cannot listen on 127.0.0.1:${PORT} (${netCode(e)}); is something else using it?`));
});
const timer = setTimeout(() => { server.closeAllConnections(); server.close(); die("timed out waiting for the callback; nothing saved"); }, WAIT_MS);

const q = await params;
clearTimeout(timer);
const got = Buffer.from(q.get("state") ?? "");
const want = Buffer.from(state);
if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) die("refused: the state did not match (possible forged callback); nothing saved");
if (q.get("error")) die(`LinkedIn said no (${word(q.get("error"))}); nothing saved`);
const code = q.get("code");
if (!code) die("refused: the callback had no code; nothing saved");

let res;
try {
  res = await post(`${BASE}/oauth/v2/accessToken`, {
    grant_type: "authorization_code", code, client_id: id, client_secret: secret, redirect_uri: redirect,
  });
} catch (e) { die(`token exchange failed (${netCode(e)}); nothing saved`); }
let json = null;
try { json = await res.json(); } catch { /* not JSON */ }
if (!res.ok || typeof json?.access_token !== "string" || !Number.isFinite(json?.expires_in)) {
  die(`token exchange failed (HTTP ${res.status}, error: ${word(json?.error)}); nothing saved`);
}
save(json.access_token, json.expires_in, typeof json.scope === "string" ? json.scope : SCOPE);
say(`token saved (ends ..${json.access_token.slice(-2)}), expires in ${json.expires_in} s`);
