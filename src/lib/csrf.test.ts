import { readdirSync, statSync } from "node:fs";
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
  it("the matcher covers pages, actions and API routes, and skips only the build's own static files", async () => {
    const { config } = await import("../proxy");
    expect(config.matcher).toHaveLength(1);
    const re = new RegExp(`^${config.matcher[0]}$`);
    for (const p of ["/", "/api/health", "/api/export", "/compose/abc", "/posts/1", "/connect/x", "/api/oauth/x/callback", "/any/new/route"]) expect(re.test(p), p).toBe(true);
    for (const p of ["/_next/static/chunks/a.js", "/_next/image"]) expect(re.test(p), p).toBe(false);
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

  it("every page and route found in src/app is matched, and so is a path that does not exist (a Server Action can be posted anywhere)", async () => {
    const { config } = await import("../proxy");
    const re = new RegExp(`^${config.matcher[0]}$`);
    for (const r of [...routes, "/does-not-exist", "/security/anything", "/a/b/c/d"]) expect(re.test(r), r).toBe(true);
  });

  it("the ONLY paths the matcher skips are the build's own _next/static and _next/image (no page name may be added to the skip list)", async () => {
    const { config } = await import("../proxy");
    const skipped = /\(\?!([^)]*)\)/.exec(config.matcher[0])?.[1].split("|");
    expect(skipped).toEqual(["_next/static", "_next/image"]);
  });
});
