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

export type CsrfVerdict = { ok: true } | { ok: false; reason: "cross_site_fetch" | "origin_null" | "origin_mismatch" | "no_origin_with_cookie" };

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

export function checkRequestOrigin(input: { method: string; headers: HeaderBag; appBaseUrl?: string }): CsrfVerdict {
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
    return { ok: true };
  }

  // No Origin. A browser that says "same-origin" or "none" is fine. Silence from something that holds a cookie is not.
  if (site === "same-origin" || site === "none") return { ok: true };
  if (h.get("cookie")) return { ok: false, reason: "no_origin_with_cookie" };
  return { ok: true };
}
