// Checks a static export (website/out) the way a visitor and a search engine meet it. Pure Node, no dependency.
//   - every internal link and asset in every page and CSS file exists (zero 404s), also under a sub-path like /spectravo (GitHub Pages)
//   - an in-page link to #something points at an id that exists on the target page
//   - the free tool pages (out/tools/<name>/index.html): one H1, a title, a description, the right canonical, a policy that forbids sending
//     data to any other site, no form, no iframe, no external script or stylesheet
//   - the JavaScript that holds the tool pages' own code makes no network call, sets no cookie and uses no storage with the user's text
// Used by `npm run check:export` (scripts/check-export.mjs) and by scripts/export-check.test.ts, which plants each fault to prove the check bites.
import fs from "node:fs";
import path from "node:path";

/** Words that only appear in the code of a tool page (its own components), used to find the chunks that hold that code. */
export const TOOL_CODE_MARKERS = ["Split at cursor", "How each platform counts"];
/** What the tool pages' own code must never use. (The framework's shared runtime is checked at run time instead: scripts/check-browser.mjs.) */
export const FORBIDDEN_IN_TOOL_CODE = [
  ["fetch(", /\bfetch\s*\(/],
  ["XMLHttpRequest", /XMLHttpRequest/],
  ["sendBeacon", /sendBeacon/],
  ["WebSocket", /WebSocket/],
  ["EventSource", /EventSource/],
  ["document.cookie", /document\.cookie/],
  ["sessionStorage", /sessionStorage/],
  ["indexedDB", /indexedDB/],
];

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}
const posix = (p) => p.split(path.sep).join("/");
const decodeEntities = (s) => s.replace(/&#x27;|&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** All attribute values that are URLs, with the tag they came from. */
function urlsIn(html) {
  const found = [];
  for (const m of html.matchAll(/<(a|link|script|img|source|video|audio|iframe|form|meta)\b([^>]*)>/gi)) {
    const tag = m[1].toLowerCase();
    const attrs = m[2];
    for (const a of attrs.matchAll(/\s(href|src|poster|action|srcset|content)\s*=\s*("([^"]*)"|'([^']*)')/gi)) {
      const name = a[1].toLowerCase();
      const value = (a[3] ?? a[4] ?? "").replace(/&amp;/g, "&");
      if (tag === "meta") {
        if (name !== "content" || !/\b(property|name)\s*=\s*["'](og:image|og:url|twitter:image)["']/i.test(attrs)) continue;
      } else if (name === "content") continue;
      if (name === "srcset") for (const part of value.split(",")) found.push({ tag, url: part.trim().split(/\s+/)[0] });
      else found.push({ tag, url: value });
    }
  }
  return found;
}

/**
 * @param {string} outDir  the export folder
 * @param {{ basePath?: string, origin?: string, allowedExternal: string[], forbiddenClaims: string[], avoidWords: string[], docs: { allowedExternal: string[], expectedPaths: string[], forbiddenClaims: string[], avoidWords: string[], repoBlobPrefix: string } }} opts  basePath "" or "/spectravo"; origin "https://host" (for absolute canonical / og URLs); docs: the docs pages' own lists (S-276, see below);
 *   allowedExternal: the outside addresses a tool page's own text may link to (src/lib/tools/verified-sources.json). Required: no list, no check.
 *   forbiddenClaims: phrases a tool page must not say yet (src/lib/tools/not-true-yet.json); also required.
 *   avoidWords: jargon a tool page must not show (src/lib/tools/plain-words.json); also required.
 * @returns {{ errors: string[], notes: string[], stats: { pages: number, internalLinks: number, assets: number, external: string[], toolChunks: string[] } }}
 */
export function checkExport(outDir, opts = {}) {
  if (!Array.isArray(opts.allowedExternal)) throw new Error("checkExport needs opts.allowedExternal (the verified source addresses)");
  const allowedExternal = new Set(opts.allowedExternal);
  if (!Array.isArray(opts.forbiddenClaims) || opts.forbiddenClaims.length === 0) throw new Error("checkExport needs opts.forbiddenClaims (the phrases a tool page must not say yet)");
  const forbiddenClaims = opts.forbiddenClaims.map((c) => c.toLowerCase());
  if (!Array.isArray(opts.avoidWords) || opts.avoidWords.length === 0) throw new Error("checkExport needs opts.avoidWords (the jargon a tool page must not show)");
  const avoidWords = opts.avoidWords;
  const basePath = opts.basePath ?? "";
  const origin = opts.origin ?? "https://dakshsawhneyy.github.io";
  const errors = [];
  const notes = [];
  const files = walk(outDir).map((f) => posix(path.relative(outDir, f)));
  const fileSet = new Set(files);
  const htmlFiles = files.filter((f) => f.endsWith(".html"));
  const ids = new Map(); // html file -> set of ids
  const htmlOf = new Map();
  for (const f of htmlFiles) {
    const html = fs.readFileSync(path.join(outDir, f), "utf8");
    htmlOf.set(f, html);
    ids.set(f, new Set([...html.matchAll(/\sid\s*=\s*["']([^"']+)["']/g)].map((m) => m[1])));
  }

  /** the file in the export that serves this site path, or null */
  const fileFor = (sitePath) => {
    let p = sitePath.replace(/^\/+/, "");
    if (p === "" || p.endsWith("/")) p += "index.html";
    if (fileSet.has(p)) return p;
    if (fileSet.has(`${p}/index.html`)) return `${p}/index.html`;
    return null;
  };

  /** Resolve `url` found in `fromFile` to {file} (internal), {external} or {error}. */
  const resolve = (url, fromFile) => {
    if (!url || /^(mailto:|tel:|javascript:|data:|blob:)/i.test(url)) return { skip: true };
    let u = url;
    let hash = "";
    const h = u.indexOf("#");
    if (h >= 0) { hash = u.slice(h + 1); u = u.slice(0, h); }
    u = u.replace(/\?.*$/, "");
    if (/^https?:\/\//i.test(u) || u.startsWith("//")) {
      const abs = u.startsWith("//") ? `https:${u}` : u;
      if (abs.startsWith(origin + "/") || abs === origin) u = abs.slice(origin.length) || "/";
      else return { external: abs };
    } else if (u === "") {
      return { file: fromFile, hash };
    } else if (!u.startsWith("/")) {
      // relative to the page's own URL
      const fromUrl = "/" + (fromFile.endsWith("index.html") ? fromFile.slice(0, -"index.html".length) : fromFile);
      u = path.posix.normalize(path.posix.join(fromUrl.endsWith("/") ? fromUrl : path.posix.dirname(fromUrl) + "/", u));
      if (basePath) u = basePath + u;
    }
    if (basePath) {
      if (u !== basePath && !u.startsWith(basePath + "/")) return { error: `"${url}" is not under the base path ${basePath} (it would 404 on the sub-path host)` };
      u = u.slice(basePath.length) || "/";
    }
    const file = fileFor(u);
    return file ? { file, hash } : { error: `"${url}" does not exist in the export` };
  };

  const external = new Set();
  let internalLinks = 0;
  let assets = 0;
  for (const f of htmlFiles) {
    for (const { tag, url } of urlsIn(htmlOf.get(f))) {
      const r = resolve(url, f);
      if (r.skip) continue;
      if (r.external) { external.add(r.external); continue; }
      if (r.error) { errors.push(`${f}: ${r.error}`); continue; }
      if (tag === "a") internalLinks++;
      else assets++;
      if (r.hash && tag === "a" && r.file.endsWith(".html") && !ids.get(r.file)?.has(r.hash) && !/^top$/i.test(r.hash)) errors.push(`${f}: link to "${url}": no element with id "${r.hash}" on that page`);
    }
  }
  // CSS: url(...) is relative to the CSS file
  for (const f of files.filter((x) => x.endsWith(".css"))) {
    const css = fs.readFileSync(path.join(outDir, f), "utf8");
    for (const m of css.matchAll(/url\(\s*(["']?)([^)"']+)\1\s*\)/g)) {
      const raw = m[2];
      if (/^(data:|#)/.test(raw)) continue;
      if (/^https?:/.test(raw) || raw.startsWith("//") || raw.startsWith("/")) {
        const r = resolve(raw, "x.html");
        if (r.error) errors.push(`${f}: css url(${raw}): ${r.error}`);
        else if (r.external) external.add(r.external);
        else assets++;
      } else {
        // relative to the CSS file itself, wherever the site is served from
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(f), raw.replace(/[?#].*$/, "")));
        if (fileSet.has(target)) assets++;
        else errors.push(`${f}: css url(${raw}) does not exist in the export (${target})`);
      }
    }
  }
  // JS chunks that load other files by relative name are the framework's: checked at run time by scripts/check-browser.mjs (every response must be 2xx/3xx).

  // ---- the free tool pages ----
  const toolPages = htmlFiles.filter((f) => /^tools\/[^/]+\/index\.html$/.test(f));
  if (toolPages.length === 0) errors.push("no tool pages found under tools/ (is this the right folder, and was the site built?)");
  for (const f of toolPages) {
    const html = htmlOf.get(f);
    const slug = f.split("/")[1];
    const h1s = (html.match(/<h1[\s>]/g) ?? []).length;
    if (h1s !== 1) errors.push(`${f}: ${h1s} <h1> elements (needs exactly 1)`);
    const title = /<title>([^<]*)<\/title>/.exec(html)?.[1]?.trim() ?? "";
    if (!title) errors.push(`${f}: no <title>`);
    else if (title.length > 70) errors.push(`${f}: <title> is ${title.length} characters (over 70)`);
    const desc = /<meta\s+name="description"\s+content="([^"]*)"/.exec(html)?.[1] ?? /<meta\s+content="([^"]*)"\s+name="description"/.exec(html)?.[1] ?? "";
    if (!desc) errors.push(`${f}: no meta description`);
    else if (desc.length < 50 || desc.length > 170) errors.push(`${f}: meta description is ${desc.length} characters (wanted 50 to 170)`);
    const canon = /<link\s+rel="canonical"\s+href="([^"]*)"/.exec(html)?.[1] ?? /<link\s+href="([^"]*)"\s+rel="canonical"/.exec(html)?.[1];
    const wantCanon = `${origin}${basePath}/tools/${slug}/`;
    if (canon !== wantCanon) errors.push(`${f}: canonical is ${canon ?? "missing"}, wanted ${wantCanon}`);
    if (!/<html[^>]*\slang="en"/.test(html)) errors.push(`${f}: <html> has no lang="en"`);
    if (!/<meta\s+name="viewport"/.test(html)) errors.push(`${f}: no viewport meta`);
    if (!/<main[\s>]/.test(html)) errors.push(`${f}: no <main>`);
    if (/<form[\s>]/i.test(html)) errors.push(`${f}: has a <form> (a tool page has nothing to submit)`);
    if (/<iframe[\s>]/i.test(html)) errors.push(`${f}: has an <iframe>`);
    for (const m of html.matchAll(/<script\b[^>]*\ssrc="(https?:\/\/[^"]+)"/gi)) errors.push(`${f}: loads an external script ${m[1]}`);
    for (const m of html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*href="(https?:\/\/[^"]+)"/gi)) errors.push(`${f}: loads an external stylesheet ${m[1]}`);
    const csp = decodeEntities(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"/i.exec(html)?.[1] ?? "");
    if (!/connect-src 'self'/.test(csp)) errors.push(`${f}: no content-security-policy meta with connect-src 'self' (the page must forbid sending data to other sites)`);
    if (!/form-action 'none'/.test(csp)) errors.push(`${f}: content-security-policy has no form-action 'none'`);
    if (/<img\b[^>]*\ssrc="https?:\/\//i.test(html)) errors.push(`${f}: loads an image from another site (a visit could be seen there)`);
    // S-193 F3: the words a visitor reads (no scripts, styles or tags) must not promise what the app cannot do today.
    const visible = decodeEntities(html.replace(/&nbsp;|&#160;/g, " ").replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " ")).toLowerCase().replace(/\s+/g, " ");
    for (const phrase of forbiddenClaims) if (visible.includes(phrase)) errors.push(`${f}: says "${phrase}", which the app cannot do yet (src/lib/tools/not-true-yet.json)`);
    // S-193 L7: jargon a visitor should not meet unexplained (whole words, any case; the words in the page's code and data are not words a visitor reads).
    for (const w of avoidWords) {
      const re = new RegExp(String.raw`(^|[^\p{L}\p{N}])` + w.replace(/\s+/g, String.raw`\s+`), "iu");
      if (re.test(visible)) errors.push(`${f}: shows the jargon "${w}" (src/lib/tools/plain-words.json)`);
    }
    // S-193 F2: a source link inside the tool's own text must be one a person opened (verified-sources.json). The site-wide header and footer are not the tools' copy.
    const mainHtml = /<main[\s>][\s\S]*<\/main>/i.exec(html)?.[0] ?? "";
    for (const { tag, url } of urlsIn(mainHtml)) {
      const r = resolve(url, f);
      if (tag === "a" && r.external && !allowedExternal.has(url.replace(/#.*$/, ""))) errors.push(`${f}: links to ${url}, which is not on the verified list (src/lib/tools/verified-sources.json)`);
    }
  }

  // ---- the docs pages (S-276): out/docs/index.html and out/docs/<page>/index.html ----
  // What a reader of the docs must be able to trust: the same page basics as a tool page, no form or request to another site, the words say nothing
  // that is not true today (the tool pages' list plus the docs' own), no jargon, and every outside link is on the docs' verified list or is a file
  // of Spectravo's own repository (main branch). Each expected page must exist. opts.docs is required: no list, no check.
  const docs = opts.docs;
  if (!docs || !Array.isArray(docs.allowedExternal) || !Array.isArray(docs.expectedPaths) || docs.expectedPaths.length === 0 || !Array.isArray(docs.forbiddenClaims) || docs.forbiddenClaims.length === 0 || !Array.isArray(docs.avoidWords) || docs.avoidWords.length === 0 || typeof docs.repoBlobPrefix !== "string") {
    throw new Error("checkExport needs opts.docs: { allowedExternal, expectedPaths, forbiddenClaims, avoidWords, repoBlobPrefix }");
  }
  const docsAllowed = new Set(docs.allowedExternal);
  const docsClaims = docs.forbiddenClaims.map((c) => c.toLowerCase());
  const docsPages = htmlFiles.filter((f) => /^docs\/(?:[^/]+\/)?index\.html$/.test(f));
  for (const want of docs.expectedPaths) {
    const file = fileFor(want);
    if (!file || !docsPages.includes(file)) errors.push(`docs page ${want} is missing from the export`);
  }
  for (const f of docsPages) {
    const html = htmlOf.get(f);
    const dir = f.slice(0, -"index.html".length);
    const h1s = (html.match(/<h1[\s>]/g) ?? []).length;
    if (h1s !== 1) errors.push(`${f}: ${h1s} <h1> elements (needs exactly 1)`);
    const title = /<title>([^<]*)<\/title>/.exec(html)?.[1]?.trim() ?? "";
    if (!title) errors.push(`${f}: no <title>`);
    else if (title.length > 70) errors.push(`${f}: <title> is ${title.length} characters (over 70)`);
    const desc = /<meta\s+name="description"\s+content="([^"]*)"/.exec(html)?.[1] ?? /<meta\s+content="([^"]*)"\s+name="description"/.exec(html)?.[1] ?? "";
    if (!desc) errors.push(`${f}: no meta description`);
    else if (desc.length < 50 || desc.length > 170) errors.push(`${f}: meta description is ${desc.length} characters (wanted 50 to 170)`);
    const canon = /<link\s+rel="canonical"\s+href="([^"]*)"/.exec(html)?.[1] ?? /<link\s+href="([^"]*)"\s+rel="canonical"/.exec(html)?.[1];
    const wantCanon = `${origin}${basePath}/${dir}`;
    if (canon !== wantCanon) errors.push(`${f}: canonical is ${canon ?? "missing"}, wanted ${wantCanon}`);
    if (!/<html[^>]*\slang="en"/.test(html)) errors.push(`${f}: <html> has no lang="en"`);
    if (!/<meta\s+name="viewport"/.test(html)) errors.push(`${f}: no viewport meta`);
    if (!/<main[\s>]/.test(html)) errors.push(`${f}: no <main>`);
    if (/<form[\s>]/i.test(html)) errors.push(`${f}: has a <form> (a docs page has nothing to submit)`);
    if (/<iframe[\s>]/i.test(html)) errors.push(`${f}: has an <iframe>`);
    for (const m of html.matchAll(/<script\b[^>]*\ssrc="(https?:\/\/[^"]+)"/gi)) errors.push(`${f}: loads an external script ${m[1]}`);
    for (const m of html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*href="(https?:\/\/[^"]+)"/gi)) errors.push(`${f}: loads an external stylesheet ${m[1]}`);
    const csp = decodeEntities(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"/i.exec(html)?.[1] ?? "");
    if (!/connect-src 'self'/.test(csp)) errors.push(`${f}: no content-security-policy meta with connect-src 'self'`);
    if (!/form-action 'none'/.test(csp)) errors.push(`${f}: content-security-policy has no form-action 'none'`);
    if (/<img\b[^>]*\ssrc="https?:\/\//i.test(html)) errors.push(`${f}: loads an image from another site (a visit could be seen there)`);
    const mainHtml = /<main[\s>][\s\S]*<\/main>/i.exec(html)?.[0] ?? "";
    const visible = decodeEntities(mainHtml.replace(/&nbsp;|&#160;/g, " ").replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " ")).toLowerCase().replace(/\s+/g, " ");
    for (const phrase of docsClaims) if (visible.includes(phrase)) errors.push(`${f}: says "${phrase}", which is not true today or is a promise (src/lib/docs/not-true-yet.json)`);
    for (const phrase of forbiddenClaims) if (visible.includes(phrase)) errors.push(`${f}: says "${phrase}", which the app cannot do yet (src/lib/tools/not-true-yet.json)`);
    // jargon in the words a reader reads; a web address is something to copy, not a word (its path may hold "oauth")
    const readable = visible.replace(/https?:\/\/\S+/g, " ");
    for (const w of docs.avoidWords) {
      const re = new RegExp(String.raw`(^|[^\p{L}\p{N}])` + w.replace(/\s+/g, String.raw`\s+`), "iu");
      if (re.test(readable)) errors.push(`${f}: shows the jargon "${w}" (src/lib/docs/plain-words.json)`);
    }
    for (const { tag, url } of urlsIn(mainHtml)) {
      if (tag !== "a") continue;
      const r = resolve(url, f);
      if (!r.external) continue;
      const bare = url.replace(/#.*$/, "");
      if (!docsAllowed.has(bare) && !bare.startsWith(docs.repoBlobPrefix)) errors.push(`${f}: links to ${url}, which is not on the docs' verified list (src/lib/docs/verified-links.json) and is not a file of Spectravo's repository`);
    }
    // an outside link opens in a new tab and says why (noopener): the reader keeps the docs page
    for (const m of mainHtml.matchAll(/<a\b([^>]*)>/gi)) {
      const href = /\shref="(https?:\/\/[^"]+)"/i.exec(m[1])?.[1];
      if (href && !href.startsWith(origin) && !/rel="[^"]*noopener/.test(m[1])) errors.push(`${f}: the link to ${href} has no rel="noopener"`);
    }
  }

  // ---- the code of the tool pages ----
  const jsFiles = files.filter((f) => f.endsWith(".js"));
  const chunkRefs = (html) => new Set([...html.matchAll(/_next\/static\/chunks\/[\w.-]+\.js/g)].map((m) => m[0]));
  const shared = new Set([...chunkRefs(htmlOf.get("index.html") ?? ""), ...chunkRefs(htmlOf.get("404.html") ?? "")]);
  const toolOnly = new Set();
  for (const f of toolPages) for (const c of chunkRefs(htmlOf.get(f))) if (!shared.has(c) && fileSet.has(c)) toolOnly.add(c);
  const toolChunks = jsFiles.filter((f) => {
    if (toolOnly.has(f)) return true;
    const src = fs.readFileSync(path.join(outDir, f), "utf8");
    return TOOL_CODE_MARKERS.some((m) => src.includes(m));
  });
  if (toolPages.length > 0 && toolChunks.length === 0) errors.push("could not find the JavaScript of the tool pages (marker texts missing): the network check would be vacuous");
  for (const f of toolChunks) {
    const src = fs.readFileSync(path.join(outDir, f), "utf8");
    for (const [name, re] of FORBIDDEN_IN_TOOL_CODE) if (re.test(src)) errors.push(`${f}: the tool pages' code uses ${name}`);
    // The one allowed use of storage: the site's dark-mode button remembers the key "theme" (a colour name, never text the visitor typed).
    for (const m of src.matchAll(/localStorage(?:\.(\w+)\(\s*("[^"]*"|'[^']*'|`[^`]*`|[^,)]*))?/g)) {
      const ok = (m[1] === "setItem" || m[1] === "getItem") && /^["'`]theme["'`]$/.test(m[2] ?? "");
      if (!ok) errors.push(`${f}: the tool pages' code uses localStorage other than the "theme" key (${m[0].slice(0, 60)})`);
    }
  }

  if (!fileSet.has("404.html")) errors.push("no 404.html (GitHub Pages shows it for unknown addresses)");
  notes.push(`${htmlFiles.length} html pages, ${internalLinks} internal links, ${assets} assets checked, ${external.size} external addresses (not fetched)`);
  return { errors, notes, stats: { pages: htmlFiles.length, internalLinks, assets, external: [...external].sort(), toolChunks, docsPages: docsPages.length } };
}
