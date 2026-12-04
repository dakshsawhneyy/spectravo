// Post states rendered with the app's REAL wording code (runs at build time only).
//   ../src/lib/status.ts               describeVariant(): label + explanation per state
//   ../src/providers/bluesky-errors.ts the plain-language Bluesky error texts
//   ../src/lib/retry-policy.ts         how many tries a post gets
import { describeVariant, type VariantView } from "@/lib/status";
import { explainRateLimited, explainRefusal } from "@/providers/bluesky-errors";
import { MAX_ATTEMPTS, RETRY_DELAYS_MS } from "@/lib/retry-policy";
import type { CritterKind } from "~/components/critter";

const ZONE = "Asia/Kolkata";
const NOW = new Date("2026-12-04T15:00:00Z"); // fixed, so the build is reproducible
const DUE = new Date("2026-12-04T16:30:00Z"); // 22:00 in India
const GRACE_MINUTES = 15; // the app's default (MISSED_GRACE_MINUTES)
const common = { scheduledTimezone: ZONE, maxAttempts: MAX_ATTEMPTS, graceMinutes: GRACE_MINUTES, now: NOW };

export type DemoState = {
  key: string;
  tab: string;
  critter: CritterKind;
  tone: string;
  label: string;
  detail: string;
  /** First sentence of `detail`, for small tooltips. */
  short: string;
  hasLink: boolean;
  /** Buttons the real post page shows in this state (src/app/posts/[id]/page.tsx). */
  actions: string[];
};

const CASES: { key: string; tab: string; critter: CritterKind; actions: string[]; view: VariantView }[] = [
  { key: "scheduled", tab: "Scheduled", critter: "scheduled", actions: ["Cancel this post", "Move it"], view: { ...common, status: "scheduled", externalUrl: null, attempt: null, scheduledAt: DUE } },
  {
    key: "retrying",
    tab: "Retrying",
    critter: "retrying",
    actions: ["Cancel this post", "Move it"],
    view: { ...common, status: "scheduled", externalUrl: null, scheduledAt: DUE, retryAt: new Date(DUE.getTime() + RETRY_DELAYS_MS[0]), attemptCount: 1, attempt: { status: "failed", errorMessage: explainRateLimited() } },
  },
  { key: "unknown", tab: "Not sure yet", critter: "unsure", actions: [], view: { ...common, status: "publishing", externalUrl: null, attempt: { status: "unknown", errorMessage: null } } },
  { key: "live", tab: "Live", critter: "live", actions: [], view: { ...common, status: "published", externalUrl: "#", attempt: { status: "succeeded", errorMessage: null } } },
  {
    key: "failed",
    tab: "Failed",
    critter: "failed",
    actions: ["Post it now", "Schedule it"],
    view: { ...common, status: "failed", externalUrl: null, attemptCount: 1, attempt: { status: "failed", errorMessage: explainRefusal(401, "InvalidToken", "") } },
  },
];

const firstSentence = (s: string) => {
  const t = s.trim();
  const m = t.match(/^.*?[.!?](\s|$)/);
  return (m ? m[0] : t).trim();
};

export function demoStates(): DemoState[] {
  return CASES.map((c) => {
    const s = describeVariant(c.view);
    return { key: c.key, tab: c.tab, critter: c.critter, tone: s.state, label: s.label, detail: s.detail.trim(), short: firstSentence(s.detail), hasLink: Boolean(s.link), actions: c.actions };
  });
}

/** The real plain-language error a user sees when Bluesky rejects a saved login. */
export { MAX_ATTEMPTS };
export const REAL_LOGIN_ERROR = explainRefusal(401, "InvalidToken", "");
