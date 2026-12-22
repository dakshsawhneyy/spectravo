import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { HSTS, buildCsp, isHttpsRequest, newNonce } from "./security-headers";
import { proxy } from "../proxy";

// S-136 step 4: the rules of the policy (the REAL built app's headers are read in scripts/check-built-app.mjs, in CI).
const dirs = (csp: string) =>
  Object.fromEntries(
    csp
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => {
        const [k, ...v] = s.split(/\s+/);
        return [k, v];
      }),
  ) as Record<string, string[]>;

describe("S-136 CSP rules", () => {
  const csp = buildCsp({ nonce: "AAAAAAAAAAAAAAAAAAAAAA==", dev: false, https: false });
  const d = dirs(csp);

  it("scripts: only our own file and scripts that carry this request's nonce; no unsafe-inline, no unsafe-eval, no wildcard, no data:", () => {
    expect(d["script-src"]).toEqual(["'self'", "'nonce-AAAAAAAAAAAAAAAAAAAAAA=='", "'strict-dynamic'"]);
  });
  it("styles: <style> and stylesheets need the nonce; only style=\"\" attributes may be inline", () => {
    expect(d["style-src"]).toEqual(["'self'", "'nonce-AAAAAAAAAAAAAAAAAAAAAA=='"]);
    expect(d["style-src-attr"]).toEqual(["'unsafe-inline'"]);
  });
  it("nothing may be framed by anyone, plugins are off, <base> and form targets are ours only", () => {
    expect(d["frame-ancestors"]).toEqual(["'none'"]);
    expect(d["object-src"]).toEqual(["'none'"]);
    expect(d["base-uri"]).toEqual(["'self'"]);
    expect(d["form-action"]).toEqual(["'self'"]);
    expect(d["default-src"]).toEqual(["'self'"]);
    expect(d["connect-src"]).toEqual(["'self'"]);
  });
  it("images and fonts: ours, plus data:/blob: for images (the composer previews)", () => {
    expect(d["img-src"]).toEqual(["'self'", "data:", "blob:"]);
    expect(d["font-src"]).toEqual(["'self'"]);
  });
  it("'unsafe-eval' only in development (React's debugging needs it there)", () => {
    expect(dirs(buildCsp({ nonce: "n", dev: true, https: false }))["script-src"]).toContain("'unsafe-eval'");
    expect(d["script-src"]).not.toContain("'unsafe-eval'");
  });
  it("upgrade-insecure-requests only over https (on plain http://localhost it would break every asset)", () => {
    expect("upgrade-insecure-requests" in dirs(buildCsp({ nonce: "n", dev: false, https: true }))).toBe(true);
    expect("upgrade-insecure-requests" in d).toBe(false);
  });
  it("the nonce goes only into script-src and style-src", () => {
    expect(csp.split("nonce-AAAAAAAAAAAAAAAAAAAAAA==")).toHaveLength(3);
  });
});

describe("S-136 nonce", () => {
  it("128 random bits as base64, new every time", () => {
    const seen = new Set(Array.from({ length: 200 }, () => newNonce()));
    expect(seen.size).toBe(200);
    for (const n of seen) {
      expect(n).toMatch(/^[A-Za-z0-9+/]{22}==$/);
      expect(Buffer.from(n, "base64")).toHaveLength(16);
    }
  });
});

describe("S-136 isHttpsRequest and HSTS", () => {
  const h = (o: Record<string, string>) => ({ get: (n: string) => o[n.toLowerCase()] ?? null });
  it("https when APP_BASE_URL is https or the proxy forwarded https; not otherwise", () => {
    expect(isHttpsRequest(h({}), "https://spectravo.example.test")).toBe(true);
    expect(isHttpsRequest(h({ "x-forwarded-proto": "https" }), undefined)).toBe(true);
    expect(isHttpsRequest(h({ "x-forwarded-proto": "HTTPS, http" }), "http://localhost:3000")).toBe(true);
    expect(isHttpsRequest(h({}), "http://localhost:3000")).toBe(false);
    expect(isHttpsRequest(h({ "x-forwarded-proto": "http" }), undefined)).toBe(false);
    expect(isHttpsRequest(h({}), undefined)).toBe(false);
  });
  it("HSTS: 180 days, and deliberately without includeSubDomains or preload", () => {
    expect(HSTS).toBe("max-age=15552000");
  });
});

describe("S-136 the proxy sets them (real NextRequest objects)", () => {
  // S-184: the proxy refuses a Host it does not know; these requests are for app.example.test:3000, so that is the configured address here.
  const savedBase = process.env.APP_BASE_URL;
  beforeAll(() => {
    process.env.APP_BASE_URL = "http://app.example.test:3000";
  });
  afterAll(() => {
    if (savedBase === undefined) delete process.env.APP_BASE_URL;
    else process.env.APP_BASE_URL = savedBase;
  });

  const req = (method: string, headers: Record<string, string> = {}) => new NextRequest("http://app.example.test:3000/", { method, headers: { host: "app.example.test:3000", ...headers } });

  it("a page answer carries a CSP with a nonce, and the same policy goes to Next in the request headers (so Next stamps the scripts)", () => {
    const res = proxy(req("GET"));
    const csp = res.headers.get("content-security-policy")!;
    const nonce = /'nonce-([^']+)'/.exec(csp)![1];
    expect(res.headers.get("x-middleware-request-content-security-policy")).toBe(csp);
    expect(res.headers.get("x-middleware-request-x-nonce")).toBe(nonce);
  });
  it("every request gets its own nonce", () => {
    const a = /'nonce-([^']+)'/.exec(proxy(req("GET")).headers.get("content-security-policy")!)![1];
    const b = /'nonce-([^']+)'/.exec(proxy(req("GET")).headers.get("content-security-policy")!)![1];
    expect(a).not.toBe(b);
  });
  it("no HSTS over plain http; HSTS over https (forwarded) and when APP_BASE_URL is https", () => {
    expect(proxy(req("GET")).headers.get("strict-transport-security")).toBeNull();
    expect(proxy(req("GET", { "x-forwarded-proto": "https" })).headers.get("strict-transport-security")).toBe(HSTS);
    const before = process.env.APP_BASE_URL;
    process.env.APP_BASE_URL = "https://spectravo.example.test";
    try {
      expect(proxy(req("GET")).headers.get("strict-transport-security")).toBe(HSTS);
    } finally {
      if (before === undefined) delete process.env.APP_BASE_URL;
      else process.env.APP_BASE_URL = before;
    }
  });
  it("a refused request (403) carries the policy too", () => {
    const res = proxy(req("POST", { origin: "https://evil.example", "x-forwarded-proto": "https" }));
    expect(res.status).toBe(403);
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(res.headers.get("strict-transport-security")).toBe(HSTS);
  });
});
