// M5 A0/B0: one-shot token script (design section 11b). Plain Node, NOT imported by the app.
//
//   M5_CLIENT_ID=... M5_CLIENT_SECRET=... node scripts/m5-token.mjs [--platform linkedin|x] [--redirect-host localhost|127.0.0.1]
//   M5_CLIENT_ID=... M5_CLIENT_SECRET=... node scripts/m5-token.mjs [--platform linkedin|x] --cleanup
//
// --platform x (B0): OAuth 2.0 Authorization Code + PKCE S256 (design 4a), the token endpoint with HTTP Basic client auth, the callback
// /api/oauth/x/callback, the token (and the refresh token) saved to ~/.spectravo-m5/x.json, and --cleanup that revokes both at X
// (POST /2/oauth2/revoke is ASSUMED: XA-20) and PROVES the access token is refused afterwards. The default stays LinkedIn, unchanged.
//
// Rules this file keeps (tests: src/scripts/m5-token.test.ts for LinkedIn, src/scripts/m5-token-x.test.ts for X):
//  - Client ID and Secret come ONLY from the environment, never from argv (shell history).
//  - The token goes to ~/.spectravo-m5/<platform>.json, OUTSIDE the repo, user-only permissions.
//    The folder rule (which folder, "is it inside the repo", deleting the files, the by-hand revoke
//    steps) lives in ONE place, scripts/m5-cleanup.mjs (S2a, test 45); this file imports it.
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
import { cleanup as deleteTokenFiles, isInside, m5Dir, REVOKE_STEPS } from "./m5-cleanup.mjs";

// Test-only overrides. Ignored unless NODE_ENV=test, so a stray variable can never send the
// Client Secret (or the token) to another host. The token FOLDER is not a test override: it is
// m5-cleanup.mjs's rule (SPECTRAVO_M5_DIR, else ~/.spectravo-m5) and the repo guard applies to it.
const T = process.env.NODE_ENV === "test";
const argPlatform = (() => { const i = process.argv.indexOf("--platform"); return i > 0 ? process.argv[i + 1] : "linkedin"; })();
const IS_X = argPlatform === "x";
const BASE = (T && process.env.M5_TEST_BASE) || (IS_X ? "https://x.com" : "https://www.linkedin.com"); // authorize
const API = (T && process.env.M5_TEST_BASE) || (IS_X ? "https://api.x.com" : "https://api.linkedin.com"); // token, revoke, the "who am I" check
const DIR = m5Dir();
const PORT = Number((T && process.env.M5_TEST_PORT) || 3100);
const WAIT_MS = Number((T && process.env.M5_TEST_WAIT_MS) || 5 * 60 * 1000);
const FILE = path.join(DIR, IS_X ? "x.json" : "linkedin.json");
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CALLBACK = IS_X ? "/api/oauth/x/callback" : "/api/oauth/linkedin/callback";
const SCOPE = IS_X ? "tweet.read tweet.write users.read offline.access" : "openid profile w_member_social";
const NAME = IS_X ? "X" : "LinkedIn";

const say = (s) => console.log(s);
const die = (s, code = 1) => { console.error(s); process.exit(code); };
// Only a short snake_case word from a response is ever shown (an OAuth `error` code), never a body.
const word = (v) => (typeof v === "string" && /^[a-z_]{1,40}$/.test(v) ? v : "unknown");
// A system/network error code (ECONNREFUSED, ENOTDIR, EACCES ...) is safe to show; a message or body is not.
const netCode = (e) => {
  const c = e?.code ?? e?.cause?.code;
  if (typeof c === "string" && /^E[A-Z0-9_]{2,30}$/.test(c)) return c;
  // Node's fetch throws `TypeError: fetch failed` for a dropped connection, a reset, a DNS failure ...: say that, not "TypeError".
  if (e?.name === "TypeError" && e?.message === "fetch failed") return "fetch failed";
  return e?.name ?? "error";
};

process.on("uncaughtException", (e) => die(`unexpected error (${netCode(e)}); details hidden so no secret can leak`));

