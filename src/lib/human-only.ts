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
import type { Provider } from "@/providers/types";

export function isHumanOnly(platform: string, providerFor: (platform: string) => Provider | null = getProvider): boolean {
  return capabilitiesOf(providerFor(platform)).lookupPolicy === "human-only";
}
