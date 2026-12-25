// Runs before every request to the app EXCEPT `/api/mcp` (see the matcher at the bottom: Next.js 16.4.6 buffers the whole body of a request that goes
// through this proxy before any route runs; that one route must answer from the headers alone). Next.js 16 "proxy", the renamed middleware. Three jobs:
//   0. Refuse a request whose Host header is not one the app is meant to be reached at (DNS rebinding; src/lib/host-allow.ts), plain 400.
//   1. Refuse a request that could be cross-site request forgery (rules and reasons: src/lib/csrf.ts).
//      Pages and assets are only READ (GET), so they pass untouched; the check bites on POST/PUT/PATCH/DELETE, which is every Server
//      Action call and every route handler that changes something.
//   2. Put the headers that cannot be fixed values on the answer: a Content-Security-Policy with a fresh nonce for this request, and
//      Strict-Transport-Security when the request came in over https (src/lib/security-headers.ts).
import { NextResponse, type NextRequest } from "next/server";
import { checkRequestOrigin } from "@/lib/csrf";
import { hostRefusedText, isAllowedHost } from "@/lib/host-allow";
import { HSTS, buildCsp, isHttpsRequest, newNonce } from "@/lib/security-headers";

export function proxy(request: NextRequest) {
  const https = isHttpsRequest(request.headers, process.env.APP_BASE_URL);
  const nonce = newNonce();
  const csp = buildCsp({ nonce, dev: process.env.NODE_ENV === "development", https });
  const setHeaders = (res: NextResponse) => {
    res.headers.set("Content-Security-Policy", csp);
    if (https) res.headers.set("Strict-Transport-Security", HSTS);
    return res;
  };

  // Before everything else, for every method (a rebinding page READS the app with plain GETs): is this a Host we answer to? (src/lib/host-allow.ts)
  if (!isAllowedHost(request.headers, process.env)) {
    return setHeaders(new NextResponse(hostRefusedText(process.env), { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Spectravo-Refused": "host_not_allowed" } }));
  }

  const verdict = checkRequestOrigin({ method: request.method, headers: request.headers, appBaseUrl: process.env.APP_BASE_URL, requestProtocol: request.nextUrl.protocol });
  if (!verdict.ok) {
    // The reason is a fixed word, never a header value. A plain sentence: this answer is for a browser that was tricked, not a person...
    // ...except the one refusal a real person can cause with a wrong setting: http/https disagreeing (S-185 F4). That one says what to fix.
    const text =
      verdict.reason === "origin_scheme"
        ? "Request refused: this page and the app disagree about http and https. Open Spectravo at the address in APP_BASE_URL (in your .env file), or fix APP_BASE_URL there (https:// only when the address really is https) and restart."
        : "Request refused: it did not come from this site.";
    return setHeaders(new NextResponse(text, { status: 403, headers: { "Cache-Control": "no-store", "X-Spectravo-Refused": verdict.reason } }));
  }

  // Next.js reads the policy from the REQUEST headers to find the nonce and stamps it on the scripts it writes.
  const forward = new Headers(request.headers);
  forward.set("x-nonce", nonce);
  forward.set("Content-Security-Policy", csp);
  return setHeaders(NextResponse.next({ request: { headers: forward } }));
}

// Everything except the build's own static files (read-only, GET) and ONE route, `/api/mcp` (S-289 F1). Why that one: when a request that has a body goes
// through this proxy, Next.js (16.4.6) clones the body for it, buffers up to 10 MB of it and WAITS for its end before any route code runs, so a route can not
// refuse a caller (401, 403, 413) before the whole body has arrived. /api/mcp is the door for AI clients with a bearer token and must answer from the
// headers alone (src/lib/mcp/authenticate.ts). The exception is exact (`api/mcp$`: `/api/mcpx` and `/api/mcp/x` stay covered), and the route does the
// two jobs it needs from this file itself: the Host allow-list, and a refusal of any Origin, Cookie or Sec-Fetch-Site header (stricter than the CSRF check
// above). A Server Action cannot be reached through that path: it has no action, and the route answers a `Next-Action` header like any other request.
// src/lib/csrf.test.ts pins this list; scripts/check-built-app.mjs proves it on the built server.
export const config = { matcher: ["/((?!_next/static|_next/image|api/mcp$).*)"] };
