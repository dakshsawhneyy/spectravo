// Does this platform have NO automatic way to find out whether a post went out? (S-159 F1)
//
// A provider whose lookupPolicy is "human-only" (LinkedIn: it refuses to let us read posts back) can never settle an `unknown` attempt by
// itself: nobody looks, nothing refreshes, a person has to open the platform. The shared sentences "we are checking" and "this page
// updates by itself" are TRUE for Bluesky (the resolver looks it up every round) and FALSE for such a provider, so every place that
// writes one asks THIS function and says the true thing instead. One function, so the answer cannot differ between the post page,
// /week, the alerts and the worker.
//
// The answer comes from capabilitiesOf(), the same table the worker reads, so a provider that says nothing is human-only (the cautious
// default). `providerFor` is injectable for the worker's tests, like everywhere else.
import { getProvider } from "@/providers";
import { capabilitiesOf } from "@/providers/capabilities";
import { UNKNOWN_ESCALATE_AFTER_MS } from "@/lib/schedule-policy";
import type { Provider } from "@/providers/types";

export function isHumanOnly(platform: string, providerFor: (platform: string) => Provider | null = getProvider): boolean {
  return capabilitiesOf(providerFor(platform)).lookupPolicy === "human-only";
}

/**
 * S-161 F1: is this tab stuck in "nobody can tell whether it went out"? Its newest attempt is `unknown` AND nobody will ever look it up.
 * Only then are "it is being sent right now" / "this page will show whether it went out" FALSE. A human-only platform whose attempt is
 * still `started` really is being sent, and Bluesky's `unknown` is looked up by the resolver, so both keep the old sentences.
 */
export function isStuckUnknown(platform: string | null | undefined, newestAttemptStatus: string | null | undefined, providerFor?: (platform: string) => Provider | null): boolean {
  return newestAttemptStatus === "unknown" && !!platform && isHumanOnly(platform, providerFor);
}

/**
 * M5a A5: how long after an attempt turned `unknown` a person may be asked to look (and the buttons "Send again" / "Let me edit" open). The
 * provider says it (LinkedIn: 5 minutes, design 6b); one that says nothing gets the old 1-hour escalation, so the cautious default can never be
 * SHORTER than what the provider promised. One function: the worker's alert, the post page and the server-side refusal all read it.
 */
export function humanCheckAfterMsOf(platform: string, providerFor: (platform: string) => Provider | null = getProvider): number {
  return capabilitiesOf(providerFor(platform)).humanCheckAfterMs ?? UNKNOWN_ESCALATE_AFTER_MS;
}
