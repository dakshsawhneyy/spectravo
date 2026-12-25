import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { checkRequestOrigin } from "./csrf";
import { proxy } from "../proxy";

// S-136 step 2: what is refused and what is let through. Every row is one request a real browser or tool could send.
const APP = "app.example.test:3000";

// S-184: the proxy now refuses a Host it does not know (src/lib/host-allow.ts, tests in host-allow.test.ts). These tests talk to the proxy as
// app.example.test:3000, so that is declared to be the configured address for this file.
const savedBase = process.env.APP_BASE_URL;
beforeAll(() => {
  process.env.APP_BASE_URL = `http://${APP}`;
});
afterAll(() => {
  if (savedBase === undefined) delete process.env.APP_BASE_URL;
  else process.env.APP_BASE_URL = savedBase;
});
const h = (o: Record<string, string>) => ({ get: (n: string) => o[n.toLowerCase()] ?? null });
const post = (headers: Record<string, string>, appBaseUrl?: string) => checkRequestOrigin({ method: "POST", headers: h({ host: APP, ...headers }), appBaseUrl });

describe("S-136 CSRF: checkRequestOrigin", () => {
  it("lets reads through whatever they say (a GET changes nothing)", () => {
    for (const m of ["GET", "HEAD", "OPTIONS", "get"]) {
      expect(checkRequestOrigin({ method: m, headers: h({ host: APP, origin: "https://evil.example", "sec-fetch-site": "cross-site", cookie: "x=1" }) }).ok, m).toBe(true);
    }
  });

  it("refuses a cross-origin POST (the attack): Origin is another site", () => {
    expect(post({ origin: "https://evil.example", cookie: "spectravo_session=x" })).toEqual({ ok: false, reason: "origin_mismatch" });
    expect(post({ origin: "https://evil.example" })).toEqual({ ok: false, reason: "origin_mismatch" });
  });

  it("refuses every state-changing method, not only POST", () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "TRACE", "PROPFIND"]) {
      expect(checkRequestOrigin({ method, headers: h({ host: APP, origin: "https://evil.example" }) }).ok, method).toBe(false);
    }
  });

  it("refuses when the browser says cross-site or same-site, even if Origin looks right", () => {
    expect(post({ "sec-fetch-site": "cross-site", origin: `http://${APP}` })).toEqual({ ok: false, reason: "cross_site_fetch" });
    expect(post({ "sec-fetch-site": "same-site", origin: `http://${APP}` })).toEqual({ ok: false, reason: "cross_site_fetch" });
    expect(post({ "sec-fetch-site": "cross-site" })).toEqual({ ok: false, reason: "cross_site_fetch" });
  });

  it("refuses Origin: null (sandboxed frame, file:// page) and garbage origins", () => {
    expect(post({ origin: "null" })).toEqual({ ok: false, reason: "origin_null" });
    for (const o of ["not a url", "javascript:alert(1)", "ftp://app.example.test:3000", "//app.example.test:3000"]) expect(post({ origin: o }).ok, o).toBe(false);
  });

  it("compares the WHOLE host: a look-alike host or another port does not pass", () => {
    for (const o of [
      "http://app.example.test:3000.evil.example",
      "http://evil-app.example.test:3000",
      "http://app.example.test:3001",
      "http://app.example.test",
      "http://xapp.example.test:3000",
      "http://app.example.test:3000@evil.example",
    ]) {
      expect(post({ origin: o }).ok, o).toBe(false);
    }
  });

  it("lets the app's own origin through (the real form post), in either case, with or without a cookie", () => {
    expect(post({ origin: `http://${APP}`, cookie: "spectravo_session=x", "sec-fetch-site": "same-origin" }).ok).toBe(true);
    expect(post({ origin: `HTTP://${APP.toUpperCase()}` }).ok).toBe(true);
  });

  it("behind a proxy: the first X-Forwarded-Host and the host of APP_BASE_URL are the app's own host; nothing else", () => {
    const v = (origin: string, extra: Record<string, string> = {}, base?: string) => checkRequestOrigin({ method: "POST", headers: h({ host: "web:3000", origin, ...extra }), appBaseUrl: base }).ok;
    const https = { "x-forwarded-proto": "https" };
    expect(v("https://spectravo.example.org", { "x-forwarded-host": "spectravo.example.org", ...https })).toBe(true);
    expect(v("https://spectravo.example.org", { "x-forwarded-host": "spectravo.example.org, other.test", ...https })).toBe(true);
    expect(v("https://other.test", { "x-forwarded-host": "spectravo.example.org, other.test", ...https })).toBe(false);
    expect(v("https://spectravo.example.org", {}, "https://spectravo.example.org")).toBe(true);
    expect(v("https://spectravo.example.org", {}, "not a url")).toBe(false);
    expect(v("https://evil.example", {}, "https://spectravo.example.org")).toBe(false);
  });

  it("no Origin at all: a browser-looking request (it has a cookie) is refused; curl (no cookie) is let through; a browser that says same-origin/none is let through", () => {
    expect(post({ cookie: "spectravo_session=x" })).toEqual({ ok: false, reason: "no_origin_with_cookie" });
    expect(post({}).ok).toBe(true);
    expect(post({ "sec-fetch-site": "same-origin", cookie: "a=b" }).ok).toBe(true);
    expect(post({ "sec-fetch-site": "none", cookie: "a=b" }).ok).toBe(true);
  });

  it("an empty Origin header counts as no Origin", () => {
    expect(post({ origin: "", cookie: "a=b" }).ok).toBe(false);
    expect(post({ origin: "" }).ok).toBe(true);
  });
});

