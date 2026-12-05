// Where the site is served from. ONE place, read at build time:
//   SITE_BASE_PATH  "" (default: served at the root, e.g. a custom domain) or "/spectravo" (GitHub Pages project site).
//   SITE_ORIGIN     scheme + host only, no path. Default is the GitHub Pages host; set it when a domain is added.
// Everything that needs a URL (assets, canonical, Open Graph) is built from these two values.
function normaliseBasePath(raw: string | undefined): string {
  const v = (raw ?? "").trim().replace(/^\/+|\/+$/g, "");
  if (!v) return "";
  if (!/^[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*$/.test(v)) throw new Error(`SITE_BASE_PATH "${raw}" is not a plain path like /spectravo`);
  return `/${v}`;
}
function normaliseOrigin(raw: string | undefined): string {
  const v = (raw ?? "https://dakshsawhneyy.github.io").trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^/]+$/.test(v)) throw new Error(`SITE_ORIGIN "${raw}" must be scheme + host only, like https://example.com`);
  return v;
}
export const BASE_PATH = normaliseBasePath(process.env.SITE_BASE_PATH);
export const SITE_ORIGIN = normaliseOrigin(process.env.SITE_ORIGIN);
/** Absolute URL of the site's front page (always ends with "/"). */
export const SITE_URL = `${SITE_ORIGIN}${BASE_PATH}/`;
/** Prefix a root-relative path ("/art/x.webp") with the base path. Use for anything Next does not prefix itself (<img src>, CSS url()). */
export const withBase = (path: string) => `${BASE_PATH}${path.startsWith("/") ? path : `/${path}`}`;

// Facts the page links to. Only real, public URLs.
export const REPO_URL = "https://github.com/dakshsawhneyy/spectravo";
export const BLUESKY_PROFILE = "https://bsky.app/profile/dakshsawhney.bsky.social";
/** The first post ever published through Spectravo (3 Dec 2026), verified via Bluesky's public API. */
export const FIRST_POST_URL = "https://bsky.app/profile/dakshsawhney.bsky.social/post/3n3quzbxeekjt";
export const BUILD_START = "1 Dec 2026";

export type PlatformState = "live" | "wip";
export const PLATFORMS: { id: "bluesky" | "x" | "linkedin" | "threads"; name: string; state: PlatformState; note: string }[] = [
  { id: "bluesky", name: "Bluesky", state: "live", note: "Works today" },
  { id: "x", name: "X", state: "wip", note: "In progress" },
  { id: "linkedin", name: "LinkedIn", state: "wip", note: "In progress" },
  { id: "threads", name: "Threads", state: "wip", note: "In progress" },
];

export const repoFile = (path: string) => `${REPO_URL}/blob/main/${path}`;
