// Pure helpers for scripts/m5-x-live.mjs (B0): the verdict for each X assumption (src/platforms/x/assumptions.json) and the small text matcher.
// No network, no files, no secrets: it only reads the OBSERVATIONS the runner collected (statuses, shapes, numbers) and says
// "confirmed", "refuted" or "not tested" with one line of evidence. It never edits assumptions.json: a person writes the result down.
//
// The matcher functions below are the B0 runner's own copy (design 6a "Match"); the provider (B1) is not built yet. When it is, it gets
// its own tested copy and these two stay as the runner's independent check.

/** Dollars from a typed line ("$0.23", "0.23"): null when it is not a plain amount of at most 1 dollar. */
export function parseUsd(line) {
  const t = String(line ?? "").trim().replace(/^\$/, "");
  if (!/^\d{1,2}(\.\d{1,6})?$/.test(t)) return null;
  const n = Number(t);
  return n <= 1 ? n : null;
}

/** What a JSON answer looks like, without any value: keys and types only (safe to save). */
export function shapeOf(v, depth = 0) {
  if (v === null) return "null";
  if (Array.isArray(v)) return v.length === 0 ? "[]" : depth >= 4 ? "[...]" : [shapeOf(v[0], depth + 1)];
  if (typeof v === "string") return /^\d+$/.test(v) ? `digits(${v.length})` : "string";
  if (typeof v === "object") {
    if (depth >= 4) return "{...}";
    const o = {};
    for (const k of Object.keys(v).slice(0, 30)) o[k] = shapeOf(v[k], depth + 1);
    return o;
  }
  return typeof v;
}

const HTML = { "&amp;": "&", "&lt;": "<", "&gt;": ">" };
/** XA-14: the timeline HTML-escapes & < > (ASSUMED). */
export const unescapeHtml = (s) => String(s).replace(/&(?:amp|lt|gt);/g, (m) => HTML[m]);
const URL_MARK = "\u0001URL\u0001";
/** Our own text: every link becomes one placeholder. */
export const maskOurs = (text) => String(text).replace(/https?:\/\/[^\s]+/g, URL_MARK);
/** The timeline's text: every link (t.co normally; a full address if X ever shows one) becomes the same placeholder, then the escapes are undone. */
export const maskTimeline = (text) => unescapeHtml(String(text).replace(/https?:\/\/[^\s]+/g, URL_MARK));
export const sameText = (ours, timelineText) => maskOurs(ours) === maskTimeline(timelineText);

const C = "confirmed", R = "refuted", N = "not tested";
const v = (status, evidence) => ({ status, evidence });
const money = (n) => `$${n.toFixed(3)}`;
const near = (x, target, tol) => Math.abs(x - target) <= tol;

// The prices the verdicts compare with (USD, from X's pricing page as the design read it). A step that was billed cannot have cost LESS than the plain price.
const PLAIN = 0.015;
const MOVED = 0.0145; // below this, the number says "nothing was billed" - which for a post that WAS created means "the number has not caught up", not "free"
const isPlain = (x) => Math.abs(x - PLAIN) <= 0.0035;
const isLink = (x) => x >= 0.15 && x <= 0.25;

/**
 * What a step cost: the typed Usage-page number if there is one, else the credit balance moved. Returns { usd, from, typed } or null.
 * S-151 F4: a balance that did not move is NOT a measured $0: the credits endpoint may simply not have caught up with the bill. `moved` says whether the
 * number is at least the price of one plain post; a number below that is never turned into "refuted" or "confirmed" by the callers.
 */
function billed(o, step) {
  const typed = o.usage?.[step];
  if (typeof typed === "number") return { usd: typed, from: "the Usage page number you typed", typed: true, moved: typed >= MOVED };
  const b = o.balance?.[step];
  if (b && typeof b.before === "number" && typeof b.after === "number") {
    const cost = typeof o.credits_call_usd === "number" && o.credits_call_usd > 0 ? o.credits_call_usd : 0;
    const usd = Math.max(0, Math.round((b.before - b.after - cost) * 1e6) / 1e6);
    return { usd, from: "the credit balance before and after", typed: false, moved: usd >= MOVED };
  }
  return null;
}
const lag = (b) => (b.typed ? "the number you typed is below even the plain price of a post, so the Usage page may not have caught up either: read it again later" : "the balance did not move, so X's number may simply not have caught up: type the Usage page change when asked");
/** Which price a post's bill matches: "none" (below the plain price: lag, not free), "plain", "link", or "odd". */
const kind = (b) => (!b.moved ? "none" : isPlain(b.usd) ? "plain" : isLink(b.usd) ? "link" : "odd");