describe("S-136 CSRF: the proxy that runs it (real NextRequest objects)", () => {
  it("the matcher covers pages, actions and API routes, and skips only the build's own static files and the ONE named exception /api/mcp (S-289 F1)", async () => {
    const { config } = await import("../proxy");
    expect(config.matcher).toHaveLength(1);
    const re = new RegExp(`^${config.matcher[0]}$`);
    for (const p of ["/", "/api/health", "/api/export", "/compose/abc", "/posts/1", "/connect/x", "/api/oauth/x/callback", "/any/new/route"]) expect(re.test(p), p).toBe(true);
    for (const p of ["/_next/static/chunks/a.js", "/_next/image", "/api/mcp"]) expect(re.test(p), p).toBe(false);
    // the exception is EXACT: a longer or deeper path is still run through the proxy (a prefix pattern would have skipped these too)
    for (const p of ["/api/mcpx", "/api/mcp/x", "/api/mcp/", "/api/mcp2", "/api/mcp.json", "/x/api/mcp", "/api"]) expect(re.test(p), p).toBe(true);
  });

  const req = (method: string, headers: Record<string, string>, url = "http://app.example.test:3000/api/health") => new NextRequest(url, { method, headers: { host: APP, ...headers } });

  it("answers 403 and says which rule, with a fixed word and no header value", async () => {
    const res = proxy(req("POST", { origin: "https://evil.example", cookie: "spectravo_session=secret-session-value" }));
    expect(res.status).toBe(403);
    expect(res.headers.get("x-spectravo-refused")).toBe("origin_mismatch");
    const body = await res.text();
    expect(body).not.toContain("evil.example");
    expect(body).not.toContain("secret-session-value");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("refuses a Server Action call (Next-Action header) from another site before Next sees it", () => {
    const res = proxy(req("POST", { origin: "https://evil.example", "next-action": "deadbeef", "content-type": "text/plain;charset=UTF-8" }, "http://app.example.test:3000/"));
    expect(res.status).toBe(403);
  });

  it("passes the app's own POST and every GET on (the response carries Next's 'continue' marker, not 403)", () => {
    for (const r of [req("POST", { origin: `http://${APP}` }), req("GET", { origin: "https://evil.example" }), req("GET", {})]) {
      const res = proxy(r);
      expect(res.status).not.toBe(403);
      expect(res.headers.get("x-middleware-next")).toBe("1");
    }
  });
});

// S-137 F2: the scheme is compared as well as the host. The Skeptic's repro: Origin https://127.0.0.1:3537 on an http app, no Sec-Fetch-Site.
describe("S-137 F2: the Origin's scheme must be the app's scheme", () => {
  const v = (origin: string, headers: Record<string, string> = {}, o: { appBaseUrl?: string; requestProtocol?: string } = {}) =>
    checkRequestOrigin({ method: "POST", headers: h({ host: APP, origin, cookie: "spectravo_session=x", ...headers }), ...o });

  it("an https Origin on a plain-http app (same host) is refused, with its own reason", () => {
    expect(v(`https://${APP}`)).toEqual({ ok: false, reason: "origin_scheme" });
    expect(v(`https://${APP}`, {}, { requestProtocol: "http:" })).toEqual({ ok: false, reason: "origin_scheme" });
    expect(v(`https://${APP}`, {}, { appBaseUrl: `http://${APP}` })).toEqual({ ok: false, reason: "origin_scheme" });
  });

  it("an http Origin on an https app (same host) is refused, however the app learned it is https: APP_BASE_URL, the proxy's header, or the request itself", () => {
    expect(v(`http://${APP}`, {}, { appBaseUrl: `https://${APP}` })).toEqual({ ok: false, reason: "origin_scheme" });
    expect(v(`http://${APP}`, { "x-forwarded-proto": "https" })).toEqual({ ok: false, reason: "origin_scheme" });
    expect(v(`http://${APP}`, {}, { requestProtocol: "https:" })).toEqual({ ok: false, reason: "origin_scheme" });
  });

  it("the same scheme passes: http on an http app, https on an https app (each way the app can know it is https)", () => {
    expect(v(`http://${APP}`).ok).toBe(true);
    expect(v(`https://${APP}`, {}, { appBaseUrl: `https://${APP}` }).ok).toBe(true);
    expect(v(`https://${APP}`, { "x-forwarded-proto": "https" }).ok).toBe(true);
    expect(v(`https://${APP}`, { "x-forwarded-proto": "https, http" }).ok).toBe(true);
    expect(v(`https://${APP}`, {}, { requestProtocol: "https:" }).ok).toBe(true);
  });

  it("the scheme rule bites also without a cookie (it is about the Origin, not about holding a session)", () => {
    expect(checkRequestOrigin({ method: "POST", headers: h({ host: APP, origin: `https://${APP}` }) })).toEqual({ ok: false, reason: "origin_scheme" });
  });

  it("a request that says it is same-origin is still checked for the scheme of its Origin", () => {
    expect(v(`https://${APP}`, { "sec-fetch-site": "same-origin" })).toEqual({ ok: false, reason: "origin_scheme" });
  });

  it("through the proxy: a NextRequest with the other scheme gets 403 and the fixed word origin_scheme; the right scheme passes", () => {
    const res = proxy(new NextRequest("http://app.example.test:3000/api/health", { method: "POST", headers: { host: APP, origin: `https://${APP}` } }));
    expect(res.status).toBe(403);
    expect(res.headers.get("x-spectravo-refused")).toBe("origin_scheme");
    const ok = proxy(new NextRequest("http://app.example.test:3000/api/health", { method: "POST", headers: { host: APP, origin: `http://${APP}` } }));
    expect(ok.status).not.toBe(403);
  });

  it("through the proxy: the scheme the request ITSELF arrived with counts (an https request with an http Origin is refused, with an https Origin it passes)", () => {
    const wrong = proxy(new NextRequest("https://app.example.test:3000/api/health", { method: "POST", headers: { host: APP, origin: `http://${APP}` } }));
    expect(wrong.status).toBe(403);
    expect(wrong.headers.get("x-spectravo-refused")).toBe("origin_scheme");
    const right = proxy(new NextRequest("https://app.example.test:3000/api/health", { method: "POST", headers: { host: APP, origin: `https://${APP}` } }));
    expect(right.status).not.toBe(403);
  });
});

// S-185 F4: a wrong https APP_BASE_URL must not lock the owner out. The page at http://localhost:3000 loads (Host rule), so its sign-in POST
// (Origin http://localhost:3000) must pass the scheme rule too; the 403 that remains says what to fix.
describe("S-185 F4: an https APP_BASE_URL and the owner at http://localhost", () => {
  const HTTPS = "https://spectravo.example.test";
  const v = (host: string, origin: string, extra: Record<string, string> = {}, o: { appBaseUrl?: string; requestProtocol?: string } = { appBaseUrl: HTTPS }) =>
    checkRequestOrigin({ method: "POST", headers: h({ host, origin, cookie: "spectravo_session=x", ...extra }), ...o });

  it("the owner's own loopback address (the Origin is exactly the Host the request came to) is accepted on an https-configured app", () => {
    for (const a of ["localhost:3000", "127.0.0.1:3000", "[::1]:3000", "localhost:3456"]) expect(v(a, `http://${a}`).ok, a).toBe(true);
    expect(v("LOCALHOST:3000", "http://localhost:3000").ok).toBe(true);
    expect(v("localhost:3000", "http://localhost:3000", { "sec-fetch-site": "same-origin" }).ok).toBe(true);
    expect(v("localhost:3000", "http://localhost:3000", {}, { appBaseUrl: "https://" }).ok).toBe(true); // a broken value is not asked either
    expect(v("localhost:3000", "http://localhost:3000", {}, {}).ok).toBe(true); // nothing configured: unchanged (http app)
  });

  it("everything else on the scheme rule stays refused: another name, another port, https flavours, a proxy that says https, and an Origin that is not the Host", () => {
    const no = (r: ReturnType<typeof v>) => expect(r).toMatchObject({ ok: false });
    no(v("spectravo.example.test", "http://spectravo.example.test")); // the public name over http: the man-in-the-middle case
    no(v("evil.example:3000", "http://evil.example:3000"));
    no(v("localhost.evil.example:3000", "http://localhost.evil.example:3000"));
    no(v("localhost:3000", "http://localhost:3001")); // another port: not our Host (origin_mismatch)
    no(v("web:3000", "http://localhost:3000", { "x-forwarded-host": "localhost:3000" })); // the Host is the proxy's upstream; the loopback name came from a header
    no(v("localhost:3000", "http://127.0.0.1:3000")); // another loopback name than the Host: not the same origin
    no(v("localhost:3000", "http://localhost:3000", { "x-forwarded-proto": "https" })); // a proxy says the browser used https
    no(v("localhost:3000", "http://localhost:3000", {}, { appBaseUrl: HTTPS, requestProtocol: "https:" }));
    no(v("localhost:3000", "https://localhost:3000", {}, { appBaseUrl: "http://localhost:3000" })); // the other way round is still refused
    no(v("localhost:3000", "http://localhost:3000", { "sec-fetch-site": "cross-site" }));
    expect(v("spectravo.example.test", "http://spectravo.example.test")).toEqual({ ok: false, reason: "origin_scheme" });
    expect(v("localhost:3000", "http://localhost:3001")).toEqual({ ok: false, reason: "origin_mismatch" });
  });

  it("through the proxy: sign-in-shaped POST at http://localhost:3000 passes with an https APP_BASE_URL; the public name over http gets the 403 that says what to fix", async () => {
    const saved = process.env.APP_BASE_URL;
    process.env.APP_BASE_URL = HTTPS;
    try {
      const local = proxy(new NextRequest("http://localhost:3000/", { method: "POST", headers: { host: "localhost:3000", origin: "http://localhost:3000", cookie: "spectravo_session=x" } }));
      expect(local.status).not.toBe(403);
      expect(local.status).not.toBe(400);
      expect(local.headers.get("x-middleware-next")).toBe("1");
      const wrong = proxy(new NextRequest("http://spectravo.example.test/", { method: "POST", headers: { host: "spectravo.example.test", origin: "http://spectravo.example.test" } }));
      expect(wrong.status).toBe(403);
      expect(wrong.headers.get("x-spectravo-refused")).toBe("origin_scheme");
      const body = await wrong.text();
      expect(body).toContain("APP_BASE_URL");
      expect(body).toContain("http and https");
      expect(body).not.toContain("spectravo.example.test"); // nothing the request sent is echoed
      const other = await proxy(new NextRequest("http://localhost:3000/", { method: "POST", headers: { host: "localhost:3000", origin: "https://evil.example" } })).text();
      expect(other).toBe("Request refused: it did not come from this site."); // the other refusals keep the old fixed sentence
    } finally {
      if (saved === undefined) delete process.env.APP_BASE_URL;
      else process.env.APP_BASE_URL = saved;
    }
  });
});

// S-137 F4 / K3: the proxy's matcher could skip /security (`(?!_next/static|_next/image|security)`) and no test failed. A Server Action can be
// posted to ANY page path, so a page the proxy does not see loses the "cookie but no Origin" rule. The routes below are not typed in by hand:
// they are found by scanning src/app, so a new page is covered the moment it exists.
describe("S-137 K3: the proxy matcher covers every page and route of the app", () => {
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(path.join(dir, n)).isDirectory() ? walk(path.join(dir, n)) : [path.join(dir, n)]));
  const appDir = path.resolve(__dirname, "../app");
  /** "/security/page.tsx" -> "/security"; "/posts/[id]/page.tsx" -> "/posts/x"; "(group)" folders are not part of the address. */
  const routes = walk(appDir)
    .map((f) => path.relative(appDir, f).split(path.sep).join("/"))
    .filter((f) => /(^|\/)(page\.tsx|route\.ts|not-found\.tsx)$/.test(f))
    .map((f) => "/" + f.replace(/(^|\/)(page\.tsx|route\.ts|not-found\.tsx)$/, "").split("/").filter((s) => s && !/^\(.*\)$/.test(s)).map((s) => s.replace(/^\[\.\.\.?\w+\]$/, "x").replace(/^\[\w+\]$/, "x")).join("/"));

  it("the scan finds the pages (it is not silently empty): /, /security, /compose and the API routes are among them", () => {
    expect(routes).toEqual(expect.arrayContaining(["/", "/security", "/compose", "/api/health", "/api/export"]));
    expect(routes.length).toBeGreaterThanOrEqual(6);
  });

  // S-289 F1: the ONE named exception. The Skeptic (S-271) showed that a request that goes through the proxy is not handed to a route until its whole body has
  // arrived (Next clones and buffers the body for the proxy), so /api/mcp could not refuse a caller before the body was in. The route is outside the matcher and
  // does the proxy's Host check itself (src/lib/mcp/authenticate.ts); its own rule refuses ANY Origin, Cookie or Sec-Fetch-Site header, which is stricter than
  // the CSRF check. Nothing else may be added to this list: a page or Server Action path outside the proxy would lose the CSRF check and the Host check.
  const MCP_EXCEPTION = "/api/mcp";

  it("every page and route found in src/app is matched (a Server Action can be posted anywhere), except the one named exception /api/mcp, and so is a path that does not exist", async () => {
    const { config } = await import("../proxy");
    const re = new RegExp(`^${config.matcher[0]}$`);
    expect(routes, "the exception is a real route").toContain(MCP_EXCEPTION);
    for (const r of [...routes.filter((x) => x !== MCP_EXCEPTION), "/does-not-exist", "/security/anything", "/a/b/c/d", "/api/mcpx", "/api/mcp/x"]) expect(re.test(r), r).toBe(true);
    expect(re.test(MCP_EXCEPTION), "/api/mcp is not run through the proxy").toBe(false);
  });

  it("the ONLY paths the matcher skips are the build's own _next/static and _next/image and the exact path api/mcp (no page name may be added to the skip list)", async () => {
    const { config } = await import("../proxy");
    const skipped = /\(\?!([^)]*)\)/.exec(config.matcher[0])?.[1].split("|");
    expect(skipped).toEqual(["_next/static", "_next/image", "api/mcp$"]);
  });

  it("the route that is outside the proxy does the proxy's Host job itself, first (so a rebinding page gets the plain 400 before any token or body is looked at)", () => {
    const src = readFileSync(path.resolve(__dirname, "mcp/authenticate.ts"), "utf8");
    const body = src.slice(src.indexOf("export async function authenticateMcp"));
    expect(body).toMatch(/^export async function authenticateMcp\(request: Request\): Promise<McpAuth> \{\s*(?:\/\/[^\n]*\n\s*)*if \(!isAllowedHost\(request\.headers, process\.env\)\) return \{ ok: false, status: 400, reason: "host_not_allowed" \};/);
  });
});
