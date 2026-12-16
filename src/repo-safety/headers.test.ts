import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";

// Test 63 (config half): which headers does each kind of path get? The LIVE half (the built server really sends them) is in
// scripts/check-built-app.mjs and runs in CI.

type Rule = { source: string; headers: { key: string; value: string }[] };

/** Turn a Next `source` pattern into a RegExp. Handles the three shapes used in next.config.ts. */
function matcher(source: string): RegExp {
  const body = source
    .replace(/\/:path\*/g, "(?:/.*)?")
    .replace(/:[A-Za-z]+/g, "[^/]+");
  return new RegExp(`^${body}$`);
}

async function headersFor(pathname: string): Promise<Record<string, string>> {
  const rules = (await nextConfig.headers!()) as Rule[];
  const out: Record<string, string> = {};
  for (const r of rules) if (matcher(r.source).test(pathname)) for (const h of r.headers) out[h.key] = h.value;
  return out;
}

const EVERY_PAGE = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "frame-ancestors 'none'",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
};

describe("63 security headers (configuration)", () => {
  it("every page gets nosniff, no-referrer, X-Frame-Options DENY and frame-ancestors 'none'", async () => {
    for (const p of ["/", "/connect", "/posts/123", "/api/health", "/some/deep/path"]) {
      expect(await headersFor(p), p).toMatchObject(EVERY_PAGE);
    }
  });

  it("/connect/* and the OAuth callback also get Cache-Control: no-store; ordinary pages do not", async () => {
    for (const p of ["/connect/x", "/connect/linkedin/step-3", "/api/oauth/x/callback", "/api/oauth/linkedin/callback"]) {
      const h = await headersFor(p);
      expect(h, p).toMatchObject(EVERY_PAGE);
      expect(h["Cache-Control"], p).toBe("no-store");
    }
    for (const p of ["/", "/api/health", "/api/oauth/x/start"]) expect((await headersFor(p))["Cache-Control"], p).toBeUndefined();
  });

  it("break-it: the matcher itself works (a path outside a rule does not match it)", () => {
    expect(matcher("/connect/:path*").test("/connectx")).toBe(false);
    expect(matcher("/api/oauth/:platform/callback").test("/api/oauth/x/y/callback")).toBe(false);
  });

  it("the standalone Docker output is unchanged", () => {
    expect(nextConfig.output).toBe("standalone");
  });
});
