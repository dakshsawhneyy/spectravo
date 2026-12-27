// Proves the export check bites: a small good site passes, and each planted fault is reported.
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
// @ts-expect-error plain .mjs without types
import { checkExport } from "./lib/export-check.mjs";
// @ts-expect-error plain .mjs without types
import { docsExpectedPaths } from "./lib/docs-paths.mjs";
import { DOCS_HOME, DOC_PAGES } from "../src/lib/docs/pages";
import { recordPageHtml } from "./record-page-fixture";

const ORIGIN = "https://example.github.io";
const GOOD_SOURCE = "https://docs.example.org/limits";
const ALLOWED = [GOOD_SOURCE];
const CLAIMS = ["does this for you", "one calendar"];
const JARGON = ["CJK", "escaping", "grapheme"];
const DOCS_PATHS: string[] = docsExpectedPaths();
const DOCS_GOOD_LINK = "https://docs.example.org/install";
const REPO_BLOB = "https://github.com/example/spectravo/blob/main/";
const DOCS_OPTS = { allowedExternal: [DOCS_GOOD_LINK], expectedPaths: DOCS_PATHS, forbiddenClaims: ["10 minutes", "X works"], avoidWords: ["OAuth", "daemon"], repoBlobPrefix: REPO_BLOB };
const CSP = "connect-src &#x27;self&#x27;; img-src &#x27;self&#x27; data:; form-action &#x27;none&#x27;; base-uri &#x27;self&#x27;; object-src &#x27;none&#x27;";
const docPage = (p: string, over: Record<string, string> = {}) => `<!DOCTYPE html><html lang="en"><head>
<meta name="viewport" content="width=device-width"/>
<title>${over.title ?? "A docs page | Spectravo"}</title>
<meta name="description" content="${over.description ?? "A docs page written for this test: it says only what is true today."}"/>
<link rel="canonical" href="${over.canonical ?? `${ORIGIN}/spectravo${p}`}"/>
${over.csp === "none" ? "" : `<meta http-equiv="Content-Security-Policy" content="${over.csp ?? CSP}"/>`}
</head><body><a href="#main">skip</a><main id="main">${over.h1 ?? "<h1>The docs page</h1>"}
<a href="/spectravo/">home</a> ${over.extra ?? ""}</main></body></html>`;
const toolPage = (slug: string, over: Record<string, string> = {}) => `<!DOCTYPE html><html lang="en"><head>
<meta name="viewport" content="width=device-width"/>
<title>${over.title ?? "A free tool | Spectravo"}</title>
<meta name="description" content="${over.description ?? "A free tool that runs in your browser and sends nothing anywhere, written for this test page."}"/>
<link rel="canonical" href="${over.canonical ?? `${ORIGIN}/spectravo/tools/${slug}/`}"/>
${over.csp === "none" ? "" : `<meta http-equiv="Content-Security-Policy" content="${over.csp ?? CSP}"/>`}
<link rel="stylesheet" href="/spectravo/_next/static/chunks/a.css"/>
<script src="/spectravo/_next/static/chunks/tool.js" async=""></script>
</head><body><a href="#main">skip</a><main id="main">${over.h1 ?? "<h1>The tool</h1>"}
<a href="/spectravo/">home</a> ${over.extra ?? ""}</main></body></html>`;

function site(over: { tool?: Record<string, string>; toolJs?: string; extraFiles?: Record<string, string>; skip404?: boolean; docs?: Record<string, string>; skipDocs?: string } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "export-check-"));
  const put = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  };
  put("index.html", `<html lang="en"><body><h1 id="top">Home</h1><a href="/spectravo/tools/one/">one</a><a href="/spectravo/#how" >how</a><section id="how"></section><img src="/spectravo/art/x.webp"/></body></html>`);
  if (!over.skip404) put("404.html", `<html><body>nope</body></html>`);
  put("tools/one/index.html", toolPage("one", over.tool));
  // every docs page the real list names; `over.docs` changes the install page only, `over.skipDocs` leaves one out
  for (const p of DOCS_PATHS) if (p !== over.skipDocs) put(`${p.replace(/^\//, "")}index.html`, docPage(p, p === "/docs/install/" ? over.docs : undefined));
  put("report-card/index.html", recordPageHtml()); // the report card page, rendered from the committed (empty) ledger
  put("art/x.webp", "x");
  put("_next/static/chunks/a.css", `body{background:url(../media/f.woff2)}`);
  put("_next/static/media/f.woff2", "f");
  put("_next/static/chunks/tool.js", over.toolJs ?? `console.log("Split at cursor");`);
  for (const [k, v] of Object.entries(over.extraFiles ?? {})) put(k, v);
  return dir;
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const run = (over?: Parameters<typeof site>[0], basePath = "/spectravo") => {
  const dir = site(over);
  dirs.push(dir);
  return checkExport(dir, { basePath, origin: ORIGIN, allowedExternal: ALLOWED, forbiddenClaims: CLAIMS, avoidWords: JARGON, docs: DOCS_OPTS }) as { errors: string[]; stats: { toolChunks: string[]; internalLinks: number } };
};

