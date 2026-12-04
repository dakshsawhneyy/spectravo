// The status demo. Every word in the status box comes from the app's own code, not from this file:
//   ../src/lib/status.ts            -> describeVariant(): the label + explanation for each state
//   ../src/providers/bluesky-errors.ts -> the plain-language Bluesky error texts
//   ../src/lib/retry-policy.ts      -> how many tries a post gets
// It runs at build time (this is a server component), so the page is plain static HTML and the
// wording can never drift from what the app really shows.
import { describeVariant, type VariantView } from "@/lib/status";
import { explainRateLimited, explainRefusal } from "@/providers/bluesky-errors";
import { MAX_ATTEMPTS } from "@/lib/retry-policy";
import { StatusSwitcher, type DemoState } from "./status-switcher";
import { repoFile } from "~/lib/site";

const ZONE = "Asia/Kolkata";
const NOW = new Date("2026-12-04T15:00:00Z"); // fixed, so the build is reproducible
const DUE = new Date("2026-12-04T16:30:00Z"); // 22:00 in India
const GRACE_MINUTES = 15; // the app's default (MISSED_GRACE_MINUTES)

const common = { scheduledTimezone: ZONE, maxAttempts: MAX_ATTEMPTS, graceMinutes: GRACE_MINUTES, now: NOW };

const CASES: { key: string; tab: string; actions: string[]; view: VariantView }[] = [
  { key: "scheduled", tab: "Scheduled", actions: ["Cancel this post", "Move it"], view: { ...common, status: "scheduled", externalUrl: null, attempt: null, scheduledAt: DUE } },
  {
    key: "retrying",
    tab: "Retrying",
    actions: ["Cancel this post", "Move it"],
    view: { ...common, status: "scheduled", externalUrl: null, scheduledAt: DUE, retryAt: new Date("2026-12-04T16:35:00Z"), attemptCount: 1, attempt: { status: "failed", errorMessage: explainRateLimited() } },
  },
  { key: "unknown", tab: "Not sure yet", actions: [], view: { ...common, status: "publishing", externalUrl: null, attempt: { status: "unknown", errorMessage: null } } },
  { key: "live", tab: "Live", actions: [], view: { ...common, status: "published", externalUrl: "#", attempt: { status: "succeeded", errorMessage: null } } },
  {
    key: "failed",
    tab: "Failed",
    actions: ["Post it now", "Schedule it again"],
    view: { ...common, status: "failed", externalUrl: null, attemptCount: 1, attempt: { status: "failed", errorMessage: explainRefusal(401, "InvalidToken", "") } },
  },
  { key: "missed", tab: "Missed", actions: ["Post it now", "Schedule it again"], view: { ...common, status: "missed", externalUrl: null, attempt: null, scheduledAt: DUE } },
];

export function StatusDemo() {
  const states: DemoState[] = CASES.map((c) => {
    const s = describeVariant(c.view);
    return { key: c.key, tab: c.tab, tone: s.state, label: s.label, detail: s.detail, hasLink: Boolean(s.link), actions: c.actions };
  });

  return (
    <section id="status" className="scroll-mt-20 py-20 sm:py-24">
      <div className="wrap grid gap-10 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] lg:gap-16">
        <div className="lg:sticky lg:top-28 lg:self-start">
          <p className="eyebrow">The part other tools hide</p>
          <h2 className="h2 mt-4">Every post tells you where it is.</h2>
          <p className="lead mt-5">
            Scheduled, live, failed, or &ldquo;not sure yet&rdquo;. Spectravo never guesses, and it never stays quiet.
            If it isn&apos;t sure a post went out, it says so and checks, instead of sending it again.
          </p>
          <p className="mt-5 text-[14px] leading-relaxed text-muted">
            Try the tabs. This isn&apos;t a mockup: the words come from the same code the app runs (
            <a className="link" href={repoFile("src/lib/status.ts")} target="_blank" rel="noopener noreferrer">
              status.ts
            </a>
            ,{" "}
            <a className="link" href={repoFile("src/providers/bluesky-errors.ts")} target="_blank" rel="noopener noreferrer">
              bluesky-errors.ts
            </a>
            ). If the app&apos;s wording changes, this page changes with it.
          </p>
          <p className="mt-5 text-[14px] leading-relaxed text-muted">
            You can also get a ping on Discord or your phone (via ntfy) when a post goes live, or when something goes wrong.
          </p>
        </div>
        <StatusSwitcher states={states} />
      </div>
    </section>
  );
}
