// LinkedIn settings that can change without a code change: ONE place for the API version, and the default for who sees a post.
//
// The version header is sent on every /rest/ call (design 4b step 5, test 30). A0 ran with 202611. LinkedIn retires each version about a year
// after it ships, so the value must be easy to change and must never be a typo that is sent anyway: a malformed LINKEDIN_API_VERSION is
// REFUSED before anything is sent (a plain message, nothing posted), and an unset one means the default.
import type { PostVisibility } from "./types";

/** The Linkedin-Version A0 verified (18 Dec 2026). The one constant: change it here, or set LINKEDIN_API_VERSION in .env. */
export const LINKEDIN_API_VERSION_DEFAULT = "202611";

/** YYYYMM, month 01-12. LinkedIn's own format. */
const VERSION_SHAPE = /^20\d{2}(0[1-9]|1[0-2])$/;

export type VersionResult = { ok: true; version: string } | { ok: false };

export function linkedinApiVersion(env: Record<string, string | undefined> = process.env): VersionResult {
  const raw = env.LINKEDIN_API_VERSION;
  if (raw === undefined || raw.trim() === "") return { ok: true, version: LINKEDIN_API_VERSION_DEFAULT };
  const v = raw.trim();
  return VERSION_SHAPE.test(v) ? { ok: true, version: v } : { ok: false };
}

/** What a scheduler normally posts. There is no setting for it in the product, and no text may promise anything else (A0 facts, F35). */
export const DEFAULT_VISIBILITY: PostVisibility = "PUBLIC";

export const VISIBILITIES: readonly PostVisibility[] = ["PUBLIC", "CONNECTIONS"];
export const isVisibility = (v: unknown): v is PostVisibility => v === "PUBLIC" || v === "CONNECTIONS";

/** After this long without an answer the person is asked to look (design 6b; the same 5 minutes unlock "Send again", slice A5). */
export const LINKEDIN_HUMAN_CHECK_AFTER_MS = 300_000;
