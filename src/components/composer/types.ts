import type { WireDraft } from "@/lib/autosave";
import type { PlatformId } from "@/platforms/rules/common";
import type { When } from "./picker";

/** The review box before Schedule / Post now: what was saved, and when. */
export type Review = { kind: "now" | "later"; saved: WireDraft; when: When | null };

export type ComposerInit = {
  who: { name: string; initials: string };
  /** The account's saved time zone (used until the browser's own zone is known). */
  defaultTimeZone: string;
  /** Per platform: the account label and whether its login works, or null when nothing is connected. */
  connections: Record<PlatformId, { label: string; active: boolean } | null>;
  draft: WireDraft | null;
  /** The "how this works" strip: shown until the user dismisses it (a cookie, read on the server so the page is drawn right the first time). */
  showHowTo: boolean;
  /** The user came back from the connect screen (?c=connected). */
  justConnected: boolean;
};
