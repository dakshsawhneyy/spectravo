// M5 B0 live check, part 2: the X post checks X0-X5 of design section 11b. Plain Node, NOT imported by the app.
//
//   node scripts/m5-x-live.mjs
//
// It talks to the REAL X (api.x.com) with the token that `scripts/m5-token.mjs --platform x` saved. So it runs only when a person starts it
// at a terminal AND types "go" at the first prompt; it refuses to run with its input piped in (an agent or a pipe cannot type "go" for you).
// Nobody but Daksh runs it against the real X. Its tests (src/scripts/m5-x-live.test.ts) use FakeX only (src/test-support/fake-x.ts, SYNTHETIC).
//
// What it is for: nothing in src/platforms/x/assumptions.json (XA-01..XA-21) has ever been recorded. This script runs one check for each and prints a
// table "confirmed / refuted / not tested" with one line of evidence, so that a wrong assumption is a small fix and not a surprise. It writes nothing
// into assumptions.json: a person reads the table and writes the result down.
//
// Rules this file keeps:
//  - The access token and refresh token are read from the token file (folder rule = scripts/m5-cleanup.mjs, the one rule set). The Client ID and
//    Secret come ONLY from the environment (M5_CLIENT_ID / M5_CLIENT_SECRET), never from the command line. Nothing secret is ever printed, put in argv
//    or saved in an output file: every line this script prints or saves passes a filter that replaces them by [hidden].
//  - Before EVERY post it prints exactly what will be sent and what it may cost, and asks "send? y/N". Anything but y sends nothing.
//  - A post is deleted only after "delete this post? y/N" and a y. Nothing else is ever deleted.
//  - Hard stops: at most 4 posts (X1-X4) in all runs of one results folder, one at a time, 5 s apart; ANY 401, 402, 403 or 429 stops the session with a
//    plain message, on every call (posts, deletes, reads, the X0 refresh and the old-refresh proof: a sweep test fails each of the 20 request positions of a
//    full run). Two answers are not stops: the 403 on X4 (the duplicate test is MEANT to be refused; X4 is the last post, so the deletes still run, and
//    only a 403 whose words name a duplicate confirms XA-12) and a 401/400 on the OLD refresh token (X refusing it is the expected answer).
//    A post is NEVER re-sent: a lost answer is "unknown, check x.com by hand", in this run and in every later run.
//  - Spend: every call has a ceiling price (design 11b). The ceilings are added up and a call that would take the total over $0.55 (Daksh's approved
//    maximum) is not made. Deleting is never blocked by this (a public post must always be removable); it is still counted.
//  - Results (no tokens, no account id, no handle): <folder>/b0-results.json and <folder>/b0-summary.txt, outside the repo. A post is saved by its post id only; the
//    address (which holds the handle) is built when it is printed on the screen. An earlier results file is never overwritten with less.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isInside, m5Dir } from "./m5-cleanup.mjs";
import { CHECKS, VERDICTS, maskOurs, maskTimeline, parseUsd, shapeOf } from "./lib/m5-x-verdicts.mjs";

// One check per assumption of src/platforms/x/assumptions.json (a test compares this list with the file, and with the verdict table of the lib).
const CHECK_KEYS = [
  "bare_domain_billing", "https_link_billing", "refresh_single_use", "refresh_shape", "token_scope_field", "callback_host", "post_shape",
  "post_url_form", "credits_shape", "credits_call_cost", "refused_bills", "duplicate_403", "duplicate_body", "timeline_text_match",
  "timeline_lookback", "end_time_accepted", "timeline_lag", "delete_price", "owned_read_price", "revoke_works", "users_me_shape",
];

// ---------------------------------------------------------------------------------------------------------------
// Settings. The TEST overrides are ignored unless NODE_ENV=test, and then only a loopback fake server is accepted, so a stray variable can never send
// the token anywhere else. The cap override can only make the limit STRICTER; the time overrides apply only to the fake.
// ---------------------------------------------------------------------------------------------------------------
const T = process.env.NODE_ENV === "test";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const DIR = m5Dir();
const TOKEN_FILE = path.join(DIR, "x.json");
const RESULTS_FILE = path.join(DIR, "b0-results.json");
const SUMMARY_FILE = path.join(DIR, "b0-summary.txt");
const CAP_USD = Math.min(0.55, (T && Number(process.env.M5_TEST_CAP_USD)) || 0.55);
const MAX_POSTS = 4;
const TIMEOUT_MS = 20_000;
const REAL_API = "https://api.x.com";
let API = REAL_API;
if (T && process.env.M5_TEST_BASE) {
  let u;
  try { u = new URL(process.env.M5_TEST_BASE); } catch { /* handled below */ }
  if (!u || u.protocol !== "http:" || u.hostname !== "127.0.0.1") {
    console.error("refusing: M5_TEST_BASE must be http://127.0.0.1:<port> (a fake server)");
    process.exit(1);
  }
  API = u.origin;
}
const REAL = API === REAL_API;
const fakeTime = T && !REAL;
const GAP_MS = fakeTime && process.env.M5_TEST_GAP_MS !== undefined ? Number(process.env.M5_TEST_GAP_MS) : 5000;
const SCALE = fakeTime && process.env.M5_TEST_TIME_SCALE !== undefined ? Number(process.env.M5_TEST_TIME_SCALE) : 1; // 1 = real seconds
const POLL_AT_S = [10, 20, 30, 60, 120, 300];
const MATCHER_WAIT_S = 30;

// Ceiling prices, USD (design 11b, pricing page as read on 5 and 7 Dec: ESTIMATES until this very run). Owned reads assume the app belongs to the posting account.
const PRICE = { usersMe: 0.001, credits: 0.005, timeline: 0.005, delete: 0.01, cleanupReads: 0.002 };

// ---------------------------------------------------------------------------------------------------------------
// Output. One filter for everything that leaves this process.
// ---------------------------------------------------------------------------------------------------------------
const SECRETS = new Set();
const addSecret = (s) => { if (typeof s === "string" && s.length >= 6) SECRETS.add(s); };
addSecret(process.env.M5_CLIENT_SECRET);
const hide = (v) => {
  let t = typeof v === "string" ? v : String(v);
  for (const s of SECRETS) t = t.split(s).join("[hidden]");
  return t.replace(/Bearer\s+[A-Za-z0-9\-._~+/]{8,}=*/gi, "Bearer [hidden]").replace(/Basic\s+[A-Za-z0-9+/]{8,}=*/gi, "Basic [hidden]");
};
const say = (s = "") => console.log(hide(s));
const die = (s, code = 1) => { console.error(hide(s)); process.exit(code); };
const word = (v) => (typeof v === "string" && /^[A-Za-z0-9_.-]{1,60}$/.test(v) ? v : null);
const netCode = (e) => {
  const c = e?.code ?? e?.cause?.code;
  if (typeof c === "string" && /^E[A-Z0-9_]{2,30}$/.test(c)) return c;
  if (e?.name === "TimeoutError" || e?.name === "AbortError") return "timeout";
  if (e?.name === "TypeError" && e?.message === "fetch failed") return "fetch failed";
  return e?.name ?? "error";
};
const oneLine = (s, n = 160) => hide(String(s ?? "")).replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, n);
const usd = (n) => `$${n.toFixed(3)}`;
process.on("uncaughtException", (e) => die(`unexpected error (${netCode(e)}); details hidden so no secret can leak`, 2));
process.on("unhandledRejection", (e) => die(`unexpected error (${netCode(e)}); details hidden so no secret can leak`, 2));

if (process.argv.length > 2) die("usage: node scripts/m5-x-live.mjs   (no arguments; nothing secret is ever read from the command line)");
{
  const lib = [...CHECKS].sort().join(",");
  if (lib !== [...CHECK_KEYS].sort().join(",")) die("internal error: CHECK_KEYS and the verdict table disagree");
}

