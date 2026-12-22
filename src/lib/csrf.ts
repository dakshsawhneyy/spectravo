// CSRF: "a page on another site must not be able to make your browser change anything in Spectravo" (S-136 step 2).
//
// Where each layer sits (defence in depth, none of them is the only one):
//   1. The session cookie is SameSite=Lax: a browser does not attach it to a cross-site POST at all.
//   2. Next.js compares the Origin header with the Host of every Server Action call and aborts a mismatch. BUT, from the Next.js
//      docs (serverActions.md): "A request that carries no Origin header at all is allowed through with a warning rather than
//      rejected", and plain route handlers (src/app/api/**) get no check at all.
//   3. THIS FILE, run by src/proxy.ts on EVERY non-read request to the app, actions and route handlers alike. It refuses a request
//      that a browser says came from another site, whose Origin is not ours, or that looks like a browser (carries a cookie) but
//      says nothing about where it came from.
//
// A request from a tool such as curl carries no Origin, no Sec-Fetch-Site and (unless you pass one) no Cookie. It is let through:
// it is not a browser holding a victim's session, so it is not a CSRF vector (the action still checks the session itself).
//
// The comparison is on the whole host (name and port), exactly; never "ends with" or "contains": app.example.com.evil.test and
// evilapp.example.com must not pass for app.example.com.

// The SCHEME is compared too (S-137 F2): an Origin of http://app.example in front of an https app (a man in the middle on plain http,
// which shares the cookie's "site") is not the app's origin. The app's scheme is https when APP_BASE_URL starts with https:// or the
// proxy sent X-Forwarded-Proto: https (the same rule as the session cookie's Secure flag and HSTS), or when the request itself arrived
// over https; otherwise http. Consequence: behind an https proxy, set APP_BASE_URL=https://your.domain (docs/security.md).
import { isHttpsRequest } from "@/lib/security-headers";

export type CsrfVerdict = { ok: true } | { ok: false; reason: "cross_site_fetch" | "origin_null" | "origin_mismatch" | "origin_scheme" | "no_origin_with_cookie" };

const READ_ONLY = new Set(["GET", "HEAD", "OPTIONS"]);

type HeaderBag = { get(name: string): string | null };

/** The host names this app answers to: the Host header, the first X-Forwarded-Host entry, and the host of APP_BASE_URL. */
export function ownHosts(headers: HeaderBag, appBaseUrl: string | undefined): Set<string> {
  const hosts = new Set<string>();
  const host = headers.get("host");
  if (host) hosts.add(host.trim().toLowerCase());
  const fwd = headers.get("x-forwarded-host")?.split(",")[0]?.trim().toLowerCase();
  if (fwd) hosts.add(fwd);
  if (appBaseUrl) {
    try {
      hosts.add(new URL(appBaseUrl).host.toLowerCase());
    } catch {
      // a broken APP_BASE_URL adds nothing; it never widens the list
    }
  }
  return hosts;
}

/** The scheme this request's own origin must have. */
export function expectedScheme(headers: HeaderBag, appBaseUrl: string | undefined, requestProtocol?: string): "http:" | "https:" {
  return isHttpsRequest(headers, appBaseUrl) || requestProtocol?.toLowerCase() === "https:" ? "https:" : "http:";
}

const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * S-185 F4: the owner who typed a wrong https APP_BASE_URL (a domain not set up yet) and opens the app on this machine, http://localhost:3000, must
 * still be able to sign in: the host rule lets that page load, so its form must not then fail on the scheme. The scheme rule exists for a man in
 * the middle on plain http in front of a public https address; nobody sits between a browser and its own loopback. So an `http:` Origin is accepted
 * on an https-configured app ONLY when ALL of these hold: its host is localhost / 127.0.0.1 / [::1]; it is exactly the Host the request arrived with
 * (so the request really came to that loopback address, and the Host allow-list has already accepted it); and nothing says the request is https
 * (no X-Forwarded-Proto: https, the request itself is not https). APP_BASE_URL is deliberately NOT asked: that is the setting that may be wrong.
 * A page on any other site cannot send such an Origin: it would have to BE this app, on this port.
 */
function isOwnPlainLoopbackOrigin(url: URL, headers: HeaderBag, requestProtocol?: string): boolean {
  if (url.protocol !== "http:" || !LOOPBACK_HOSTNAMES.has(url.hostname.toLowerCase())) return false;
  const host = headers.get("host")?.trim().toLowerCase();
  if (!host || url.host.toLowerCase() !== host) return false;
  return expectedScheme(headers, undefined, requestProtocol) === "http:";
}

export function checkRequestOrigin(input: { method: string; headers: HeaderBag; appBaseUrl?: string; requestProtocol?: string }): CsrfVerdict {
  if (READ_ONLY.has(input.method.toUpperCase())) return { ok: true };
  const h = input.headers;

  // Modern browsers say how the request relates to the page that made it. "same-site" (a sibling subdomain) is refused too.
  const site = h.get("sec-fetch-site")?.trim().toLowerCase();
  if (site && site !== "same-origin" && site !== "none") return { ok: false, reason: "cross_site_fetch" };

  const origin = h.get("origin")?.trim();
  if (origin !== undefined && origin !== "") {
    if (origin === "null") return { ok: false, reason: "origin_null" }; // a sandboxed frame, a file:// page, some redirects
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      return { ok: false, reason: "origin_mismatch" };
    }
    if ((url.protocol !== "http:" && url.protocol !== "https:") || !ownHosts(h, input.appBaseUrl).has(url.host.toLowerCase())) {
      return { ok: false, reason: "origin_mismatch" };
    }
    // Right host, but is it the right SCHEME? (Sec-Fetch-Site above already stops modern browsers; this is for the ones without it.)
    if (url.protocol !== expectedScheme(h, input.appBaseUrl, input.requestProtocol) && !isOwnPlainLoopbackOrigin(url, h, input.requestProtocol)) return { ok: false, reason: "origin_scheme" };
    return { ok: true };
  }

  // No Origin. A browser that says "same-origin" or "none" is fine. Silence from something that holds a cookie is not.
  if (site === "same-origin" || site === "none") return { ok: true };
  if (h.get("cookie")) return { ok: false, reason: "no_origin_with_cookie" };
  return { ok: true };
}
