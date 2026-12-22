// Proves the export check bites: a small good site passes, and each planted fault is reported.
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
// @ts-expect-error plain .mjs without types
import { checkExport } from "./lib/export-check.mjs";

const ORIGIN = "https://example.github.io";
const CSP = "connect-src &#x27;self&#x27;; img-src &#x27;self&#x27; data:; form-action &#x27;none&#x27;; base-uri &#x27;self&#x27;; object-src &#x27;none&#x27;";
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

function site(over: { tool?: Record<string, string>; toolJs?: string; extraFiles?: Record<string, string>; skip404?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "export-check-"));
  const put = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  };
  put("index.html", `<html lang="en"><body><h1 id="top">Home</h1><a href="/spectravo/tools/one/">one</a><a href="/spectravo/#how" >how</a><section id="how"></section><img src="/spectravo/art/x.webp"/></body></html>`);
  if (!over.skip404) put("404.html", `<html><body>nope</body></html>`);
  put("tools/one/index.html", toolPage("one", over.tool));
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
  return checkExport(dir, { basePath, origin: ORIGIN }) as { errors: string[]; stats: { toolChunks: string[]; internalLinks: number } };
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
    fs.writeFileSync(path.join(dir, "_next/static/chunks/a.css"), `body{background:url(../media/f.woff2)}`);
    const r = checkExport(dir, { basePath: "", origin: ORIGIN }) as { errors: string[] };
    expect(r.errors).toEqual([]);
  });
});
