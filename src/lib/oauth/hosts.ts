// The fixed list of platform addresses (design 3 / test 66: no SSRF). Every request an OAuth or platform provider makes is built from
// THIS table, never from user input: a pasted Client ID, a post link, a Host header or a query string can never choose where Spectravo
// sends a token. A lint (src/repo-safety/m5-rules.test.ts, rule 66) fails if the first argument of providerFetch in the provider and OAuth code
// is not built from `platformUrl()` / `PLATFORM_HOSTS`.
//
// The two addresses of each platform come from the official docs read on 7 Dec (design 4a, 4b: VERIFIED S-074); the paths are the
// documented ones. Nothing here is a guess about a platform that was not read.
import type { OAuthPlatform } from "@/db/schema";

export const PLATFORM_HOSTS = {
  x: {
    authorize: "https://x.com/i/oauth2/authorize",
    token: "https://api.x.com/2/oauth2/token",
    api: "https://api.x.com",
  },
  linkedin: {
    authorize: "https://www.linkedin.com/oauth/v2/authorization",
    token: "https://www.linkedin.com/oauth/v2/accessToken",
    api: "https://api.linkedin.com",
  },
} as const satisfies Record<OAuthPlatform, { authorize: string; token: string; api: string }>;

export type PlatformEndpoint = "authorize" | "token" | "api";

/**
 * TEST-ONLY override: tests point a platform at a fake server on 127.0.0.1 with X_BASE_URL / LINKEDIN_BASE_URL. The override is read
 * ONLY when NODE_ENV is "test" (vitest sets it). In production, development or a built app it is ignored, so nobody can redirect token
 * traffic to their own host by setting an environment variable.
 */
function testOverride(platform: OAuthPlatform, env: Record<string, string | undefined>): URL | null {
  if (env.NODE_ENV !== "test") return null;
  const raw = env[platform === "x" ? "X_BASE_URL" : "LINKEDIN_BASE_URL"]?.trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    // even in tests only a plain loopback address is accepted
    return u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost") ? u : null;
  } catch {
    return null;
  }
}

/**
 * The address of one platform endpoint, plus an optional path (for `api`). `path` must start with "/" and may not contain "//", a
 * scheme, a "@" or "\\" (nothing that could change the host); the result is always on the platform's own host.
 */
export function platformUrl(platform: OAuthPlatform, endpoint: PlatformEndpoint, path = "", env: Record<string, string | undefined> = process.env): string {
  const table = PLATFORM_HOSTS[platform];
  if (!table) throw new Error("unknown platform");
  if (path !== "" && (!path.startsWith("/") || path.startsWith("//") || /[@\\\s]|:\/\//.test(path.split("?")[0]))) {
    throw new Error("a platform path must be a plain path on the platform's own host");
  }
  const base = new URL(table[endpoint]);
  const override = testOverride(platform, env);
  const origin = override ? override.origin : base.origin;
  const basePath = endpoint === "api" ? "" : base.pathname;
  return `${origin}${basePath}${path}`;
}
