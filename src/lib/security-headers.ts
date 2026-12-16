// The security headers that depend on the request (S-136 step 4). The fixed ones (nosniff, no-referrer, frame denial, no-store on the connect
// pages) stay in next.config.ts; these two cannot be fixed values:
//   * Content-Security-Policy needs a fresh random nonce for every page view (the inline scripts Next.js writes carry it; a script an
//     attacker injects does not, so the browser refuses to run it).
//   * Strict-Transport-Security only means something over https (RFC 6797 section 7.2: a server must NOT send it over plain http;
//     browsers ignore it there anyway), and "over https" is only known per request.

/** Same test the session cookie uses: https if APP_BASE_URL says so or the proxy forwarded https. */
export function isHttpsRequest(headers: { get(name: string): string | null }, appBaseUrl: string | undefined): boolean {
  return /^https:\/\//i.test(appBaseUrl ?? "") || headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase() === "https";
}

/** 128 random bits from the platform's CSPRNG, base64. A new one for every request. */
export function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

export function buildCsp(opts: { nonce: string; dev: boolean; https: boolean }): string {
  const { nonce, dev, https } = opts;
  const directives = [
    "default-src 'self'",
    // 'strict-dynamic': scripts that a nonce-carrying script loads (Next's chunks) may run; nothing else may, whatever its address.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    // <style> and <link rel=stylesheet> need the nonce or our own address. style="..." attributes (React inline styles, used by the screens)
    // cannot carry a nonce, so only the ATTRIBUTE form is opened up; an injected <style> block stays blocked.
    `style-src 'self' 'nonce-${nonce}'`,
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "manifest-src 'self'",
  ];
  if (https) directives.push("upgrade-insecure-requests"); // on plain http://localhost it would try to load everything over https
  return directives.join("; ");
}

/** 180 days. No includeSubDomains and no preload: those are decisions for the owner of the whole domain, not for one app on it. */
export const HSTS = "max-age=15552000";
