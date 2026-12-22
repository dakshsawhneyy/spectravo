// S-174 L5 (Skeptic S-170, read only): the green "Sending it again now. This is a new try that you started." banner stays above the card after the new try
// has settled, because the page keeps the ?m= code in the address while it refreshes itself. It must go once the new try is no longer on its way.
// Unit: the rule (src/lib/post-banner.ts). The Postgres + page test is src/lib/l5-banner.int.test.ts.
import { describe, expect, it } from "vitest";
import { bannerStillTrue } from "@/lib/post-banner";

const li = (state: string) => ({ platform: "linkedin", state });
const bs = (state: string) => ({ platform: "bluesky", state });

describe("L5: 'Sending it again now' only while the new try is on its way", () => {
  it("true while the new try is queued, in flight, or waiting for a retry", () => {
    for (const s of ["queued", "scheduled", "publishing", "retrying"]) expect(bannerStillTrue("checked_again", [li(s)], "linkedin"), s).toBe(true);
  });
  it("gone once it settled, whichever way: lost again, live, failed, paused, missed, cancelled", () => {
    for (const s of ["unknown", "live", "failed", "paused", "missed", "cancelled", "other"]) expect(bannerStillTrue("checked_again", [li(s)], "linkedin"), s).toBe(false);
  });
  it("about the tab that was clicked: another tab of the post that is still scheduled does not keep it alive", () => {
    expect(bannerStillTrue("checked_again", [li("unknown"), bs("scheduled")], "linkedin")).toBe(false);
    expect(bannerStillTrue("checked_again", [li("queued"), bs("failed")], "linkedin")).toBe(true);
    // no platform in the address (an older link): any tab that is still on its way
    expect(bannerStillTrue("checked_again", [li("unknown"), bs("scheduled")])).toBe(true);
    expect(bannerStillTrue("checked_again", [li("unknown"), bs("live")])).toBe(false);
    // a platform that is not on this post: the page's best reading is all tabs
    expect(bannerStillTrue("checked_again", [li("queued")], "threads")).toBe(true);
  });
  it("every other code is exactly what the page did before", () => {
    expect(bannerStillTrue(undefined, [li("failed")])).toBe(true);
    for (const m of ["checked_live", "checked_live_no_link", "checked_edit", "check_edited", "check_too_early", "check_changed", "already_sending", "rescheduled"]) expect(bannerStillTrue(m, [li("failed")]), m).toBe(true);
    expect(bannerStillTrue("scheduled", [bs("missed")])).toBe(false);
    expect(bannerStillTrue("scheduled", [bs("queued")])).toBe(true);
    expect(bannerStillTrue("scheduled_now", [bs("live")])).toBe(true);
    expect(bannerStillTrue("cancelled", [bs("scheduled")])).toBe(false);
    expect(bannerStillTrue("cancelled", [bs("cancelled")])).toBe(true);
  });
});
