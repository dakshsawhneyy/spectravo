// check:export for the report card page (out/report-card/index.html). Pure Node. It looks at the BUILT page the way a visitor meets it, and cross-checks it with
// the ledger file, so a number that was typed into a component, or a page built from an older ledger, cannot pass:
//   - the page basics (one H1, title, description, canonical, language, viewport, main, no form, no frame, no outside script, style or image, a policy that
//     forbids requests and forms to other sites);
//   - the numbers: the total, the six boxes and every platform row in the HTML are exactly what summarize(ledger) says (R1, R6);
//   - the words: no banned claim (R8), nothing the docs or tool lists say is not true today, no jargon;
//   - the links: every outside link is a file or commit of Spectravo's own repository, or the exact link of a sent post in the ledger, with rel=noopener (R15);
//   - R11: no other page links to it while the ledger is below the floor.
import fs from "node:fs";
import path from "node:path";
import { isRepoHref, latestChecks } from "../../src/lib/record/incidents.mjs";
import { dayText } from "../../src/lib/record/format.mjs";

const decode = (s) => s.replace(/&#x27;|&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const walk = (dir, out = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
};
const posix = (p) => p.split(path.sep).join("/");

/**
 * @param {string} outDir
 * @param {{ path: string, basePath?: string, origin: string, checks?: { checks: any[] }, bannedPatterns: { id: string, pattern: string, why: string }[], forbiddenClaims: string[], avoidWords: string[], expected: any, floorMet: boolean, sentLinks: string[], repoPrefix: string, boxIds: string[], platformIds: string[] }} opts
 * @returns {{ errors: string[], notes: string[] }}
 */