describe("check:export on a small good site", () => {
  it("passes, and really looked at the tool code (not vacuous)", () => {
    const r = run();
    expect(r.errors).toEqual([]);
    expect(r.stats.toolChunks).toEqual(["_next/static/chunks/tool.js"]);
    expect(r.stats.internalLinks).toBeGreaterThanOrEqual(4);
  });
});

describe("each planted fault is reported", () => {
  const cases: [string, Parameters<typeof site>[0], RegExp][] = [
    ["a broken internal link", { tool: { extra: `<a href="/spectravo/tools/missing/">x</a>` } }, /tools\/index\.html|index\.html: .*missing/],
    ["a link that forgets the sub-path (404 on GitHub Pages)", { tool: { extra: `<a href="/tools/one/">x</a>` } }, /not under the base path/],
    ["a missing image", { tool: { extra: `<img src="/spectravo/art/gone.webp"/>` } }, /gone\.webp/],
    ["a link to an id that does not exist", { tool: { extra: `<a href="/spectravo/#nowhere">x</a>` } }, /no element with id "nowhere"/],
    ["a missing CSS font file", { extraFiles: { "_next/static/chunks/a.css": `body{background:url(../media/missing.woff2)}` } }, /missing\.woff2/],
    ["two H1", { tool: { h1: "<h1>a</h1><h1>b</h1>" } }, /2 <h1>/],
    ["no H1", { tool: { h1: "<h2>a</h2>" } }, /0 <h1>/],
    ["wrong canonical", { tool: { canonical: "https://example.github.io/tools/one/" } }, /canonical is/],
    ["a too-short description", { tool: { description: "short" } }, /meta description is 5/],
    ["no content-security policy", { tool: { csp: "none" } }, /no content-security-policy meta/],
    ["a policy that allows any connection", { tool: { csp: "img-src &#x27;self&#x27;; form-action &#x27;none&#x27;" } }, /connect-src/],
    ["a form", { tool: { extra: `<form action="/x"></form>` } }, /<form>/],
    ["an external script", { tool: { extra: `<script src="https://cdn.example.com/a.js"></script>` } }, /external script/],
    ["an image from another site", { tool: { extra: `<img src="https://tracker.example.com/p.gif"/>` } }, /image from another site/],
    ["fetch in the tool code", { toolJs: `console.log("Split at cursor");fetch("/x",{method:"POST"})` }, /uses fetch\(/],
    ["a beacon in the tool code", { toolJs: `console.log("Split at cursor");navigator.sendBeacon("/x")` }, /sendBeacon/],
    ["a cookie in the tool code", { toolJs: `console.log("Split at cursor");document.cookie="a=1"` }, /document\.cookie/],
    ["storing the text in localStorage", { toolJs: `console.log("Split at cursor");localStorage.setItem("draft",t)` }, /localStorage other than the "theme" key/],
    ["no 404 page", { skip404: true }, /no 404\.html/],
  ];
  for (const [name, over, re] of cases) {
    it(name, () => {
      const r = run(over);
      expect(r.errors.join("\n")).toMatch(re);
    });
  }
  it("the one allowed use of storage (the theme key) is not flagged", () => {
    expect(run({ toolJs: `console.log("Split at cursor");try{localStorage.setItem("theme",t)}catch{}` }).errors).toEqual([]);
  });
  it("without a base path (own domain) a root link is right, and a link under /spectravo would be wrong", () => {
    const dir = site({ tool: { canonical: `${ORIGIN}/tools/one/`, extra: `<a href="/tools/one/">x</a>` } });
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, "index.html"), `<html><body><h1 id="top">Home</h1><a href="/tools/one/">one</a></body></html>`);
    fs.writeFileSync(path.join(dir, "tools/one/index.html"), fs.readFileSync(path.join(dir, "tools/one/index.html"), "utf8").replace(/\/spectravo\//g, "/"));
    for (const p of [...DOCS_PATHS, "/report-card/"]) {
      const f = path.join(dir, `${p.replace(/^\//, "")}index.html`);
      fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(/\/spectravo\//g, "/"));
    }
    fs.writeFileSync(path.join(dir, "_next/static/chunks/a.css"), `body{background:url(../media/f.woff2)}`);
    const r = checkExport(dir, { basePath: "", origin: ORIGIN, allowedExternal: ALLOWED, forbiddenClaims: CLAIMS, avoidWords: JARGON, docs: DOCS_OPTS }) as { errors: string[] };
    expect(r.errors).toEqual([]);
  });
});

describe("source links in a tool page's own text (S-193 F2)", () => {
  const inMain = (url: string) => ({ tool: { extra: `<a href="${url}" target="_blank" rel="noopener noreferrer">source</a>` } });
  it("a link on the verified list passes", () => {
    expect(run(inMain(GOOD_SOURCE)).errors).toEqual([]);
  });
  it("a link that is not on the list is reported (a dead or invented address)", () => {
    expect(run(inMain("https://github.com/bluesky-social/atproto/blob/main/lexicons/app/bsky/feed/post.json")).errors.join("\n")).toMatch(/not on the verified list/);
  });
  it("a listed address with a changed path or query is not the listed address", () => {
    expect(run(inMain(`${GOOD_SOURCE}/other`)).errors.join("\n")).toMatch(/not on the verified list/);
    expect(run(inMain(`${GOOD_SOURCE}?v=2`)).errors.join("\n")).toMatch(/not on the verified list/);
  });
  it("a #fragment on a listed address is fine", () => {
    expect(run(inMain(`${GOOD_SOURCE}#section`)).errors).toEqual([]);
  });
  it("the site's own header/footer links (outside <main>) are not the tools' copy and are left alone", () => {
    const dir = site();
    dirs.push(dir);
    const f = path.join(dir, "tools/one/index.html");
    fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace("<a href=\"#main\">skip</a>", `<a href="#main">skip</a><footer><a href="https://github.com/example/repo">repo</a></footer>`));
    expect((checkExport(dir, { basePath: "/spectravo", origin: ORIGIN, allowedExternal: ALLOWED, forbiddenClaims: CLAIMS, avoidWords: JARGON, docs: DOCS_OPTS }) as { errors: string[] }).errors).toEqual([]);
  });
  it("checkExport refuses to run without a list (no list, no check)", () => {
    const dir = site();
    dirs.push(dir);
    expect(() => checkExport(dir, { basePath: "/spectravo", origin: ORIGIN })).toThrow(/allowedExternal/);
    expect(() => checkExport(dir, { basePath: "/spectravo", origin: ORIGIN, allowedExternal: ALLOWED })).toThrow(/forbiddenClaims/);
    expect(() => checkExport(dir, { basePath: "/spectravo", origin: ORIGIN, allowedExternal: ALLOWED, forbiddenClaims: [] })).toThrow(/forbiddenClaims/);
    expect(() => checkExport(dir, { basePath: "/spectravo", origin: ORIGIN, allowedExternal: ALLOWED, forbiddenClaims: CLAIMS })).toThrow(/avoidWords/);
  });
  it("the real command (scripts/check-export.mjs) reads the real list: a good site with an unlisted source link exits 1, a listed one exits 0", () => {
    const real = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "src", "lib", "tools", "verified-sources.json"), "utf8")).sources[0].url as string;
    const run1 = (url: string) => {
      const dir = site(inMain(url));
      dirs.push(dir);
      try {
        execFileSync(process.execPath, [path.join(__dirname, "check-export.mjs"), dir], { env: { ...process.env, SITE_BASE_PATH: "/spectravo", SITE_ORIGIN: ORIGIN }, stdio: "pipe" });
        return 0;
      } catch (e) {
        return (e as { status: number }).status;
      }
    };
    expect(run1(real)).toBe(0);
    expect(run1("https://example.invalid/not-listed")).toBe(1);
  });
});

