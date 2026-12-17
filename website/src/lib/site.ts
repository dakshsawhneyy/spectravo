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

// What v0.1 (the self-hosted version) does today. The ONE list the page's status section reads: change it here when the
// software changes (S-147, 17 Dec 2026): Bluesky works; LinkedIn and X are in progress; Threads, Instagram and YouTube
// are not part of v0.1. "coming" = planned, not built.
export type Availability = "live" | "wip" | "coming" | "no";
export const AVAILABILITY_LABEL: Record<Availability, string> = { live: "Works today", wip: "In progress", coming: "Coming", no: "Not in v0.1" };
export const PLATFORMS: { id: "bluesky" | "linkedin" | "x" | "threads" | "instagram" | "youtube"; name: string; state: Availability }[] = [
  { id: "bluesky", name: "Bluesky", state: "live" },
  { id: "linkedin", name: "LinkedIn", state: "wip" },
  { id: "x", name: "X", state: "wip" },
  { id: "threads", name: "Threads", state: "no" },
  { id: "instagram", name: "Instagram", state: "no" },
  { id: "youtube", name: "YouTube", state: "no" },
];
/** Features that are not finished are listed as such, never as if they worked. */
export const FEATURES_STATUS: { name: string; detail: string; state: Availability }[] = [
  { name: "Scheduling, safe retries and failure alerts", detail: "For Bluesky, as shown on this page.", state: "live" },
  { name: "Write-once composer", detail: "Write one text, get an editable version for each platform. A platform with no connected account is copy-only; today only Bluesky posts for you. In the code on the main branch; not part of a release yet.", state: "wip" },
  { name: "Hosted version", detail: "The first release (v0.1) is self-hosted only. Not launched; the waitlist below measures interest.", state: "no" },
];

export const repoFile = (path: string) => `${REPO_URL}/blob/main/${path}`;

// ---- Hosted-version waitlist (Buttondown free plan, S-144 option C; S-147) ----
// The ONLY place the Buttondown username lives. It is public (it is part of any embed form's URL), so it is not a secret,
// but it is NOT set yet: Daksh has not created the account. While it still starts with "REPLACE_" (or PRIVACY_CONTACT is
// null, or PRIVACY_APPROVED is false), the form on the page is
// switched off (disabled fields, no action URL, a visible "not live" note) so nothing real can be submitted.
// To go live: replace the value with the real username (letters, digits, "-" or "_"), set PRIVACY_CONTACT, and set PRIVACY_APPROVED
// to true once Daksh has approved the privacy text; then rebuild and re-check the page.
export const BUTTONDOWN_USERNAME = "REPLACE_WITH_BUTTONDOWN_USERNAME";
if (!/^[A-Za-z0-9_-]+$/.test(BUTTONDOWN_USERNAME)) throw new Error("BUTTONDOWN_USERNAME may only contain letters, digits, '-' and '_'");
/** Buttondown's embed-subscribe endpoint: a plain HTML form POST (their docs say do not use fetch). */
export const WAITLIST_ACTION = `https://buttondown.com/api/emails/embed-subscribe/${BUTTONDOWN_USERNAME}`;
/** Contact address for the privacy notice (deletion requests). Daksh has not chosen one yet, so the page shows it as a gap. */
export const PRIVACY_CONTACT: string | null = null;
/** Daksh has read and approved the privacy notice (src/components/waitlist-privacy.tsx). Set to true ONLY then: it removes every DRAFT label. */
export const PRIVACY_APPROVED = false;
/** The form only goes live when ALL are set: a real username, a contact address for deletion requests, and the approved privacy text. */
export const WAITLIST_LIVE = !BUTTONDOWN_USERNAME.startsWith("REPLACE_") && PRIVACY_CONTACT !== null && PRIVACY_APPROVED;