export function checkRecordPage(outDir, opts) {
  const errors = [];
  const basePath = opts.basePath ?? "";
  const rel = `${opts.path.replace(/^\/+/, "")}index.html`;
  const file = path.join(outDir, rel);
  if (!fs.existsSync(file)) return { errors: [`the report card page is missing from the export (${rel})`], notes: [] };
  const html = fs.readFileSync(file, "utf8");
  const f = rel;

  // ---- page basics
  const h1s = (html.match(/<h1[\s>]/g) ?? []).length;
  if (h1s !== 1) errors.push(`${f}: ${h1s} <h1> elements (needs exactly 1)`);
  const title = /<title>([^<]*)<\/title>/.exec(html)?.[1]?.trim() ?? "";
  if (!title) errors.push(`${f}: no <title>`);
  else if (title.length > 70) errors.push(`${f}: <title> is ${title.length} characters (over 70)`);
  const desc = /<meta\s+name="description"\s+content="([^"]*)"/.exec(html)?.[1] ?? /<meta\s+content="([^"]*)"\s+name="description"/.exec(html)?.[1] ?? "";
  if (!desc) errors.push(`${f}: no meta description`);
  else if (desc.length < 50 || desc.length > 170) errors.push(`${f}: meta description is ${desc.length} characters (wanted 50 to 170)`);
  const canon = /<link\s+rel="canonical"\s+href="([^"]*)"/.exec(html)?.[1] ?? /<link\s+href="([^"]*)"\s+rel="canonical"/.exec(html)?.[1];
  const wantCanon = `${opts.origin}${basePath}${opts.path}`;
  if (canon !== wantCanon) errors.push(`${f}: canonical is ${canon ?? "missing"}, wanted ${wantCanon}`);
  if (!/<html[^>]*\slang="en"/.test(html)) errors.push(`${f}: <html> has no lang="en"`);
  if (!/<meta\s+name="viewport"/.test(html)) errors.push(`${f}: no viewport meta`);
  if (!/<main[\s>]/.test(html)) errors.push(`${f}: no <main>`);
  if (/<form[\s>]/i.test(html)) errors.push(`${f}: has a <form> (the report card has nothing to submit)`);
  if (/<iframe[\s>]/i.test(html)) errors.push(`${f}: has an <iframe>`);
  for (const m of html.matchAll(/<script\b[^>]*\ssrc="(https?:\/\/[^"]+)"/gi)) errors.push(`${f}: loads an external script ${m[1]}`);
  for (const m of html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*href="(https?:\/\/[^"]+)"/gi)) errors.push(`${f}: loads an external stylesheet ${m[1]}`);
  const csp = decode(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"/i.exec(html)?.[1] ?? "");
  if (!/connect-src 'self'/.test(csp)) errors.push(`${f}: no content-security-policy meta with connect-src 'self'`);
  if (!/form-action 'none'/.test(csp)) errors.push(`${f}: content-security-policy has no form-action 'none'`);
  if (/<img\b[^>]*\ssrc="https?:\/\//i.test(html)) errors.push(`${f}: loads an image from another site (a visit could be seen there)`);

  // ---- the numbers in the HTML are the ledger's numbers (R1, R6)
  const e = opts.expected;
  const totalAttr = /data-record-total="(\d+)"/.exec(html)?.[1];
  if (totalAttr === undefined) errors.push(`${f}: the page has no data-record-total (the numbers cannot be cross-checked)`);
  else if (Number(totalAttr) !== e.n) errors.push(`${f}: the page says ${totalAttr} platform posts, the ledger has ${e.n}`);
  const boxesBlock = /<ul[^>]*data-record-boxes[^>]*>([\s\S]*?)<\/ul>/.exec(html)?.[1] ?? "";
  const shown = Object.fromEntries([...boxesBlock.matchAll(/<li data-record-box="([a-z_]+)" data-n="(\d+)"/g)].map((m) => [m[1], Number(m[2])]));
  for (const id of opts.boxIds) {
    if (shown[id] === undefined) errors.push(`${f}: the box "${id}" is not on the page`);
    else if (shown[id] !== e.boxes[id]) errors.push(`${f}: the box "${id}" shows ${shown[id]}, the ledger says ${e.boxes[id]}`);
  }
  if (Object.keys(shown).length !== opts.boxIds.length) errors.push(`${f}: the page has ${Object.keys(shown).length} boxes, wanted ${opts.boxIds.length}`);
  const sumText = opts.boxIds.map((id) => e.boxes[id]).join(" + ") + ` = ${e.n}`;
  const flat = decode(html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ");
  if (!flat.includes(sumText)) errors.push(`${f}: the sum line "${sumText}" is not on the page`);
  for (const p of opts.platformIds) {
    const row = new RegExp(`<tr data-record-platform="${p}" data-n="(\\d+)"([\\s\\S]*?)</tr>`).exec(html);
    if (!row) {
      errors.push(`${f}: no table row for ${p}`);
      continue;
    }
    if (Number(row[1]) !== e.platforms[p].n) errors.push(`${f}: ${p} shows ${row[1]} platform posts, the ledger says ${e.platforms[p].n}`);
    if (e.platforms[p].n > 0) {
      const cells = Object.fromEntries([...row[2].matchAll(/data-record-box="([a-z_]+)" data-n="(\d+)"/g)].map((m) => [m[1], Number(m[2])]));
      for (const id of opts.boxIds) if (cells[id] !== e.platforms[p].boxes[id]) errors.push(`${f}: ${p} box "${id}" shows ${cells[id]}, the ledger says ${e.platforms[p].boxes[id]}`);
    }
  }
  if (e.n === 0 && !/No posts recorded yet\./.test(flat)) errors.push(`${f}: the ledger is empty and the page does not say "No posts recorded yet."`);
  if (e.n > 0 && /No posts recorded yet\./.test(flat)) errors.push(`${f}: the page says "No posts recorded yet." but the ledger has ${e.n} posts`);

  // ---- S-307 (S-302 F5): the numbers around the boxes, the notes under them and the double-post lines are the data's too
  const textOf = (inner) => decode(inner.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
  const numbersIn = (s) => (s.match(/\d+/g) ?? []).map(Number);
  // the notes under the boxes
  const wantNotes = {
    sent: [e.confirmedByMe, e.removedByMe].filter((x) => x > 0),
    did_not_go_out: e.boxes.did_not_go_out > 0 ? [e.refused, e.missedNoLook] : [],
    not_seen_may_be_live: e.boxes.not_seen_may_be_live > 0 ? [e.notSeenLooked, e.missedLook] : [],
    cancelled: e.cancelledWithLook > 0 ? [e.cancelledWithLook] : [],
  };
  for (const m of boxesBlock.matchAll(/<li data-record-box="([a-z_]+)" data-n="\d+"[^>]*>([\s\S]*?)<\/li>/g)) {
    const ps = [...m[2].matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/g)].map((p) => textOf(p[1]));
    const got = numbersIn(ps[2] ?? "");
    const want = wantNotes[m[1]] ?? [];
    if (JSON.stringify(got) !== JSON.stringify(want)) errors.push(`${f}: the note under the box "${m[1]}" shows ${got.join(", ") || "nothing"}, the ledger says ${want.join(", ") || "nothing"}`);
  }
  // "along the way"
  const alongWant = {
    had_failed_try: e.along.hadFailedTry,
    resent_by_me: e.along.resentByMe,
    automatic_or_me: e.along.automaticOrMe,
    missed: e.along.missed,
    not_sure: e.along.notSure,
    held: e.along.held,
    double_possible: e.along.doubleCandidates,
  };
  for (const [key, want] of Object.entries(alongWant)) {
    const li = new RegExp(`<li data-along="${key}">([\\s\\S]*?)</li>`).exec(html);
    if (!li) {
      errors.push(`${f}: no "along the way" line for "${key}"`);
      continue;
    }
    const text = textOf(li[1]);
    const shown = numbersIn(text.slice(text.indexOf(":") + 1))[0];
    if (shown !== want) errors.push(`${f}: along the way "${key}" shows ${shown ?? "nothing"}, the ledger says ${want}`);
    if (key === "not_sure") {
      const endings = [["found_live", "found live"], ["proven_absent", "not found by Spectravo's lookup"], ["settled_by_me", "settled by me"], ["still_unsure", "still not sure"], ["ended_not_recorded", "with no recorded ending"]];
      for (const [id, phrase] of endings) {
        const n = e.along.notSureEndings[id];
        const hit = new RegExp(`(\\d+) ${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).exec(text);
        const shownN = hit ? Number(hit[1]) : 0;
        if (e.along.notSure > 0 && shownN !== n) errors.push(`${f}: the not-sure endings show "${phrase}" ${shownN}, the ledger says ${n}`);
      }
    }
  }
  // the double-post lines: the look's own number of posts, its date and its window
  const looks = opts.checks && Array.isArray(opts.checks.checks) ? latestChecks(opts.checks) : null;
  for (const p of opts.platformIds) {
    const li = new RegExp(`<li data-double="${p}">([\\s\\S]*?)</li>`).exec(html);
    if (!li) {
      errors.push(`${f}: no double-post line for ${p}`);
      continue;
    }
    if (!looks) continue;
    const text = textOf(li[1]);
    const c = looks[p];
    if (!c) {
      if (!/not checked yet/.test(text)) errors.push(`${f}: double-post line for ${p} does not say "not checked yet", and the data has no look`);
      if (/none found|double post was found/.test(text)) errors.push(`${f}: double-post line for ${p} says a look was made, the data has none`);
    } else if (c.result === "none_found") {
      const n = /none found in (\d+)/.exec(text)?.[1];
      if (n === undefined || Number(n) !== c.n) errors.push(`${f}: double-post line for ${p} says none found in ${n ?? "nothing"}, the look says ${c.n}`);
      if (!text.includes(`looked at by me on ${dayText(c.date)}`)) errors.push(`${f}: double-post line for ${p} does not say the look was on ${dayText(c.date)}`);
      if (!text.includes(`posts from ${dayText(c.windowFrom)} to ${dayText(c.windowTo)}`)) errors.push(`${f}: double-post line for ${p} does not say the window ${dayText(c.windowFrom)} to ${dayText(c.windowTo)}`);
    } else if (!text.includes(String(c.incident))) errors.push(`${f}: double-post line for ${p} does not name the incident ${c.incident}`);
  }

  // ---- the words
  const mainHtml = /<main[\s>][\s\S]*<\/main>/i.exec(html)?.[0] ?? "";
  const visible = decode(mainHtml.replace(/&nbsp;|&#160;/g, " ").replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ");
  for (const b of opts.bannedPatterns) {
    const m = new RegExp(b.pattern, "iu").exec(visible);
    if (m) errors.push(`${f}: says "${m[0]}" (${b.id}): ${b.why}`);
  }
  const lower = visible.toLowerCase();
  for (const phrase of opts.forbiddenClaims) if (lower.includes(phrase.toLowerCase())) errors.push(`${f}: says "${phrase}", which is not true today (the docs and tool lists)`);
  const readable = visible.replace(/https?:\/\/\S+/g, " ");
  for (const w of opts.avoidWords) if (new RegExp(String.raw`(^|[^\p{L}\p{N}])` + w.replace(/\s+/g, String.raw`\s+`), "iu").test(readable)) errors.push(`${f}: shows the jargon "${w}"`);

  // ---- the links
  const sent = new Set(opts.sentLinks);
  for (const m of mainHtml.matchAll(/<a\b([^>]*)>/gi)) {
    const href = decode(/\shref="([^"]*)"/i.exec(m[1])?.[1] ?? "");
    if (!/^https?:\/\//i.test(href)) continue;
    if (href.startsWith(opts.origin)) continue;
    const bare = href.replace(/#.*$/, "");
    if (!isRepoHref(bare, opts.repoPrefix) && !sent.has(bare)) errors.push(`${f}: links to ${href}, which is neither a file of Spectravo's repository nor a sent post in the ledger`);
    if (!/rel="[^"]*noopener/.test(m[1])) errors.push(`${f}: the link to ${href} has no rel="noopener"`);
  }
  // every sent link in the ledger is on the page
  for (const l of sent) if (!html.includes(`href="${l.replace(/&/g, "&amp;")}"`)) errors.push(`${f}: the ledger's link to a sent post is not on the page`);

  // ---- R11: the floor
  // S-309 N3: an address can be written many ways (`report-card/`, `./report-card/`, `http://` or `//host/...`, a doubled slash, dot segments, a file name).
  // So each href is resolved the way a browser does, against the address of the page it sits on, and only then host and path are compared.
  if (!opts.floorMet) {
    const site = new URL(`${opts.origin}${basePath}/`);
    const norm = (p) => {
      let d = p;
      try { d = decodeURIComponent(p); } catch { /* an address that does not decode is compared as written */ }
      return d.replace(/\/{2,}/g, "/").replace(/\/index\.html$/, "/").replace(/([^/])$/, "$1/");
    };
    const want = norm(`${basePath}${opts.path}`);
    for (const other of walk(outDir).map((p) => posix(path.relative(outDir, p))).filter((p) => p.endsWith(".html") && p !== rel)) {
      const body = fs.readFileSync(path.join(outDir, other), "utf8");
      const pageUrl = new URL(other.replace(/(^|\/)index\.html$/, "$1"), site);
      for (const m of body.matchAll(/\shref="([^"]*)"/gi)) {
        let url;
        try { url = new URL(decode(m[1]).trim(), pageUrl); } catch { continue; } // not an address a browser could follow
        if (url.host === site.host && norm(url.pathname) === want) errors.push(`${other}: links to the report card while the ledger is below the floor (R11: ${e.boxes.sent} sent posts so far; the floor is set in src/lib/record/gate.mjs)`);
      }
    }
  }
  return { errors, notes: [`report card page checked: ${e.n} platform posts, floor ${opts.floorMet ? "met" : "not met"}`] };
}