describe("claims the app cannot back up yet (S-193 F3)", () => {
  const says = (text: string) => ({ tool: { extra: text } });
  it("the visible words of a tool page must not say 'does this for you' or 'one calendar' (any case, split over tags)", () => {
    expect(run(says("<p>Spectravo does this for you, from one calendar.</p>")).errors.join("\n")).toMatch(/says "does this for you"[\s\S]*says "one calendar"/);
    expect(run(says("<h2>Spectravo DOES  this <b>for</b> you</h2>")).errors.join("\n")).toMatch(/says "does this for you"/);
    expect(run(says("<p>All in One&nbsp;Calendar</p>")).errors.join("\n")).toMatch(/says "one calendar"/); // a non-breaking space does not hide it
  });
  it("a true sentence passes, and the phrase inside a script (page data, not words a visitor reads) is not flagged", () => {
    expect(run(says("<p>Spectravo's composer can split a long post into a thread for you to copy. It cannot post a thread yet.</p>")).errors).toEqual([]);
    expect(run(says('<script>var a="does this for you"</script>')).errors).toEqual([]);
  });
  it("the real command reads the real list: a good site with the old line exits 1", () => {
    const dir = site(says("<h2>Spectravo does this for you, from one calendar.</h2>"));
    dirs.push(dir);
    let status = 0;
    try {
      execFileSync(process.execPath, [path.join(__dirname, "check-export.mjs"), dir], { env: { ...process.env, SITE_BASE_PATH: "/spectravo", SITE_ORIGIN: ORIGIN }, stdio: "pipe" });
    } catch (e) {
      status = (e as { status: number }).status;
    }
    expect(status).toBe(1);
  });
});

