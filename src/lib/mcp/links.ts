// The address of the app, as an AI client is told it (S-297 A5; work/builder/mcp-design.md 5.3 "Link to the app").
// `open_url` = APP_BASE_URL when it is set and is an http(s) address, else http://localhost:<SPECTRAVO_PORT or PORT or 3000>; then `/compose/<uuid>` or `/`.
// A link carries a post id (a UUID) and nothing else: no token, no query string, no fragment, nothing from a request. Opening it needs the owner's sign-in.
// Pure: the environment comes in as an argument (handler.ts is the one place that passes `process.env`).
import { configuredHost } from "@/lib/host-allow";

type Env = Record<string, string | undefined>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const portOf = (v: string | undefined): string | null => {
  const t = v?.trim();
  return t && /^[1-9][0-9]{0,4}$/.test(t) && Number(t) <= 65535 ? t : null;
};

/** The base address without a trailing slash and without anything but scheme, host, port and (if the owner wrote one) a path. */
export function appBaseUrl(env: Env): string {
  if (configuredHost(env.APP_BASE_URL)) {
    const u = new URL(env.APP_BASE_URL!.trim());
    return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, "")}`;
  }
  return `http://localhost:${portOf(env.SPECTRAVO_PORT) ?? portOf(env.PORT) ?? "3000"}`;
}

/** The link to ONE draft in the composer. Throws on a value that is not a UUID: a link is never built from free text. */
export function composeUrl(base: string, postId: string): string {
  if (!UUID.test(postId)) throw new Error("composeUrl: not a post id");
  return `${base}/compose/${postId.toLowerCase()}`;
}

/** The link to the Posts list (the app's home). */
export const homeUrl = (base: string): string => `${base}/`;
