// Is the green/red ?m= banner of the post page still true? (S-174 L5; the rule was inline in the page.)
// The banner travels in the address and survives the page's own refresh, so it must go once the post has moved on: a green "Scheduled." above a
// "Missed" box would be a lie, and so would a green "Sending it again now." above a card that says LinkedIn did not confirm the new try.
// Pure: the page passes the state of each tab (describeVariant's `state`) and the platform the click was about (?pl=).
import type { ShownState } from "@/lib/status";

export type BannerTab = { platform: string | null; state: ShownState | string };

/** States in which a post is still on its way out (the resend of "Send again" has not settled yet). */
const ON_ITS_WAY: readonly string[] = ["scheduled", "queued", "retrying", "publishing"];

export function bannerStillTrue(m: string | undefined, tabs: readonly BannerTab[], clickedPlatform?: string): boolean {
  if (!m) return true;
  const states = tabs.map((t) => t.state);
  if (m.startsWith("scheduled")) return states.some((s) => ["scheduled", "queued", "retrying", "live", "publishing", "unknown"].includes(s));
  if (m === "cancelled") return states.includes("cancelled");
  if (m === "checked_again") {
    // "Sending it again now. This is a new try that you started." is true only while THAT new try is still on its way. Once it has settled (it went
    // out, failed, was lost again, paused, missed) the card below says what happened, and the green line would contradict it.
    const about = clickedPlatform && tabs.some((t) => t.platform === clickedPlatform) ? tabs.filter((t) => t.platform === clickedPlatform) : tabs;
    return about.some((t) => ON_ITS_WAY.includes(t.state));
  }
  return true;
}