// ---- arguments: flags only, a secret on the command line is refused ----
const args = process.argv.slice(2);
let cleanup = false;
let host = "127.0.0.1";
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--cleanup") cleanup = true;
  else if (args[i] === "--redirect-host") host = args[++i] ?? "";
  else if (args[i] === "--platform") { if (args[++i] !== "x" && args[i] !== "linkedin") die("--platform must be linkedin or x"); }
  else die("usage: node scripts/m5-token.mjs [--platform linkedin|x] [--redirect-host localhost|127.0.0.1] | --cleanup\n(the Client ID and Secret are read from M5_CLIENT_ID / M5_CLIENT_SECRET, never from arguments)");
}
if (host !== "localhost" && host !== "127.0.0.1") die("--redirect-host must be localhost or 127.0.0.1");
// S-154 N1: X cleanup deletes EVERY token file in its folder. Without SPECTRAVO_M5_DIR that is the default folder (the LinkedIn test token),
// so in a new PowerShell window it would shred linkedin.json and leave the real X token live. Refuse, touching nothing (LinkedIn is unchanged).
if (cleanup && IS_X && !process.env.SPECTRAVO_M5_DIR) die("refusing: --platform x --cleanup needs SPECTRAVO_M5_DIR set to the folder that holds x.json (this may be a new window). Nothing was changed, nothing was sent.");
const id = process.env.M5_CLIENT_ID;
const secret = process.env.M5_CLIENT_SECRET;
if (!id || !secret) die("set M5_CLIENT_ID and M5_CLIENT_SECRET in the environment first (values are never printed)");
if (isInside(REPO, DIR)) die("refusing to write a token inside the repo");
// N8 (S-102): saving locks the token folder down (icacls /reset + /inheritance:r on Windows, chmod 700 elsewhere).
// On a folder that holds other things that would rewrite THEIR permissions too, so the connect step only
// accepts a folder that is empty or holds nothing but this tool's own three files. (--cleanup only deletes
// the two token files and changes no permissions, so it is not restricted.)
const OWN_FILES = ["x.json", "linkedin.json", "identity.json"];
if (!cleanup) {
  let others = [];
  try { if (fs.statSync(DIR).isDirectory()) others = fs.readdirSync(DIR).filter((n) => !OWN_FILES.includes(n)); } catch { /* not there yet, or not a folder: handled when saving */ }
  if (others.length) {
    die(`refusing: ${DIR} already holds ${others.length} other item(s) (${others.slice(0, 5).join(", ")}${others.length > 5 ? ", ..." : ""}). ` +
      `Saving the token tightens the permissions of this folder and everything in it, so use an empty folder (SPECTRAVO_M5_DIR) or the default ~/.spectravo-m5; nothing was changed`);
  }
}

const post = async (url, form, headers = {}) => {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(form),
    redirect: "manual", // never follow a redirect with a secret in the body (tested: S-096 R4)
    signal: AbortSignal.timeout(12_000),
  });
  return res;
};
// X: the confidential client proves itself with HTTP Basic (design 4a; client_secret_post is NOT supported by X).
const basicAuth = () => ({ authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}` });
// The one call that uses the token itself: does the platform still accept it? Status only, no body is read.
const userinfoStatus = async (token) => {
  try {
    const res = await fetch(`${API}${IS_X ? "/2/users/me" : "/v2/userinfo"}`, {
      headers: { authorization: `Bearer ${token}` },
      redirect: "manual", // never follow a redirect with the token in a header
      signal: AbortSignal.timeout(12_000),
    });
    return res.status;
  } catch (e) { return netCode(e); }
};

// ---- token file: user-only ----
function lockDown(target, isDir) {
  if (process.platform !== "win32") return fs.chmodSync(target, isDir ? 0o700 : 0o600);
  const user = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${os.userInfo().username}` : os.userInfo().username;
  try {
    // Best effort on Windows. "/inheritance:r" drops only INHERITED rights, so a pre-existing folder that
    // already has an explicit "Everyone" entry would keep it: "/reset" (this folder only, no /T) clears the
    // explicit entries first, then we drop the inherited ones and grant only the current user (S-096 R5).
    if (isDir) execFileSync("icacls", [target, "/reset"], { stdio: "ignore" });
    execFileSync("icacls", [target, "/inheritance:r", "/grant:r", `${user}:${isDir ? "(OI)(CI)F" : "F"}`], { stdio: "ignore" });
  } catch {
    console.error("warning: could not tighten Windows file permissions (the default per-user profile rules apply)");
  }
}