describe("jargon on a tool page (S-193 L7)", () => {
  const says = (text: string) => ({ tool: { extra: text } });
  it("a listed word in the visible text is reported (any case, also as the start of a longer word)", () => {
    expect(run(says("<p>emoji and CJK count 2</p>")).errors.join("\n")).toMatch(/shows the jargon "CJK"/);
    expect(run(says("<p>after Escaping special characters</p>")).errors.join("\n")).toMatch(/jargon "escaping"/);
    expect(run(says("<p>300 graphemes</p>")).errors.join("\n")).toMatch(/jargon "grapheme"/);
  });
  it("plain words pass, and a listed word inside the middle of another word or inside a script is not reported", () => {
    expect(run(says("<p>Chinese, Japanese and Korean characters count 2</p>")).errors).toEqual([]);
    expect(run(says("<p>the subcjk thing</p>")).errors).toEqual([]);
    expect(run(says('<script>var s="CJK escaping"</script>')).errors).toEqual([]);
  });
  it("the real command reads the real list: a good site that shows 'CJK' exits 1", () => {
    const dir = site(says("<p>emoji and CJK count 2</p>"));
    dirs.push(dir);
    let status = 0;
    try {
      execFileSync(process.execPath, [path.join(__dirname, "check-export.mjs"), dir], { env: { ...process.env, SITE_BASE_PATH: "/spectravo", SITE_ORIGIN: ORIGIN }, stdio: "pipe" });
    } catch (e) {
      status = (e as { status: number }).status;
    }
    expect(status).toBe(1);
  });
});