// ---------------------------------------------------------------------------------------------------------------
// Input: a line queue. Piped input is accepted only in the test mode against the fake server. End of input = "no".
// ---------------------------------------------------------------------------------------------------------------
const piped = !process.stdin.isTTY;
if (piped && !fakeTime) {
  die("this check posts to your real X account and costs real money, so it must be started by you in a terminal, where you can type.\n" +
    "Run it yourself: node scripts/m5-x-live.mjs   (nothing was sent)");
}
const queue = [];
let waiter = null;
let inputEnded = false;
const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on("line", (l) => { if (waiter) { const w = waiter; waiter = null; w(l); } else queue.push(l); });
rl.on("close", () => { inputEnded = true; if (waiter) { const w = waiter; waiter = null; w(null); } });

class Halt extends Error {
  constructor(message, { kind = "stop", tokenDead = false, noMoreCalls = false } = {}) { super(message); this.kind = kind; this.tokenDead = tokenDead; this.noMoreCalls = noMoreCalls; }
}
/** Ask a question; returns the typed line (trimmed). End of input stops the session (nothing more is sent).
 *  Lines that arrived BEFORE the question was shown (type-ahead, a double Enter, a paste) are thrown away, so they can never answer a "send? y/N"
 *  or "delete this post? y/N" that the person has not seen yet. */
