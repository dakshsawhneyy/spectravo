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