function save(token, expiresIn, scope, extra = {}) {
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  lockDown(DIR, true);
  // A copied, restored or hand-edited old file can carry loose explicit permissions (or be a planted
  // symlink): never reuse it. Remove it, then create a NEW file that must not exist ("wx"), user-only,
  // before any token is written (S-096 R5).
  fs.rmSync(FILE, { force: true });
  fs.closeSync(fs.openSync(FILE, "wx", 0o600));
  lockDown(FILE, false);
  const body = { platform: IS_X ? "x" : "linkedin", access_token: token, expires_in: expiresIn, scope, saved_at: new Date().toISOString(), ...extra };
  fs.writeFileSync(FILE, JSON.stringify(body, null, 2));
}

// ---- --cleanup: revoke, PROVE it, delete, say what happened ----
// "revoked" is printed only when it is proven: the token worked just before (userinfo 200), the revoke
// answered 2xx, and the platform now refuses the token (userinfo 401). The revoke endpoint is ASSUMED (F52:
// sources disagree whether LinkedIn documents one; X: XA-20) and a login wall or catch-all page can answer 2xx, so
// a 2xx alone proves nothing (S-096 R3). Anything else: "NOT CONFIRMED, revoke by hand" + the route.
async function revokeAndProve(token, refreshToken) {
  const before = await userinfoStatus(token);
  if (before !== 200) return { ok: false, why: `${NAME} did not accept the token even before the revoke (${before}); it may have expired or been revoked earlier` };
  let revokeSays;
  try {
    revokeSays = IS_X
      ? (await post(`${API}/2/oauth2/revoke`, { token, token_type_hint: "access_token" }, basicAuth())).status
      : (await post(`${BASE}/oauth/v2/revoke`, { client_id: id, client_secret: secret, token })).status;
  } catch (e) { revokeSays = netCode(e); }
  // X: the refresh token is a second credential (it can mint new access tokens), so it is revoked too. Its answer is only reported.
  let refreshSays = null;
  if (IS_X && refreshToken) {
    try { refreshSays = (await post(`${API}/2/oauth2/revoke`, { token: refreshToken, token_type_hint: "refresh_token" }, basicAuth())).status; } catch (e) { refreshSays = netCode(e); }
  }
  const after = await userinfoStatus(token);
  const revokeOk = typeof revokeSays === "number" && revokeSays >= 200 && revokeSays < 300;
  const refreshNote = IS_X ? `; the refresh token revoke answered ${refreshSays ?? "nothing (no refresh token in the file)"}` : "";
  if (revokeOk && after === 401) return { ok: true, why: `the revoke answered HTTP ${revokeSays} and ${NAME} now refuses the token (HTTP 401)${refreshNote}` };
  return { ok: false, why: `the revoke answered ${revokeSays} and the check afterwards answered ${after}${after === 200 ? ` (${NAME} still accepts the token)` : ""}${refreshNote}` };
}

async function doCleanup() {
  let token;
  let refreshToken;
  let readable = true;
  if (fs.existsSync(FILE)) {
    try { const f = JSON.parse(fs.readFileSync(FILE, "utf8")); token = f.access_token; refreshToken = typeof f.refresh_token === "string" ? f.refresh_token : undefined; } catch { /* unreadable: still deleted */ }
    if (typeof token !== "string" || !token) { token = undefined; readable = false; }
  }
  let verdict = null; // null = there was no token file for this platform, so nothing to revoke
  if (token) verdict = await revokeAndProve(token, refreshToken);
  else if (!readable) verdict = { ok: false, why: "could not read a token from the file, so nothing was revoked" };

  // One rule set: the delete (overwrite, flush, unlink; x.json too) is m5-cleanup.mjs. Its revoke steps are
  // the by-hand route: printed unless the revoke was proven and nothing else (the other platform's file) was deleted.
  const lines = [];
  const r = deleteTokenFiles({ dir: DIR, log: (l) => lines.push(l) });
  const gone = !fs.existsSync(FILE);
  const other = r.deleted.some((n) => n !== path.basename(FILE));
  const header = verdict === null ? `no ${NAME} token file; nothing to clean up for ${NAME}`
    : verdict.ok ? `revoked at ${NAME} (proven: ${verdict.why})`
    : `revoke NOT CONFIRMED, revoke by hand: ${verdict.why}`;
  say(`${header}; token file ${gone ? "deleted (gone)" : "STILL THERE"}`);
  const showSteps = (verdict !== null && !verdict.ok) || other;
  for (const l of lines) if (showSteps || !REVOKE_STEPS.includes(l)) say(l);
  process.exit(gone && (verdict === null || verdict.ok) ? 0 : 2);
}
if (cleanup) { await doCleanup(); process.exit(0); } // never falls through into a new connect