/** One function per check key of assumptions.json. */
export const VERDICTS = {
  bare_domain_billing(o) {
    if (o.posts?.X2?.outcome !== "created") return v(N, "X2 was not sent (or its answer was lost)");
    const b = billed(o, "X2");
    if (!b) return v(N, "no number for what X2 cost (type the Usage page change when asked)");
    const k = kind(b);
    if (k === "link") return v(C, `X2 (bare domain) cost ${money(b.usd)} from ${b.from}: counted as a link ($0.200)`);
    if (k === "plain") return v(R, `X2 (bare domain) cost ${money(b.usd)} from ${b.from}: NOT counted as a link, the plain price ($0.015) applies`);
    if (k === "none") return v(N, `X2 (bare domain): ${money(b.usd)} from ${b.from}. ${lag(b)}`);
    return b.typed ? v(R, `X2 cost ${money(b.usd)} from ${b.from}: neither $0.015 nor $0.200`) : v(N, `X2 moved the balance by ${money(b.usd)}: neither $0.015 nor $0.200, and a balance that lags can show a sum of several bills. Type the Usage page change to be sure`);
  },
  https_link_billing(o) {
    if (o.posts?.X3?.outcome !== "created") return v(N, "X3 was not sent (or its answer was lost)");
    const b = billed(o, "X3");
    if (!b) return v(N, "no number for what X3 cost (type the Usage page change when asked)");
    const k = kind(b);
    if (k === "link") return v(C, `X3 (https link) cost ${money(b.usd)} from ${b.from}`);
    if (k === "plain") return v(R, `X3 (https link) cost ${money(b.usd)} from ${b.from}: the plain price, not the $0.200 link price`);
    if (k === "none") return v(N, `X3 (https link): ${money(b.usd)} from ${b.from}. ${lag(b)}`);
    return b.typed ? v(R, `X3 (https link) cost ${money(b.usd)} from ${b.from}: not the $0.200 link price`) : v(N, `X3 moved the balance by ${money(b.usd)}: not $0.200 and not $0.015, and a balance that lags can show a sum of several bills. Type the Usage page change to be sure`);
  },
  refresh_single_use(o) {
    const s = o.old_refresh?.status;
    if (s === undefined || s === null) return v(N, o.old_refresh?.skipped ?? "the old refresh token was not tried");
    if (s === 400 || s === 401) return v(C, `the OLD refresh token was refused (HTTP ${s}${o.old_refresh.error ? `, ${o.old_refresh.error}` : ""})`);
    if (s === 200) return v(R, "the OLD refresh token WORKED a second time: it is not single-use");
    return v(N, `the old refresh token got HTTP ${s}: not a clear answer`);
  },
  refresh_shape(o) {
    const r = o.refresh;
    if (!r || r.status === undefined || r.status === null) return v(N, r?.skipped ?? "no refresh was done");
    if (r.status !== 200) {
      // S-151 F3: only a refusal of the request itself (400/401) says something about the refresh. 402/403/429 (credit, permission, rate limit) and 5xx say nothing about the answer's shape.
      if (r.status === 400 || r.status === 401) return v(R, `the refresh was refused with HTTP ${r.status}${r.error ? ` (${r.error})` : ""}`);
      return v(N, `the refresh answered HTTP ${r.status}${r.error ? ` (${r.error})` : ""}: that is not an answer about the shape of a refresh, so nothing is concluded`);
    }
    const bits = [`access_token ${r.hasAccess ? "yes" : "NO"}`, `new refresh_token ${r.hasNewRefresh && r.newRefreshDiffers ? "yes (different)" : r.hasNewRefresh ? "yes but the SAME" : "NO"}`, `expires_in ${r.expiresIn ?? "NO"}`];
    return r.hasAccess && r.hasNewRefresh && r.newRefreshDiffers && Number.isFinite(r.expiresIn) ? v(C, bits.join(", ")) : v(R, bits.join(", "));
  },
  token_scope_field(o) {
    const f = o.token_file;
    if (!f || typeof f.scope_field_present !== "boolean") return v(N, "the token file does not say (made by an older script)");
    if (!f.scope_field_present) return v(R, "the token answer had NO scope field: the write-permission line cannot rely on it");
    return /\btweet\.write\b/.test(f.scope ?? "") ? v(C, "scope field present and it lists tweet.write") : v(N, "scope field present but without tweet.write (the app may be read-only: fix the app, connect again)");
  },
  callback_host(o) {
    const h = o.token_file?.redirect_host;
    if (h === "127.0.0.1") return v(C, "the token was made through http://127.0.0.1:<port>/..., so X accepted that host");
    if (h === "localhost") return v(N, "this token came through localhost; 127.0.0.1 was not tried (a refusal leaves no token to look at: run the token script with --redirect-host 127.0.0.1)");
    return v(N, "the token file does not say which host was used");
  },
  post_shape(o) {
    const p = o.posts?.X1;
    if (!p || p.http_status === null || p.http_status === undefined) return v(N, "X1 was not sent or got no answer");
    return p.http_status === 201 && p.idOk && p.textOk ? v(C, "HTTP 201, data.id matches ^[0-9]{1,19}$, data.text is a string") : v(R, `HTTP ${p.http_status}, id ok: ${!!p.idOk}, text ok: ${!!p.textOk}`);
  },
  post_url_form(o) {
    if (o.link_opens === true) return v(C, "you said https://x.com/<handle>/status/<id> opens the post");
    if (o.link_opens === false) return v(R, "you said the link did NOT open the post");
    return v(N, "you were not asked (X1 was not created) or did not answer");
  },
  credits_shape(o) {
    const c = o.credits;
    if (!c || c.status === undefined || c.status === null) return v(N, "the credits call was not made or got no answer");
    if (c.status !== 200) return v(R, `GET /2/usage/credits answered HTTP ${c.status}`);
    return c.fieldsPresent ? v(C, `total_balance, prepaid_balance and free_balance are there, at ${c.where === "data" ? "data.<name>" : "the top level"}, as ${c.valueType}`) : v(R, "the three balance fields are not all there (where: " + (c.where ?? "nowhere") + ")");
  },
  credits_call_cost(o) {
    const a = o.credits_a, b = o.credits_b;
    if (typeof a !== "number" || typeof b !== "number") return v(N, "two readable balances are needed");
    const d = Math.round((a - b) * 1e6) / 1e6;
    if (d !== 0) return v(R, `the balance moved by ${money(d)} between two credits calls`);
    // S-151 F4: "did not move" proves "free" only if the balance is known to move at all in this run (a lagging balance looks exactly the same)
    const seen = Object.entries(o.balance ?? {}).filter(([, x]) => x && typeof x.before === "number" && typeof x.after === "number" && x.before - x.after >= MOVED);
    return seen.length
      ? v(C, `the balance did not move between two credits calls (${money(a)} both times), and it did move when a post was billed (${seen.map(([k, x]) => `${k} ${money(x.before - x.after)}`).join(", ")}), so it was not frozen`)
      : v(N, `the balance did not move between two credits calls (${money(a)} both times), but it never moved at all in this run (lag?), so "reading costs nothing" cannot be concluded`);
  },
  refused_bills(o) {
    const p = o.posts?.X4;
    if (!p || p.http_status !== 403) return v(N, p?.http_status === 201 ? "X4 was accepted, nothing was refused" : "X4 was not refused (or not sent)");
    const b = billed(o, "X4");
    if (!b) return v(N, "no number for what X4 cost");
    // S-151 F4: "not billed" is confirmed only by a number the person typed from the Usage page; a balance that did not move may just be late
    if (b.moved) return v(R, `the refused X4 cost ${money(b.usd)} from ${b.from}: refused posts ARE billed`);
    if (b.typed && b.usd <= 0.0005) return v(C, `the refused X4 cost ${money(b.usd)} from ${b.from}`);
    if (b.typed) return v(N, `you typed ${money(b.usd)} for the refused X4: between nothing and one plain post, so nothing is concluded`);
    return v(N, `the balance did not move across the refused X4 (${money(b.usd)}); that is what "not billed" looks like and also what a lagging balance looks like. Type the Usage page change to confirm`);
  },
  duplicate_403(o) {
    const p = o.posts?.X4;
    if (!p || p.http_status === null || p.http_status === undefined) return v(N, "X4 was not sent or got no answer");
    if (p.http_status === 403) {
      // S-151 F13: any 403 is not a duplicate answer (a limited account, a permission problem): confirmed only when the words name a duplicate
      return /duplicate/i.test(`${p.title ?? ""} ${p.detail ?? ""}`)
        ? v(C, "the same text again was refused with HTTP 403 and the words name a duplicate")
        : v(N, "the same text again was refused with HTTP 403, but the words do not say duplicate: it may be another refusal (a permission or an account limit), so this does not confirm a duplicate filter");
    }
    if (p.http_status === 201) return v(R, "the same text again was ACCEPTED (HTTP 201): a second post exists");
    return v(R, `the same text again got HTTP ${p.http_status}, not 403`);
  },
  duplicate_body(o) {
    const p = o.posts?.X4;
    if (!p || p.http_status !== 403) return v(N, "no 403 to read");
    return /duplicate/i.test(`${p.title ?? ""} ${p.detail ?? ""}`) ? v(C, `the 403 text names a duplicate (title: ${p.title ?? "-"}; detail: ${p.detail ?? "-"})`) : v(R, `the 403 text does not say duplicate (title: ${p.title ?? "-"}; detail: ${p.detail ?? "-"})`);
  },
  timeline_text_match(o) {
    const m = o.x3_read;
    if (!m || m.status === null || m.status === undefined) return v(N, "the X3 read was not made");
    if (m.status !== 200) return v(R, `the X3 timeline read answered HTTP ${m.status}`);
    if (!m.found) return v(N, "X3 was not in the timeline answer yet (lag?): nothing to compare");
    const how = `raw text had &amp; escapes: ${m.rawAmp ? "yes" : "no"}, t.co link: ${m.rawTco ? "yes" : "no"}, entities.urls: ${m.entityUrls}`;
    return m.equal ? v(C, `equal after unescape and link masking (${how})`) : v(R, `NOT equal after unescape and link masking (${how})`);
  },
  timeline_lookback(o) {
    const l = o.lookback;
    if (!l || l.status === null || l.status === undefined) return v(N, "the 24-hour read was not made");
    if (l.status !== 200) return v(R, `the 24-hour read answered HTTP ${l.status}${l.detail ? ` (${l.detail})` : ""}`);
    const ok = l.count <= 5 && l.newestFirst && l.allInWindow && l.hasAllOnline;
    const what = `${l.count} posts, newest first: ${l.newestFirst}, all inside the window: ${l.allInWindow}, all our online posts present: ${l.hasAllOnline}`;
    return ok ? v(C, what) : v(R, what);
  },
  end_time_accepted(o) {
    const e = o.end_time;
    if (!e || e.status === null || e.status === undefined) return v(N, "no timeline read with end_time was made");
    return e.status === 200 ? v(C, "a read with start_time, end_time and max_results=5 answered HTTP 200") : v(R, `a read with end_time answered HTTP ${e.status}${e.detail ? ` (${e.detail})` : ""}`);
  },
  timeline_lag(o) {
    const l = o.lag;
    if (!l) return v(N, "X1 was not created, so no lag was measured");
    if (l.firstSeenS === null) return v(R, `X1 was NOT in the timeline after ${l.lastPollS} s (${l.polls} reads)`);
    return l.firstSeenS <= 120 ? v(C, `X1 first showed in the timeline at the ${l.firstSeenS} s read (limit: 120 s)`) : v(R, `X1 first showed only at the ${l.firstSeenS} s read: the first appointment (2 min) is too early`);
  },
  delete_price(o) {
    const d = (o.deletes ?? []).filter((x) => x.ok && typeof x.usd === "number");
    if (!d.length) return v(N, "no delete cost was typed (or nothing was deleted from here)");
    const odd = d.filter((x) => !near(x.usd, 0.01, 0.0008));
    return odd.length ? v(R, `delete cost(s) ${d.map((x) => money(x.usd)).join(", ")}: not $0.010 (the runner's ceiling uses $0.010)`) : v(C, `delete cost ${d.map((x) => money(x.usd)).join(", ")}: $0.010 each`);
  },
  owned_read_price(o) {
    const u = o.usage?.X1, n = o.x1_returned;
    if (typeof u !== "number" || !(n > 0)) return v(N, typeof u !== "number" ? "the X1 row total was not typed" : "the X1 reads returned no posts, so no read price can show");
    const own = 0.015 + 0.001 * n, notOwn = 0.015 + 0.005 * n;
    const text = `X1 row (post + reads of ${n} returned posts) = ${money(u)}; $0.001 per post would be ${money(own)}, $0.005 per post ${money(notOwn)}`;
    return Math.abs(u - own) <= Math.abs(u - notOwn) ? v(C, text) : v(R, text);
  },
  revoke_works(o) {
    const r = o.revoke;
    if (!r?.ran) return v(N, "the revoke step was not run from here");
    return r.proven ? v(C, "POST /2/oauth2/revoke answered 2xx and X refused the token afterwards") : v(R, `the revoke was not proven (${r.line ?? "see the lines above"}): revoke by hand`);
  },
  users_me_shape(o) {
    const u = o.users_me;
    if (!u || u.status === null || u.status === undefined) return v(N, "GET /2/users/me was not made");
    if (u.status !== 200) return v(R, `GET /2/users/me answered HTTP ${u.status}`);
    return u.hasId && u.hasUsername ? v(C, "data.id (digits) and data.username are there") : v(R, `data.id: ${u.hasId ? "yes" : "NO"}, data.username: ${u.hasUsername ? "yes" : "NO"}`);
  },
};

export const CHECKS = Object.keys(VERDICTS);
