// Where the callback lives, and the two guards on pressing Connect (design 4c, tests 23, 25, 43).
//
// ONE function makes the callback address: redirectUriFor(). The string the wizard shows, the string saved with the keys and the string
// sent to the platform are all its output, so they cannot differ (test 25). It comes from APP_BASE_URL only, never from the Host header
// or X-Forwarded-*: a proxy can lie about those, and X wants the registered string to match exactly (trailing slash included).
import type { OAuthPlatform } from "@/db/schema";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

export type BaseUrl = { ok: true; url: URL } | { ok: false; code: "no_base_url" | "bad_base_url" };

/** APP_BASE_URL as a URL: http(s), no login in it, no path/query/hash. Unset is NOT replaced by a default: a silent default would register the wrong callback. */
export function parseAppBaseUrl(raw: string | undefined | null): BaseUrl {
  const text = (raw ?? "").trim();
  if (!text) return { ok: false, code: "no_base_url" };
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return { ok: false, code: "bad_base_url" };
  }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password || u.search || u.hash || (u.pathname !== "/" && u.pathname !== "")) {
    return { ok: false, code: "bad_base_url" };
  }
  return { ok: true, url: u };
}

/** `http://127.0.0.1:3000/api/oauth/x/callback`: origin + fixed path, no trailing slash. The only way a callback address is made. */
export function redirectUriFor(base: URL, platform: OAuthPlatform): string {
  return `${base.origin}/api/oauth/${platform}/callback`;
}

export function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

export type ConnectBlock =
  | { code: "no_base_url" | "bad_base_url" }
  | { code: "non_loopback"; host: string }
  | { code: "origin_mismatch"; pageOrigin: string | null; appOrigin: string };

/**
 * May the Connect button work at all? Three reasons it may not:
 *  - APP_BASE_URL is missing or not a plain http(s) origin;
 *  - its host is not loopback (D14): the Spectravo login is basic (failed sign-ins are rate limited, src/lib/login-limit.ts, but there is no
 *    password reset), so Connect is blocked on a public address until the operator writes M5_ALLOW_NON_LOOPBACK=1 ("I accept a basic
 *    login on a public address"). One env line, no UI switch;
 *  - the page the person is looking at is on another origin than the callback (localhost vs 127.0.0.1): the session cookie is per host,
 *    so the callback would arrive logged out.
 * `pageOrigin` is the Origin the browser sent (a Server Action) or the origin of the page (a render). null = unknown = blocked, because a
 * comparison that cannot be made must not pass.
 */
export function checkConnectAllowed(input: {
  appBaseUrl: string | undefined | null;
  pageOrigin: string | null;
  env?: Record<string, string | undefined>;
}): { ok: true; base: URL } | { ok: false; block: ConnectBlock } {
  const parsed = parseAppBaseUrl(input.appBaseUrl);
  if (!parsed.ok) return { ok: false, block: { code: parsed.code } };
  const base = parsed.url;
  const env = input.env ?? process.env;
  if (!isLoopbackHost(base.hostname) && env.M5_ALLOW_NON_LOOPBACK !== "1") {
    return { ok: false, block: { code: "non_loopback", host: base.hostname } };
  }
  let pageOrigin: string | null = null;
  try {
    pageOrigin = input.pageOrigin ? new URL(input.pageOrigin).origin : null;
  } catch {
    pageOrigin = null;
  }
  if (pageOrigin === null || pageOrigin !== base.origin) {
    return { ok: false, block: { code: "origin_mismatch", pageOrigin, appOrigin: base.origin } };
  }
  return { ok: true, base };
}

/** "Open this page at 127.0.0.1": ONLY the host changes; the path is ours. Built from APP_BASE_URL, never from the request. */
export function openAtLink(base: URL, platform: OAuthPlatform): string {
  return `${base.origin}/connect/${platform}`;
}

/** The three lines a VPS user is shown instead of the Connect button (design 4c). */
export const SSH_TUNNEL_LINES = [
  "ssh -L 3000:127.0.0.1:3000 you@your-server",
  "Open http://127.0.0.1:3000 in the browser on YOUR computer",
  "Keep APP_BASE_URL=http://127.0.0.1:3000 in .env on the server",
] as const;