async function ask(question) {
  const dropped = queue.length;
  queue.length = 0;
  if (dropped) process.stdout.write(`(earlier typing ignored: ${dropped} line${dropped === 1 ? "" : "s"} arrived before this question was shown)\n`);
  process.stdout.write(hide(`? ${question} `));
  const line = inputEnded ? null : await new Promise((r) => { waiter = r; });
  if (line === null) { process.stdout.write("\n"); throw new Halt("input ended: nothing more is sent"); }
  if (piped) process.stdout.write(`${hide(line)}\n`);
  return line.trim();
}
const yes = (a) => /^(y|yes)$/i.test(a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------------------------------------------
// The plan: exactly the table of design 11b. Every text is public on x.com for seconds to minutes.
// ---------------------------------------------------------------------------------------------------------------
const X1_TEXT = "Spectravo test X1, please ignore.";
const STEPS = {
  X1: { text: X1_TEXT, ceiling: 0.015, expect: "$0.015", decides: "XA-07 response shape, XA-17 timeline lag, XA-16 end_time, XA-19 read price, XA-08 link form" },
  X2: { text: "Spectravo test X2 spectravo.dev", ceiling: 0.2, expect: "$0.015 expected, $0.200 if a bare domain counts as a link", decides: "XA-01 (is a bare domain billed as a link?)" },
  X3: { text: "Spectravo test X3 & <ok> https://example.com/b0", ceiling: 0.2, expect: "$0.200", decides: "XA-02 (https link billing), XA-14 (how the timeline shows & < > and the link)" },
  X4: { text: X1_TEXT, ceiling: 0.015, expect: "$0 expected (refused as a duplicate), $0.015 if it is accepted or billed anyway", decides: "XA-12/13 duplicate 403 and its words, XA-11 refused posts billed?, XA-15 24-hour look-back" },
};

// ---------------------------------------------------------------------------------------------------------------
// Results (no tokens). Written after every step so a crash keeps what was learned.
// ---------------------------------------------------------------------------------------------------------------
const R = {
  tool: "m5-x-live", started_at: new Date().toISOString(), finished_at: null, ended_because: null,
  spend: { cap_usd: CAP_USD, ceiling_sum_usd: 0, calls: [] }, // the SUM OF CEILINGS (an upper bound), not what X billed
  rate_limits: {}, calls: [], posts: [], obs: { posts: {}, usage: {}, balance: {}, deletes: [] }, verdicts: null, still_online: [],
  earlier_runs: [], // every earlier run found in this folder, kept whole. This file is only ever added to, never overwritten with less.
};
let finished = false;
const saveResults = () => { try { fs.writeFileSync(RESULTS_FILE, hide(JSON.stringify(R, null, 2)), { mode: 0o600 }); } catch { /* reported at the end */ } };

const EARLIER = R.earlier_runs;
let attempts = 0;
const allRuns = () => [...EARLIER, R];
const allPosts = () => allRuns().flatMap((run) => (Array.isArray(run.posts) ? run.posts : []));
/** X said no before creating anything (401/402/429, or a 403 that is not the X4 duplicate answer): such a step may be tried again in a later run. Anything else that was sent may not. */
const retryable = (p) => p.outcome === "refused" && (([401, 402, 429].includes(p.http_status)) || (p.http_status === 403 && p.id !== "X4"));
const doneEarlier = (id) => EARLIER.some((run) => (run.posts ?? []).some((p) => p.id === id && p.sent_at && !retryable(p)));
const lastOf = (id) => allPosts().filter((p) => p.id === id && p.outcome !== "skipped").at(-1) ?? null;
function loadEarlier() {
  let text;
  try { text = fs.readFileSync(RESULTS_FILE, "utf8"); } catch (e) {
    if (e?.code === "ENOENT") return;
    die(`refusing: ${RESULTS_FILE} exists but cannot be read (${netCode(e)}). It may list posts that are still online, so it is never overwritten. Nothing was sent. Fix the file's permissions, or read it and then move it away by hand.`);
  }
  let j = null;
  try { j = JSON.parse(text); } catch { /* handled below */ }
  if (!j || j.tool !== "m5-x-live" || !Array.isArray(j.posts)) {
    die(`refusing: ${RESULTS_FILE} exists but is not a result file of this script (or is damaged). It may list posts that are still online, so it is never overwritten. Nothing was sent. Read it, delete the posts it names by hand, and only then move it away.`);
  }
  const { earlier_runs: older, ...last } = j;
  EARLIER.push(...(Array.isArray(older) ? older : []), last);
  attempts = EARLIER.reduce((n, run) => n + (run.posts ?? []).filter((p) => p?.sent_at).length, 0);
  // The $0.55 is Daksh's maximum for the WHOLE check, not for one run: the ceilings of the earlier runs in this folder count too.
  const carried = EARLIER.reduce((n, run) => n + (Number(run.spend?.ceiling_sum_usd) - Number(run.spend?.carried_usd ?? 0) || 0), 0);
  R.spend.carried_usd = Math.round(carried * 1e6) / 1e6;
  R.spend.ceiling_sum_usd = R.spend.carried_usd;
}
/** All observations of all runs, the later ones winning (two levels deep, so X1's answer from an earlier run and X2's from this one both count). */
function mergedObs() {
  const out = {};
  for (const run of allRuns()) for (const [k, val] of Object.entries(run.obs ?? {})) {
    if (val && typeof val === "object" && !Array.isArray(val) && out[k] && typeof out[k] === "object" && !Array.isArray(out[k])) out[k] = { ...out[k], ...val };
    else if (Array.isArray(val) && Array.isArray(out[k])) out[k] = [...out[k], ...val];
    else out[k] = val;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Spend: ceilings added up BEFORE each call. A call that would pass the cap is not made.
// ---------------------------------------------------------------------------------------------------------------
function reserve(label, ceiling, { exempt = false } = {}) {
  const sum = R.spend.ceiling_sum_usd;
  if (!exempt && sum + ceiling > CAP_USD + 1e-9) {
    throw new Halt(`STOPPED: spend cap. ${label} could cost up to ${usd(ceiling)}; the ceilings so far add up to ${usd(sum)}; together that passes your maximum of ${usd(CAP_USD)}. Nothing more is sent unless you choose the revoke below (deleting is still offered). Look at the Usage page in the X console.`, { kind: "abort" });
  }
  R.spend.ceiling_sum_usd = Math.round((sum + ceiling) * 1e6) / 1e6;
  R.spend.calls.push({ label, ceiling_usd: ceiling });
}

// ---------------------------------------------------------------------------------------------------------------
// The HTTP helpers. Never follow a redirect, never retry, one attempt with a timeout.
// ---------------------------------------------------------------------------------------------------------------
let TOKEN = "";
let REFRESH = "";
let OLD_REFRESH = "";
let ME = { id: "", username: "" };
const basicAuth = () => `Basic ${Buffer.from(`${process.env.M5_CLIENT_ID}:${process.env.M5_CLIENT_SECRET}`).toString("base64")}`;
async function raw(method, urlPath, { body, headers = {}, form } = {}) {
  const h = { ...headers };
  let payload;
  if (form !== undefined) { h["content-type"] = "application/x-www-form-urlencoded"; payload = new URLSearchParams(form); }
  else if (body !== undefined) { h["content-type"] = "application/json"; payload = JSON.stringify(body); }
  try {
    const res = await fetch(`${API}${urlPath}`, { method, headers: h, body: payload, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
    let text = "";
    try { text = (await res.text()).slice(0, 40_000); } catch { /* answer cut off while reading: the status is still known */ }
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, headers: res.headers, json, text };
  } catch (e) { return { status: null, error: netCode(e) }; }
}
const xcall = (method, urlPath, opts) => raw(method, urlPath, { ...opts, headers: { authorization: `Bearer ${TOKEN}` } });
/** A call with a reserved ceiling, recorded (path without the account id, answer shape without values, rate-limit headers). */
async function call(label, ceiling, method, urlPath, opts = {}) {
  reserve(label, ceiling, { exempt: opts.exempt });
  const r = await xcall(method, urlPath, opts);
  R.calls.push({ label, method, path: urlPath.split("?")[0].replace(/\/\d{5,}/g, "/{id}"), http_status: r.status, net_error: r.error ?? null, shape: r.json ? shapeOf(r.json) : null });
  const rl = {};
  for (const k of ["x-rate-limit-limit", "x-rate-limit-remaining", "x-rate-limit-reset"]) { const val = r.headers?.get?.(k); if (val && /^\d{1,12}$/.test(val)) rl[k] = val; }
  if (Object.keys(rl).length) R.rate_limits[label] = rl;
  return r;
}
const problem = (r) => ({ title: oneLine(r.json?.title ?? "", 80) || null, detail: oneLine(r.json?.detail ?? r.json?.error_description ?? "", 160) || null, type: oneLine(r.json?.type ?? r.json?.error ?? "", 120) || null });
const errText = (r) => (r.status === null ? `no answer (${r.error})` : `HTTP ${r.status}${problem(r).title ? ` ${problem(r).title}` : ""}${problem(r).detail ? `: ${problem(r).detail}` : ""}`);

/** 401, 402, 403 and 429 stop the whole session, always. */
function hardStop(r, what) {
  const p = problem(r);
  if (r.status === 401) throw new Halt(`STOPPED: X does not accept the token (HTTP 401 on ${what}). It may have expired or been revoked. Nothing more is sent unless you choose the revoke below. Run scripts/m5-token.mjs --platform x again.`, { kind: "abort", tokenDead: true, noMoreCalls: true });
  if (r.status === 402) throw new Halt(`STOPPED: X says your credit is empty (HTTP 402 on ${what}). Add credits at console.x.com, then run this again: steps already sent are not sent again. Nothing more is sent unless you choose the revoke below.`, { kind: "abort", noMoreCalls: true });
  if (r.status === 403) {
    const enrol = /client-not-enrolled/i.test(`${p.type} ${p.title} ${p.detail}`);
    throw new Halt(`STOPPED: X refused permission (HTTP 403 on ${what}${enrol ? ", client-not-enrolled: the app must be Pay-per-use + Production, wizard step 4" : p.detail ? `: ${p.detail}` : ""}). Nothing more is sent unless you choose the revoke below.`, { kind: "abort", noMoreCalls: true });
  }
  if (r.status === 429) {
    const reset = r.headers?.get?.("x-rate-limit-reset");
    throw new Halt(`STOPPED: X says too many requests (HTTP 429 on ${what}${reset && /^\d{9,12}$/.test(reset) ? `, resets at ${new Date(Number(reset) * 1000).toISOString()}` : ""}). Nothing more is sent unless you choose the revoke below; try again later.`, { kind: "abort", noMoreCalls: true });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The token file: read, and rewrite after a refresh (a refresh token works once: the NEW one must reach the disk before anything else happens).
// ---------------------------------------------------------------------------------------------------------------
let FILE_INFO = null;
function readToken() {
  if (isInside(REPO, DIR)) die("refusing: the token folder is inside the repo (it must be outside)");
  let f;
  try { f = JSON.parse(fs.readFileSync(TOKEN_FILE, "utf8")); } catch (e) {
    die(e?.code === "ENOENT" ? `no token file at ${TOKEN_FILE}. Run scripts/m5-token.mjs --platform x first.` : `cannot read the token file at ${TOKEN_FILE} (${netCode(e)}). Run scripts/m5-token.mjs --platform x again.`);
  }
  if (typeof f?.access_token !== "string" || !f.access_token) die(`the token file at ${TOKEN_FILE} has no token. Run scripts/m5-token.mjs --platform x again.`);
  TOKEN = f.access_token; addSecret(TOKEN);
  if (typeof f.refresh_token === "string" && f.refresh_token) { REFRESH = f.refresh_token; addSecret(REFRESH); }
  const end = Date.parse(f.saved_at) + Number(f.expires_in) * 1000;
  FILE_INFO = { expired: Number.isFinite(end) && end < Date.now(), expires_at: Number.isFinite(end) ? new Date(end).toISOString() : null, raw: f };
  R.obs.token_file = { scope_field_present: typeof f.scope_field_present === "boolean" ? f.scope_field_present : null, scope: typeof f.scope === "string" ? f.scope.split(/\s+/).filter((s) => /^[a-z]+(?:\.[a-z]+)?$/.test(s)).join(" ") : null, redirect_host: f.redirect_host === "localhost" || f.redirect_host === "127.0.0.1" ? f.redirect_host : null };
  if (typeof f.scope === "string" && f.scope_field_present !== false && !/\btweet\.write\b/.test(f.scope)) die("the saved token does not have the tweet.write permission (set Read and write on the app, then run scripts/m5-token.mjs --platform x again).");
}
function saveToken(access, refresh, expiresIn) {
  const f = { ...FILE_INFO.raw, access_token: access, expires_in: expiresIn, saved_at: new Date().toISOString() };
  if (refresh) f.refresh_token = refresh;
  const tmp = path.join(DIR, ".x.json.tmp");
  try {
    fs.rmSync(tmp, { force: true });
    fs.writeFileSync(tmp, JSON.stringify(f, null, 2), { mode: 0o600, flag: "wx" });
    fs.renameSync(tmp, TOKEN_FILE);
    FILE_INFO.raw = f;
    return true;
  } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { /* nothing to remove */ } say(`!!! COULD NOT SAVE THE NEW TOKENS (${netCode(e)}). The refresh token in the file may be dead now: run scripts/m5-token.mjs --platform x again. !!!`); return false; }
}
const haveClient = () => !!(process.env.M5_CLIENT_ID && process.env.M5_CLIENT_SECRET);

/** One refresh through the token endpoint (Basic client auth, the form body of design 4a). On success the new pair is in memory AND on disk. */
async function refreshWith(token) {
  const r = await raw("POST", "/2/oauth2/token", { form: { grant_type: "refresh_token", refresh_token: token }, headers: { authorization: basicAuth() } });
  R.calls.push({ label: "refresh", method: "POST", path: "/2/oauth2/token", http_status: r.status, net_error: r.error ?? null, shape: r.json ? shapeOf(r.json) : null });
  return r;
}
async function refreshStep() {
  const o = (R.obs.refresh = {});
  if (!REFRESH) { o.skipped = "the token file has no refresh token (was offline.access missing from the app's scopes?)"; say(`X0: no refresh token in the token file, so the refresh check is skipped (${o.skipped}).`); return; }
  if (!haveClient()) { o.skipped = "M5_CLIENT_ID / M5_CLIENT_SECRET are not set in this terminal"; say(`X0: ${o.skipped}, so the refresh check is skipped.`); return; }
  if (!yes(await ask("X0: refresh the token now (the old refresh token stops working; the new one is saved to the token file)? y/N"))) { o.skipped = "you did not type y"; say("X0: refresh skipped."); return; }
  const old = REFRESH;
  const r = await refreshWith(old);
  o.status = r.status;
  if (r.status === 200 && typeof r.json?.access_token === "string") {
    const fresh = typeof r.json.refresh_token === "string" && r.json.refresh_token ? r.json.refresh_token : null;
    addSecret(r.json.access_token); addSecret(fresh);
    Object.assign(o, { hasAccess: true, hasNewRefresh: !!fresh, newRefreshDiffers: !!fresh && fresh !== old, expiresIn: Number.isFinite(r.json.expires_in) ? r.json.expires_in : null });
    TOKEN = r.json.access_token;
    if (fresh) { OLD_REFRESH = old; REFRESH = fresh; }
    const saved = saveToken(TOKEN, fresh, Number.isFinite(r.json.expires_in) ? r.json.expires_in : 7200);
    say(`X0: refreshed. New token ends ..${TOKEN.slice(-2)}, expires in ${o.expiresIn ?? "?"} s; new refresh token: ${fresh ? (o.newRefreshDiffers ? "yes (different)" : "yes, but the SAME as before") : "NO"}; ${saved ? "saved to the token file" : "NOT SAVED"}.`);
  } else {
    o.error = word(r.json?.error) ?? undefined;
    say(`X0: the refresh answered ${errText(r)}. The token file is unchanged.`);
    // S-151 F3: 402, 403 and 429 stop the whole session here too (they are not an answer about the refresh token, so no verdict is drawn from them).
    // The refresh token is NOT dead in those cases: the token file keeps it.
    if ([402, 403, 429].includes(r.status)) { saveResults(); hardStop(r, "POST /2/oauth2/token"); }
    if (r.status === 400 || r.status === 401) throw new Halt("STOPPED: X refused the refresh token. Run scripts/m5-token.mjs --platform x again.", { kind: "abort", tokenDead: true });
    // 5xx or no answer: X may or may not have used the refresh token up. The old access token still works until it runs out; if a later step says 401, run the token script again.
    say(`X0: no usable answer. If X handled the refresh and only the answer was lost, the refresh token in the file may be used up: the saved access token still works until it expires. Going on; if X answers 401 later, run scripts/m5-token.mjs --platform x again.`);
  }
  saveResults();
}
/** The single-use proof: the OLD refresh token, once. Run LAST (before the revoke), because a server that treats re-use as theft may end the whole token family. */
async function oldRefreshStep() {
  const o = (R.obs.old_refresh = {});
  if (!OLD_REFRESH) { o.skipped = "no refresh was done in this session, so there is no old refresh token to try"; return; }
  if (!haveClient()) { o.skipped = "no client id/secret in this terminal"; return; }
  say("");
  say("X6: single-use proof. The refresh token from BEFORE the X0 refresh is tried once; X should refuse it. (If X treats re-use as theft it may also end the new token: that is why this is the last step.)");
  if (!yes(await ask("try the old refresh token once? y/N"))) { o.skipped = "you did not type y"; return; }
  const r = await refreshWith(OLD_REFRESH);
  o.status = r.status; o.error = word(r.json?.error) ?? undefined;
  if (r.status === 200 && typeof r.json?.access_token === "string") {
    const fresh = typeof r.json.refresh_token === "string" && r.json.refresh_token ? r.json.refresh_token : null;
    addSecret(r.json.access_token); addSecret(fresh);
    TOKEN = r.json.access_token; if (fresh) REFRESH = fresh;
    saveToken(TOKEN, fresh, Number.isFinite(r.json.expires_in) ? r.json.expires_in : 7200);
    say("X6: the OLD refresh token WORKED. It is not single-use (XA-03 refuted). The newest tokens are saved.");
  } else {
    say(`X6: the old refresh token was refused (${errText(r)}).`);
    // S-151 F3: 402, 403 and 429 are not "refused as expected": they stop the session (the verdict for XA-03 says not tested).
    if ([402, 403, 429].includes(r.status)) { OLD_REFRESH = ""; saveResults(); hardStop(r, "POST /2/oauth2/token (old refresh token)"); }
  }
  OLD_REFRESH = "";
  saveResults();
}

// ---------------------------------------------------------------------------------------------------------------
// X0: who am I, what credit is there, what does reading the credit cost.
// ---------------------------------------------------------------------------------------------------------------
function creditsOf(json) {
  const names = ["total_balance", "prepaid_balance", "free_balance"];
  const d = json?.data && typeof json.data === "object" ? json.data : null;
  const where = d && names.every((n) => n in d) ? "data" : json && names.every((n) => n in json) ? "top" : null;
  const src = where === "data" ? d : json;
  const vals = where ? names.map((n) => src[n]) : [];
  const nums = vals.map((x) => (typeof x === "number" ? x : typeof x === "string" && /^-?\d+(\.\d+)?$/.test(x) ? Number(x) : NaN));
  const types = [...new Set(vals.map((x) => typeof x))];
  return { where, fieldsPresent: !!where && nums.every(Number.isFinite), valueType: types.join("/") || "nothing", total: where && Number.isFinite(nums[0]) ? nums[0] : null };
}
async function readCredits(slot) {
  const r = await call(`credits:${slot}`, PRICE.credits, "GET", "/2/usage/credits");
  hardStop(r, "GET /2/usage/credits");
  const c = r.status === 200 ? creditsOf(r.json) : { where: null, fieldsPresent: false, valueType: "nothing", total: null };
  if (!R.obs.credits) R.obs.credits = { status: r.status, where: c.where, fieldsPresent: c.fieldsPresent, valueType: c.valueType };
  return c.total;
}
async function x0() {
  say("");
  say("---- X0: the token, who you are, the credit ----");
  if (FILE_INFO.expired) {
    say(`The saved access token has expired (${FILE_INFO.expires_at}). It has to be refreshed first.`);
    await refreshStep();
    if (R.obs.refresh?.status !== 200) throw new Halt("STOPPED: the access token has expired and could not be refreshed. Run scripts/m5-token.mjs --platform x again.", { kind: "abort" });
  }
  const me = await call("users/me", PRICE.usersMe, "GET", "/2/users/me");
  hardStop(me, "GET /2/users/me");
  const id = me.json?.data?.id, name = me.json?.data?.username;
  R.obs.users_me = { status: me.status, hasId: typeof id === "string" && /^\d{1,20}$/.test(id), hasUsername: typeof name === "string" && /^\w{1,30}$/.test(name) };
  if (!R.obs.users_me.hasId) throw new Halt(`STOPPED: X0 failed (${errText(me)}). X did not give a usable account id (XA-21). Nothing is posted.`, { kind: "abort" });
  ME = { id, username: R.obs.users_me.hasUsername ? name : "" };
  say(`X0: X accepts the token. The account's id ends ..${id.slice(-4)}${ME.username ? `, handle @${ME.username}` : ""} (neither is saved in the results).`);
  const a = await readCredits("a");
  const b = await readCredits("b");
  R.obs.credits_a = a; R.obs.credits_b = b;
  say(`X0: credits read twice: ${a === null ? "no readable balance" : usd(a)} then ${b === null ? "no readable balance" : usd(b)} (XA-09 shape, XA-10: does reading cost anything?).`);
  if (b !== null && b < 0.6) say(`!!! Your credit is ${usd(b)}. This session may spend up to ${usd(CAP_USD)}. Add credits first if that is not enough. !!!`);
  saveResults();
  if (!R.obs.refresh && !FILE_INFO.expired) await refreshStep();
}

// ---------------------------------------------------------------------------------------------------------------
// Posting
// ---------------------------------------------------------------------------------------------------------------
let lastSendAt = 0;
let busy = false;
const urlOf = (id) => `https://x.com/${ME.username || "i"}/status/${id}`;
const byHand = (id) => `open ${urlOf(id)} , click the "..." at the top right of the post, "Delete post", confirm`;

function preview(id, step) {
  say("");
  say(`---- ${id}: ${step.decides} ----`);
  say(`POST ${API}/2/tweets   {"text": ...}`);
  say("!!! THIS POST WILL BE PUBLIC on x.com until you delete it (usually a few minutes). !!!");
  say(`price: ${step.expect}; ceiling counted: ${usd(step.ceiling)}; ceilings so far ${usd(R.spend.ceiling_sum_usd)} of ${usd(CAP_USD)}; posts sent so far (all runs) ${attempts} of ${MAX_POSTS}`);
  say(`text as sent (${step.text.length} characters):`);
  say("-----");
  say(step.text);
  say("-----");
}

/** Plan one post: preview, ask, wait out the gap, send once. Returns the record (outcome: created | refused | unknown | skipped). */
async function post(id) {
  const step = STEPS[id];
  const rec = { id, outcome: "skipped", text_length: step.text.length, sent_at: null, http_status: null, post_id: null, error: null, user: {}, delete: { asked: false, answered: null, http_status: null, deleted: false }, online: false };
  R.posts.push(rec);
  if (attempts >= MAX_POSTS) { say(`LIMIT: ${MAX_POSTS} posts have been sent already. ${id} is NOT sent.`); rec.note = "post limit reached"; saveResults(); return rec; }
  preview(id, step);
  const a = await ask(`send? y/N   (${id})`);
  if (!yes(a)) { say(`${id}: not sent (you did not type y).`); saveResults(); return rec; }
  if (busy) throw new Halt("internal error: two sends at once (refused)", { kind: "abort" });
  busy = true;
  try {
    reserve(`post ${id}`, step.ceiling);
    const wait = lastSendAt + GAP_MS - Date.now();
    if (lastSendAt && wait > 0) { say(`(waiting ${Math.ceil(wait / 1000)} s: minimum gap between posts)`); await sleep(wait); }
    attempts++;
    lastSendAt = Date.now();
    rec.sent_at = new Date(lastSendAt).toISOString();
    rec.sent_at_ms = lastSendAt;
    // From this moment until X answers, the post MAY exist. Record it as unknown (and save it) BEFORE the request leaves, so Ctrl+C, a closed
    // window or a crash in the middle can never report "nothing online" for it. It is never sent again.
    rec.outcome = "unknown"; rec.error = { reason: "in_flight" };
    R.obs.posts[id] = { outcome: "unknown", http_status: null };
    saveResults();
    const r = await xcall("POST", "/2/tweets", { body: { text: step.text } });
    R.calls.push({ label: `post ${id}`, method: "POST", path: "/2/tweets", http_status: r.status, net_error: r.error ?? null, shape: r.json ? shapeOf(r.json) : null });
    rec.http_status = r.status; rec.error = null;
    const pid = r.json?.data?.id;
    const idOk = typeof pid === "string" && /^[0-9]{1,19}$/.test(pid);
    const textOk = typeof r.json?.data?.text === "string";
    const o = (R.obs.posts[id] = { outcome: "unknown", http_status: r.status, idOk, textOk });
    if (r.status === 201 && idOk && textOk) {
      rec.outcome = "created"; rec.post_id = pid; rec.online = true; o.outcome = "created";
      say(`${id}: X answered 201 and gave the post id ending ..${pid.slice(-4)}.`);
    } else if (r.status === 201) {
      rec.outcome = "unknown"; rec.error = { reason: "unreadable_success", ...problem(r) };
      say(`${id}: unknown, check x.com by hand. X answered 201 but gave no usable post id (XA-07), so the post may be live and cannot be deleted from here. It is NOT sent again.`);
    } else {
      rec.error = { ...problem(r), net_error: r.error ?? null };
      Object.assign(o, { title: rec.error.title, detail: rec.error.detail });
      // The X4 duplicate test is MEANT to be refused with a 403: that is an answer, not a stop.
      if (id === "X4" && r.status === 403) {
        rec.outcome = "refused"; o.outcome = "refused";
        say(`${id}: X REFUSED the second copy (${errText(r)}). Nothing was created.`);
      } else {
        if ([401, 402, 403, 429].includes(r.status)) { rec.outcome = "refused"; o.outcome = "refused"; rec.error.reason = "stopped_session"; saveResults(); }
        hardStop(r, "POST /2/tweets"); // throws
        if (r.status === 400) { rec.outcome = "refused"; o.outcome = "refused"; say(`${id}: X REFUSED the post (${errText(r)}). Nothing was written. It is NOT sent again.`); }
        else { rec.outcome = "unknown"; say(`${id}: unknown, check x.com by hand (${errText(r)}). The post may or may not be live. It is NOT sent again.`); }
      }
    }
  } finally { busy = false; saveResults(); }
  return rec;
}

/** After a lost/unreadable answer: the post may be live. Continue only on an explicit y. */
async function unknownGate(rec) {
  say(`${rec.id}: the outcome is unknown, so it may be live. Look at your profile on x.com (text starting "Spectravo test") before anything else.`);
  if (!yes(await ask("go on with the next step? y/N"))) throw new Halt(`Stopped by you after ${rec.id} (outcome unknown).`);
}
/** What the credit balance did across a step. A balance that did not move is NOT "the step was free": X's number may lag (S-151 F4). */
function noteBalance(step, before, after, { expectFree = false } = {}) {
  if (typeof before !== "number" || typeof after !== "number") { say(`${step}: the credit balance could not be read before and after, so the Usage page change you type below is the only measure.`); return; }
  const d = Math.round((before - after) * 1e6) / 1e6;
  const late = d < 0.0145;
  say(`${step}: the credit balance moved by ${usd(d)}${late ? (expectFree ? " (that is what 'not billed' looks like, and also what a balance that has not caught up looks like)" : " (X's balance may not have caught up yet)") : ""}. ${late ? "Only the Usage page change you type next decides this one." : "The Usage page change you type next is the better measure."}`);
}
/** The number the person reads off the console Usage page; Enter skips. */
async function askUsage(key, what) {
  const a = await ask(`Console Usage page: how many dollars did ${what} add? Type the number (like 0.015). Enter skips; then only the credit balance is left to go by, and it can lag (a check whose balance did not move says NOT TESTED)`);
  if (!a) return null;
  const n = parseUsd(a);
  if (n === null) { say("(not understood as an amount: skipped)"); return null; }
  R.obs.usage[key] = n;
  return n;
}

// ---------------------------------------------------------------------------------------------------------------
// Timeline reads
// ---------------------------------------------------------------------------------------------------------------
const isoS = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
let endTimeRefused = false; // XA-16: once X has refused end_time, no later read sends it (the design's fallback)
async function timeline(label, { startMs, endMs, withEnd = true }) {
  withEnd = withEnd && !endTimeRefused;
  const q = `max_results=5&tweet.fields=created_at,text,entities&start_time=${isoS(startMs)}${withEnd ? `&end_time=${isoS(endMs)}` : ""}`;
  const r = await call(label, PRICE.timeline, "GET", `/2/users/${ME.id}/tweets?${q}`);
  hardStop(r, "GET /2/users/{id}/tweets");
  const data = Array.isArray(r.json?.data) ? r.json.data : r.status === 200 && r.json?.meta?.result_count === 0 ? [] : null;
  return { r, data };
}
let x1Returned = 0;
/** X1: poll the timeline at 10, 20, 30, 60, 120, 300 s until the post shows. Also the end_time check (XA-16). */
async function pollX1(rec) {
  let withEnd = true, firstSeenS = null, polls = 0, lastPollS = 0;
  for (const s of POLL_AT_S) {
    const due = rec.sent_at_ms + s * 1000 * SCALE;
    if (due > Date.now()) await sleep(due - Date.now());
    let res = await timeline(`poll X1 @${s}s`, { startMs: rec.sent_at_ms - 120_000, endMs: rec.sent_at_ms + 300_000, withEnd });
    polls++; lastPollS = s;
    if (withEnd && !R.obs.end_time) {
      R.obs.end_time = { status: res.r.status, ...(res.r.status !== 200 ? { detail: problem(res.r).detail } : {}) };
      if (res.r.status === 400) { // end_time refused (or a future time refused): record it, go on without it (design 6a fallback)
        say(`X1: the timeline read WITH end_time was refused (${errText(res.r)}). Going on without end_time (XA-16).`);
        withEnd = false;
        endTimeRefused = true;
        res = await timeline(`poll X1 @${s}s (no end_time)`, { startMs: rec.sent_at_ms - 120_000, endMs: 0, withEnd: false });
        polls++;
      }
    }
    if (res.data) x1Returned += res.data.length;
    const found = !!res.data?.some((t) => t.id === rec.post_id);
    say(`X1: timeline read at ${s} s: ${res.r.status === 200 ? `${res.data?.length ?? "?"} post(s), ours ${found ? "IS there" : "is not there yet"}` : errText(res.r)}.`);
    if (found) { firstSeenS = s; break; }
  }
  R.obs.lag = { firstSeenS, lastPollS, polls };
  R.obs.x1_returned = x1Returned;
  say(firstSeenS === null ? `X1: the post did not show in the timeline within ${lastPollS} s (XA-17).` : `X1: the post first showed at the ${firstSeenS} s read (XA-17: the design assumes 120 s or less).`);
  saveResults();
}

// ---------------------------------------------------------------------------------------------------------------
// Deleting
// ---------------------------------------------------------------------------------------------------------------
async function deleteOne(rec) {
  rec.delete.asked = true;
  const a = await ask(`delete this post? y/N   (${rec.id}, ${urlOf(rec.post_id)})`);
  rec.delete.answered = yes(a) ? "y" : "n";
  if (!yes(a)) { say(`${rec.id}: NOT deleted (you did not type y). It stays online.`); saveResults(); return; }
  const r = await call(`delete ${rec.id}`, PRICE.delete, "DELETE", `/2/tweets/${rec.post_id}`, { exempt: true });
  rec.delete.http_status = r.status;
  const ok = r.status === 200 && r.json?.data?.deleted === true;
  if (ok) {
    rec.delete.deleted = true; rec.online = false; say(`${rec.id}: deleted (HTTP 200, deleted: true).`);
    const u = parseUsd(await ask(`Console Usage page: how many dollars did deleting ${rec.id} add? Type the number (like 0.005) or press Enter to skip`));
    R.obs.deletes.push({ id: rec.id, ok: true, usd: u });
  } else if (r.status === 404) {
    // A 404 does NOT prove the post is gone (a wrong path also answers 404): it stays on the still-online list until a person has looked.
    rec.delete.deleted = false; rec.delete.note = "not_found_unproven"; rec.online = true;
    say(`${rec.id}: UNKNOWN: X answered 404 to the delete. That does NOT prove the post is gone. It stays on the still-online list: confirm by hand (${byHand(rec.post_id)}).`);
  } else if ([401, 402, 403, 429].includes(r.status)) { saveResults(); hardStop(r, "DELETE /2/tweets/{id}"); }
  else say(`${rec.id}: NOT deleted (${errText(r)}). It stays online: delete it by hand (${byHand(rec.post_id)}).`);
  saveResults();
}

// ---------------------------------------------------------------------------------------------------------------
// The session
// ---------------------------------------------------------------------------------------------------------------
const online = (posts) => posts.filter((p) => p.online);
function sayEarlier() {
  const ps = allPosts().filter((p) => EARLIER.some((run) => run.posts?.includes(p)));
  const sentIds = [...new Set(ps.filter((p) => p.sent_at && !retryable(p)).map((p) => p.id))];
  say(`  * EARLIER RUN(S) FOUND in ${RESULTS_FILE}: ${EARLIER.length} run(s), ${attempts} POST attempt(s). They COUNT toward the ${MAX_POSTS}: ${Math.max(0, MAX_POSTS - attempts)} left. That file is never overwritten, this run adds to it.`);
  say(`  * Already sent, NOT sent again by this run: ${sentIds.join(", ") || "none"}.`);
  printOnline(online(ps), ps.filter((p) => p.outcome === "unknown"));
}
function printOnline(on, unknown) {
  for (const p of on) { say(`${p.id}  ${urlOf(p.post_id)}${p.delete?.note ? "   (the delete answered 404: NOT proven gone, look by hand)" : ""}`); say(`      delete by hand: ${byHand(p.post_id)}`); }
  for (const p of unknown) say(`${p.id}  UNKNOWN: ${p.error?.reason === "in_flight" ? "the request was still on its way when the session ended, so it may be online" : "it may be online but X gave no usable id"}. Look on your profile on x.com for text starting "Spectravo test" and delete it by hand.`);
}

async function session() {
  say("Spectravo B0 live check, X (design 11b, X0-X5).");
  say("  * It will post on YOUR X ACCOUNT, in public, throwaway text starting 'Spectravo test'. Every post can be seen by anyone until it is deleted.");
  say(`  * At most ${MAX_POSTS} posts${EARLIER.length ? " IN TOTAL across all runs in this folder" : ""}, one at a time, at least ${GAP_MS / 1000} s apart. Expected cost about $0.29, ceiling about $0.55 (the Usage page in the X console is the truth).`);
  say(`  * Hard stop: the ceilings of everything it does add up; a call that would pass ${usd(CAP_USD)} is not made.`);
  say('  * Before every post you are asked "send? y/N". Only y sends. Before every delete you are asked "delete this post? y/N". Only y deletes.');
  say("  * Any 401, 402, 403 or 429 stops everything. A lost answer is never re-sent.");
  say(`  * Token: ${TOKEN_FILE} (never printed). Results: ${RESULTS_FILE} and ${SUMMARY_FILE} (no tokens).`);
  say(`  * API: ${API}`);
  if (EARLIER.length) sayEarlier();
  say("");
  const go = await ask("Type go to start (anything else quits and sends nothing):");
  if (go.toLowerCase() !== "go") throw new Halt("Not started: you did not type go. Nothing was sent.");
  if (!yes(await ask("Did you create the developer app while signed in as the X account that posts (so the app belongs to it)? y/N"))) {
    throw new Halt("Not started: if the app belongs to another account, reading costs 5 times more and the ceiling passes your maximum (design 11b, A2). Create the app under the posting account. Nothing was sent.");
  }
  if (EARLIER.length) {
    if (attempts >= MAX_POSTS) throw new Halt(`LIMIT: the earlier run(s) already used all ${MAX_POSTS} posts. Nothing more is sent unless you choose the revoke below. Delete the posts listed above by hand.`);
    if (!yes(await ask("Go on from where the earlier run(s) stopped? Steps already sent are NOT sent again. y/N"))) throw new Halt("Stopped by you: nothing was sent. The earlier results are kept.");
  }
  await x0();

  // X1: plain post, then the timeline polls.
  let x1 = lastOf("X1");
  if (doneEarlier("X1")) say("X1: sent by an earlier run: NOT sent again.");
  else {
    x1 = await post("X1");
    if (x1.outcome === "skipped") throw new Halt("X1 is the base of every other check, so without it nothing else is sent. Stopped.");
    if (x1.outcome === "unknown") await unknownGate(x1);
    if (x1.outcome === "refused") say("X1 was refused: X4 (the duplicate test) will have nothing to copy and is skipped.");
    if (x1.outcome === "created") {
      await pollX1(x1);
      if (ME.username) {
        x1.user.link_opens = yes(await ask(`Open ${urlOf(x1.post_id)} in your browser. Does it open the post? y/N`));
        R.obs.link_opens = x1.user.link_opens;
      }
      await askUsage("X1", "X1 (the post and the timeline reads of its row)");
      saveResults();
    }
  }

  // X2: bare domain. The balance is read just before and just after, with nothing else in between.
  let x2 = null;
  if (doneEarlier("X2")) say("X2: sent by an earlier run: NOT sent again.");
  else {
    const before = await readCredits("before X2");
    x2 = await post("X2");
    if (x2.outcome === "created" || x2.outcome === "unknown") {
      const after = await readCredits("after X2");
      R.obs.balance.X2 = { before, after };
      noteBalance("X2", before, after);
      if (x2.outcome === "created") await askUsage("X2", "X2 (the bare-domain post)"); else await unknownGate(x2);
    }
  }
  // X3: https link and & < >
  let x3 = null;
  if (doneEarlier("X3")) say("X3: sent by an earlier run: NOT sent again.");
  else {
    x3 = await post("X3");
    if (x3.outcome === "created" || x3.outcome === "unknown") {
      const after = await readCredits("after X3");
      R.obs.balance.X3 = { before: R.obs.balance.X2?.after ?? null, after };
      noteBalance("X3", R.obs.balance.X3.before, after);
      if (x3.outcome === "created") await askUsage("X3", "X3 (the link post)"); else await unknownGate(x3);
    }
  }

  // X4: the same text as X1, while X1 still exists.
  let x4 = null;
  const x1Live = lastOf("X1");
  if (doneEarlier("X4")) say("X4: sent by an earlier run: NOT sent again.");
  else if (!x1Live || !x1Live.online) say("X4: skipped. It needs X1 to still exist (same text while the first is online), and X1 is not online.");
  else {
    const before = await readCredits("before X4");
    x4 = await post("X4");
    if (x4.outcome === "refused" || x4.outcome === "created") {
      const after = await readCredits("after X4");
      R.obs.balance.X4 = { before, after };
      noteBalance("X4", before, after, { expectFree: x4.outcome === "refused" });
      if (x4.outcome === "created") say("X4: X ACCEPTED the identical text (XA-12 refuted): a second post exists and will be offered for deletion.");
      await askUsage("X4", "X4 (the duplicate)");
    } else if (x4.outcome === "unknown") await unknownGate(x4);
  }
  const c = R.obs.credits_a !== null && R.obs.credits_b !== null && typeof R.obs.credits_a === "number" && typeof R.obs.credits_b === "number" ? Math.round((R.obs.credits_a - R.obs.credits_b) * 1e6) / 1e6 : null;
  R.obs.credits_call_usd = c;

  // The reads that need time to have passed: the X3 matcher (XA-14) and the 24-hour look-back from X4's moment (XA-15).
  const x3rec = lastOf("X3");
  if (x3rec?.outcome === "created" && x3rec.online) await x3Matcher(x3rec);
  const x4rec = lastOf("X4");
  if (x4rec?.sent_at_ms) await lookback(x4rec);

  // X5: deletes
  say("");
  say("---- X5: deleting what is online ----");
  for (const p of online(allPosts().filter((x) => x.post_id && x.online))) { await deleteOne(p); }
  R.ended_because = "all planned steps done";
}

/** X3 as the timeline shows it: is the text equal to ours once the escapes and the link are undone (XA-14)? */
async function x3Matcher(rec) {
  const wait = rec.sent_at_ms + MATCHER_WAIT_S * 1000 * SCALE - Date.now();
  if (wait > 0) { say(`(waiting ${Math.ceil(wait / 1000)} s so X3 is not brand new when it is read back)`); await sleep(wait); }
  const { r, data } = await timeline("matcher X3", { startMs: rec.sent_at_ms - 120_000, endMs: rec.sent_at_ms + 300_000 });
  const m = (R.obs.x3_read = { status: r.status, found: false });
  const hit = data?.find((t) => t.id === rec.post_id);
  if (hit) {
    const urls = Array.isArray(hit.entities?.urls) ? hit.entities.urls : [];
    Object.assign(m, { found: true, rawAmp: /&(?:amp|lt|gt);/.test(hit.text), rawTco: /https?:\/\/t\.co\//.test(hit.text), entityUrls: urls.length, equal: maskOurs(STEPS.X3.text) === maskTimeline(hit.text) });
    say(`X3 as the timeline shows it: ${m.equal ? "equal to ours after unescape + link masking" : "NOT equal to ours after unescape + link masking"} (escapes: ${m.rawAmp ? "yes" : "no"}, t.co: ${m.rawTco ? "yes" : "no"}).`);
  } else say(`X3: not in the timeline answer (${r.status === 200 ? "not visible yet" : errText(r)}): XA-14 not tested.`);
  saveResults();
}
async function lookback(rec) {
  const startMs = rec.sent_at_ms - 24 * 3_600_000;
  const { r, data } = await timeline("lookback 24h", { startMs, endMs: rec.sent_at_ms + 300_000 });
  const l = (R.obs.lookback = { status: r.status, ...(r.status !== 200 ? { detail: problem(r).detail } : {}) });
  if (r.status === 200 && data) {
    const times = data.map((t) => Date.parse(t.created_at));
    const onlineIds = allPosts().filter((p) => p.online && p.post_id && p.sent_at_ms && p.sent_at_ms < rec.sent_at_ms).map((p) => p.post_id);
    Object.assign(l, { count: data.length, newestFirst: times.every((t, i) => i === 0 || times[i - 1] >= t), allInWindow: times.every((t) => Number.isFinite(t) && t >= startMs - 1000), hasAllOnline: onlineIds.every((id) => data.some((t) => t.id === id)) });
    say(`24-hour look-back: ${data.length} post(s), newest first: ${l.newestFirst}, all inside the window: ${l.allInWindow}, all our online posts there: ${l.hasAllOnline}.`);
  } else say(`24-hour look-back: ${errText(r)}.`);
  saveResults();
}

// ---------------------------------------------------------------------------------------------------------------
// The end: still-online list, the assumptions table, spend, results files, optional revoke.
// ---------------------------------------------------------------------------------------------------------------
function assumptions() {
  try { return JSON.parse(fs.readFileSync(path.join(REPO, "src", "platforms", "x", "assumptions.json"), "utf8")).assumptions; } catch { return null; }
}
function tableLines() {
  const list = assumptions();
  const obs = mergedObs();
  obs.posts = { ...(obs.posts ?? {}) };
  const L = [];
  if (!list) return ["(the assumptions list src/platforms/x/assumptions.json could not be read)"];
  const counts = { confirmed: 0, refuted: 0, "not tested": 0 };
  R.verdicts = {};
  for (const a of list) {
    let res;
    try { res = VERDICTS[a.check](obs); } catch { res = { status: "not tested", evidence: "the check itself failed (a bug in the runner)" }; }
    counts[res.status]++;
    R.verdicts[a.id] = { check: a.check, fact: a.fact, ...res };
    L.push(`${a.id}  ${a.fact.padEnd(3)} ${a.check.padEnd(20)} ${res.status.toUpperCase().padEnd(10)} ${res.evidence}`);
  }
  L.push(`Total: ${counts.confirmed} confirmed, ${counts.refuted} refuted, ${counts["not tested"]} not tested (of ${list.length}).`);
  L.push("Nothing was written into assumptions.json. REFUTED ones are small fixes: the 'if wrong' line of each entry says where.");
  return L;
}
function summaryLines() {
  const L = [];
  L.push("B0 X live check: what was learned");
  L.push(`(run ${R.started_at}${EARLIER.length ? `, together with ${EARLIER.length} earlier run(s) in this folder` : ""}; no tokens, no account id or handle in this file)`);
  L.push("");
  L.push("The X assumptions (all were 'UNVERIFIED until B0' before this run):");
  L.push(...tableLines());
  L.push("");
  const mine = R.posts.filter((p) => p.sent_at).length;
  const posts = ["X1", "X2", "X3", "X4"].map((id) => { const p = lastOf(id); return `${id}: ${!p || p.outcome === "skipped" ? "not sent" : p.outcome === "created" ? `accepted (HTTP ${p.http_status})` : p.outcome === "refused" ? `refused (HTTP ${p.http_status}${p.error?.detail ? `: ${p.error.detail}` : ""})` : "UNKNOWN outcome, look on x.com by hand"}`; });
  L.push(`Posts sent: ${attempts} of max ${MAX_POSTS}${EARLIER.length ? ` (${attempts - mine} by earlier runs, ${mine} by this one)` : ""}. ${posts.join("; ")}.`);
  L.push(`Spend: the ceilings of everything done (this run and earlier runs in this folder) add up to ${usd(R.spend.ceiling_sum_usd)} (cap ${usd(CAP_USD)}). That is an upper bound, not a bill: read the real number on the Usage page.`);
  const typed = Object.entries(R.obs.usage ?? {}).map(([k, v]) => `${k} ${usd(v)}`);
  L.push(`Usage-page numbers you typed: ${typed.join(", ") || "none"}.`);
  const rl = Object.entries(R.rate_limits).slice(0, 3).map(([k, v]) => `${k}: ${JSON.stringify(v)}`);
  if (rl.length) L.push(`Rate-limit headers seen: ${rl.join("; ")}`);
  L.push(`Ended because: ${R.ended_because}`);
  return L;
}
function finish(reason) {
  if (finished) return;
  finished = true;
  R.ended_because = reason ?? R.ended_because ?? "unknown";
  R.finished_at = new Date().toISOString();
  // S-151 F5: the post id only. The address (which holds the handle) is built when it is PRINTED, never saved: the results files keep no handle.
  R.still_online = online(allPosts()).map((p) => ({ id: p.id, post_id: p.post_id }));
  const unknown = allPosts().filter((p) => p.outcome === "unknown");
  say("");
  say("==== Posts still online ====");
  if (!R.still_online.length && !unknown.length) say("None. Every post that was sent has been deleted.");
  printOnline(online(allPosts()), unknown);
  say("");
  say("==== What was learned ====");
  const lines = summaryLines();
  for (const l of lines) say(l);
  saveResults();
  try { fs.writeFileSync(SUMMARY_FILE, hide(`${lines.join("\n")}\n`), { mode: 0o600 }); say(""); say(`Saved: ${RESULTS_FILE}  and  ${SUMMARY_FILE}`); } catch (e) { say(`WARNING: could not write the summary file (${netCode(e)}). Copy the text above.`); }
}

/** Optional last step: revoke at X and delete the token file, with the token script's own --cleanup (one revoke implementation). */
async function offerRevoke() {
  say("");
  const on = allPosts().some((p) => p.online);
  if (on) say("Note: some posts are still online (the list follows at the end). After the revoke this script can no longer delete them; you would delete them by hand.");
  let a;
  try { a = await ask("Revoke the token at X and delete the token file now (this is the end of B0)? y/N"); } catch { a = ""; }
  if (!yes(a)) { say(`Not revoked. The token file is still at ${TOKEN_FILE}. When you are done: node scripts/m5-token.mjs --platform x --cleanup`); return; }
  if (!haveClient()) { say("Cannot revoke from here: M5_CLIENT_ID and M5_CLIENT_SECRET are not set in this terminal. Set them, then run: node scripts/m5-token.mjs --platform x --cleanup"); return; }
  R.spend.ceiling_sum_usd = Math.round((R.spend.ceiling_sum_usd + PRICE.cleanupReads) * 1e6) / 1e6; // its two "who am I" reads
  const out = spawnSync(process.execPath, [path.join(HERE, "m5-token.mjs"), "--platform", "x", "--cleanup"], { encoding: "utf8", env: process.env, timeout: 60_000 });
  const lines = `${out.stdout ?? ""}${out.stderr ?? ""}`.split(/\r?\n/).map((l) => oneLine(l, 400)).filter(Boolean);
  R.obs.revoke = { ran: true, exit_code: out.status, proven: out.status === 0 && lines.some((l) => /^revoked at X \(proven/.test(l)), line: lines[0] ?? null };
  for (const l of lines) say(l);
  say(out.status === 0 ? "Revoke step finished (see the lines above for what was proven)." : "The revoke step did not fully succeed: follow the by-hand steps above.");
  saveResults();
}

/** After a stop that is not a refusal by X (a cap, a "no" at a prompt, a lost answer): a public post must not be left lying around, so each one online is offered for deletion. */
async function offerDeletes() {
  const on = allPosts().filter((x) => x.post_id && x.online);
  if (!on.length) return;
  say("");
  say("---- the session stopped, but these posts are still online (public) ----");
  for (const p of on) await deleteOne(p);
}

process.on("SIGINT", () => {
  say("\nStopped with Ctrl+C. Nothing more is sent.");
  finish("stopped with Ctrl+C");
  process.exit(130);
});

readToken();
loadEarlier();
let code = 0;
let tokenDead = false;
let normalEnd = false;
let noMoreCalls = false;
try {
  await session();
  normalEnd = true;
} catch (e) {
  if (e instanceof Halt) {
    say(`\n${e.message}`);
    R.ended_because = e.message;
    tokenDead = e.tokenDead;
    noMoreCalls = e.noMoreCalls;
    code = e.kind === "abort" ? 2 : 0;
  } else { say(`\nunexpected error (${netCode(e)}); details hidden so no secret can leak`); R.ended_because = `unexpected error (${netCode(e)})`; code = 2; }
}
if (!normalEnd && !noMoreCalls) { try { await offerDeletes(); } catch { /* ended or refused: the still-online list below says what is left */ } }
if (normalEnd) {
  try { await oldRefreshStep(); } catch (e) {
    // a 402/403/429 on the old-refresh step: say so plainly (the results so far stand); nothing more is sent
    if (e instanceof Halt) { say(`\n${e.message}`); R.ended_because = e.message; code = 2; tokenDead = tokenDead || e.tokenDead; }
  }
}
if (!tokenDead) { try { await offerRevoke(); } catch { /* the results below stand */ } }
finish(R.ended_because);
rl.close();
process.stdout.write("", () => process.exit(code));