// ---- connect: authorize, one callback, exchange, save ----
const state = crypto.randomBytes(16).toString("hex");
// X: PKCE S256 (design 4a). The verifier stays in this process; only its SHA-256 challenge goes in the address.
const verifier = IS_X ? crypto.randomBytes(48).toString("base64url") : null;
const redirect = `http://${host}:${PORT}${CALLBACK}`;
const authUrl = (IS_X ? `${BASE}/i/oauth2/authorize?` : `${BASE}/oauth/v2/authorization?`) + new URLSearchParams({
  response_type: "code", client_id: id, redirect_uri: redirect, state, scope: SCOPE,
  ...(IS_X ? { code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" } : {}),
}).toString().replaceAll("+", "%20"); // the docs show %20 between scopes; a literal plus is already %2B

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
    say(`Redirect URI used: ${redirect}  (it must be registered in the ${NAME} app exactly like this)`);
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
if (q.get("error")) die(`${NAME} said no (${word(q.get("error"))}); nothing saved`);
const code = q.get("code");
if (!code) die("refused: the callback had no code; nothing saved");

let res;
try {
  res = IS_X
    ? await post(`${API}/2/oauth2/token`, { grant_type: "authorization_code", code, redirect_uri: redirect, code_verifier: verifier }, basicAuth())
    : await post(`${BASE}/oauth/v2/accessToken`, {
      grant_type: "authorization_code", code, client_id: id, client_secret: secret, redirect_uri: redirect,
    });
} catch (e) { die(`token exchange failed (${netCode(e)}); nothing saved`); }
let json = null;
try { json = await res.json(); } catch { /* not JSON */ }
if (!res.ok || typeof json?.access_token !== "string" || !Number.isFinite(json?.expires_in)) {
  die(`token exchange failed (HTTP ${res.status}, error: ${word(json?.error)}); nothing saved`);
}
if (IS_X) {
  // XA-05 (is there a `scope` field?) and XA-04 (is there a refresh token?) are answered by what came back, not assumed: recorded in the
  // file (no token in these two lines) and printed as plain words. Only documented scope words are ever shown.
  const scopeField = typeof json.scope === "string";
  const scopeWords = scopeField ? json.scope.split(/\s+/).filter((s) => /^[a-z]+(?:\.[a-z]+)?$/.test(s)) : [];
  const refresh = typeof json.refresh_token === "string" && json.refresh_token ? json.refresh_token : null;
  save(json.access_token, json.expires_in, scopeField ? json.scope : null, { refresh_token: refresh, scope_field_present: scopeField, redirect_host: host });
  say(`token saved (ends ..${json.access_token.slice(-2)}), expires in ${json.expires_in} s`);
  say(`scope field in the answer: ${scopeField ? `yes (${scopeWords.join(" ") || "no usable words"})` : "NO (XA-05: the write-permission check cannot rely on it)"}`);
  say(`refresh token in the answer: ${refresh ? "yes" : "NO (is offline.access missing from the app's scopes? XA-04)"}`);
  say(`redirect host that worked: ${host} (XA-06)`);
} else {
  save(json.access_token, json.expires_in, typeof json.scope === "string" ? json.scope : SCOPE);
  say(`token saved (ends ..${json.access_token.slice(-2)}), expires in ${json.expires_in} s`);
}