describe("the docs pages (S-276)", () => {
  const onDocs = (over: Record<string, string>) => ({ docs: over });
  const err = (r: { errors: string[] }) => r.errors.join("\n");
  it("a good site passes and really looked at every docs page (not vacuous)", () => {
    const r = run() as unknown as { errors: string[]; stats: { docsPages: number } };
    expect(r.errors).toEqual([]);
    expect(r.stats.docsPages).toBe(DOCS_PATHS.length);
    expect(DOCS_PATHS.length).toBe(DOC_PAGES.length + 1);
  });
  it("the pages that must exist are read from src/lib/docs/pages.ts: the front page and every page of the list", () => {
    expect(new Set(DOCS_PATHS)).toEqual(new Set([DOCS_HOME.path, ...DOC_PAGES.map((p) => p.path)]));
  });
  const cases: [string, Record<string, string>, RegExp][] = [
    ["two H1", { h1: "<h1>a</h1><h1>b</h1>" }, /docs\/install\/index\.html: 2 <h1>/],
    ["no H1", { h1: "<h2>a</h2>" }, /0 <h1>/],
    ["a title over 70 characters", { title: "x".repeat(71) }, /<title> is 71 characters/],
    ["a short description", { description: "short" }, /meta description is 5 characters/],
    ["a wrong canonical", { canonical: "https://example.github.io/docs/install/" }, /canonical is/],
    ["no content-security policy", { csp: "none" }, /no content-security-policy meta/],
    ["a policy that lets forms through", { csp: "connect-src &#x27;self&#x27;" }, /form-action 'none'/],
    ["a form", { extra: `<form action="/x"></form>` }, /has a <form>/],
    ["an iframe", { extra: `<iframe src="/x"></iframe>` }, /<iframe>/],
    ["an external script", { extra: `<script src="https://cdn.example.com/a.js"></script>` }, /external script/],
    ["an image from another site", { extra: `<img src="https://tracker.example.com/p.gif"/>` }, /image from another site/],
    ["a broken internal link", { extra: `<a href="/spectravo/docs/missing/">x</a>` }, /missing/],
    ["a link that forgets the sub-path", { extra: `<a href="/docs/install/">x</a>` }, /not under the base path/],
    ["an outside link that is not on the docs' list", { extra: `<a href="https://example.invalid/x" rel="noopener noreferrer">x</a>` }, /not on the docs' verified list/],
    ["an outside link without noopener", { extra: `<a href="${DOCS_GOOD_LINK}">x</a>` }, /has no rel="noopener"/],
    ["a claim from the docs list ('10 minutes')", { extra: "<p>Install in 10 minutes.</p>" }, /says "10 minutes"/],
    ["a claim split over tags and a non-breaking space", { extra: "<p>Now <b>X</b>&nbsp;works.</p>" }, /says "x works"/],
    ["a claim from the tool pages' list", { extra: "<p>All in One Calendar</p>" }, /says "one calendar"/],
    ["jargon in the words", { extra: "<p>Sign in with OAuth</p>" }, /shows the jargon "OAuth"/],
  ];
  for (const [name, over, re] of cases) {
    it(`reports ${name}`, () => {
      expect(err(run(onDocs(over)))).toMatch(re);
    });
  }
  it("a page that is missing from the export is reported by its path", () => {
    expect(err(run({ skipDocs: "/docs/connect-x/" }))).toMatch(/docs page \/docs\/connect-x\/ is missing from the export/);
  });
  it("what is fine passes: a repository file link, a listed outside link with noopener, a plain sentence, the jargon word inside a web address", () => {
    const ok = `<p>See <a href="${REPO_BLOB}docs/install.md" target="_blank" rel="noopener noreferrer">file</a> and <a href="${DOCS_GOOD_LINK}" target="_blank" rel="noopener noreferrer">docs</a>. Run http://127.0.0.1:3000/api/oauth/linkedin/callback .</p><script>var a="10 minutes OAuth"</script>`;
    expect(run(onDocs({ extra: ok })).errors).toEqual([]);
  });
  it("a repository link on another repository is not a repository file of ours", () => {
    expect(err(run(onDocs({ extra: `<a href="https://github.com/other/repo/blob/main/x.md" rel="noopener">x</a>` })))).toMatch(/not on the docs' verified list/);
  });
  it("checkExport refuses to run without the docs lists (no list, no check)", () => {
    const dir = site();
    dirs.push(dir);
    const base = { basePath: "/spectravo", origin: ORIGIN, allowedExternal: ALLOWED, forbiddenClaims: CLAIMS, avoidWords: JARGON };
    expect(() => checkExport(dir, base)).toThrow(/opts\.docs/);
    expect(() => checkExport(dir, { ...base, docs: { ...DOCS_OPTS, expectedPaths: [] } })).toThrow(/opts\.docs/);
    expect(() => checkExport(dir, { ...base, docs: { ...DOCS_OPTS, avoidWords: [] } })).toThrow(/opts\.docs/);
    expect(() => checkExport(dir, { ...base, docs: { ...DOCS_OPTS, forbiddenClaims: [] } })).toThrow(/opts\.docs/);
  });
  // five or six real `check-export` runs, each of which also walks the ledger's git history (about 1 s each on Windows, S-318: a few more git calls than before):
  // over the default 5 s, so it has its own limit, as the N1 block in record-history.test.ts has (S-314)
  it("the real command reads the real docs lists: a good site exits 0; an unlisted link, '10 minutes' and OAuth each exit 1; a missing page exits 1", { timeout: 60_000 }, () => {
    const real = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "src", "lib", "docs", "verified-links.json"), "utf8")).sources[0].url as string;
    const status = (opts: Parameters<typeof site>[0]) => {
      const dir = site(opts);
      dirs.push(dir);
      try {
        execFileSync(process.execPath, [path.join(__dirname, "check-export.mjs"), dir], { env: { ...process.env, SITE_BASE_PATH: "/spectravo", SITE_ORIGIN: ORIGIN }, stdio: "pipe" });
        return 0;
      } catch (e) {
        return (e as { status: number }).status;
      }
    };
    const link = (url: string) => `<a href="${url}" target="_blank" rel="noopener noreferrer">x</a>`;
    expect(status({})).toBe(0);
    expect(status(onDocs({ extra: link(real) }))).toBe(0);
    expect(status(onDocs({ extra: link("https://example.invalid/not-listed") }))).toBe(1);
    expect(status(onDocs({ extra: "<p>Install in 10 minutes.</p>" }))).toBe(1);
    expect(status(onDocs({ extra: "<p>Uses OAuth.</p>" }))).toBe(1);
    expect(status({ skipDocs: "/docs/troubleshooting/" })).toBe(1);
  });
});
