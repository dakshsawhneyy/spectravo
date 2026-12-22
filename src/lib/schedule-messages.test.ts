import { describe, expect, it } from "vitest";
import { SCHEDULE_MESSAGES, bannerTabOf, messageFor, platformsFromParam, withPlatforms } from "@/lib/schedule-messages";

describe("messageFor: codes from the URL", () => {
  it("answers for real codes", () => {
    expect(messageFor(SCHEDULE_MESSAGES, "cancelled")).toBe(SCHEDULE_MESSAGES.cancelled);
  });
  it("shows nothing for inherited object keys (?m=constructor must not make an empty alert box)", () => {
    for (const code of ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf", "isPrototypeOf"]) {
      // the bug being fixed: the plain lookup is truthy for these
      expect(Boolean((SCHEDULE_MESSAGES as Record<string, unknown>)[code])).toBe(true);
      expect(messageFor(SCHEDULE_MESSAGES, code)).toBeUndefined();
    }
  });
  it("shows nothing for unknown or missing codes", () => {
    expect(messageFor(SCHEDULE_MESSAGES, "nope")).toBeUndefined();
    expect(messageFor(SCHEDULE_MESSAGES, "")).toBeUndefined();
    expect(messageFor(SCHEDULE_MESSAGES, undefined)).toBeUndefined();
  });
});

describe("platform names travel in the URL as a closed list (M4 S3a)", () => {
  it("keeps only known platform ids, once each; anything typed into the URL is dropped", () => {
    expect(platformsFromParam("bluesky,x")).toEqual(["bluesky", "x"]);
    expect(platformsFromParam("x, x ,bluesky")).toEqual(["x", "bluesky"]);
    expect(platformsFromParam("<script>alert(1)</script>,constructor,__proto__,linkedin")).toEqual(["linkedin"]);
    expect(platformsFromParam("")).toEqual([]);
    expect(platformsFromParam(undefined)).toEqual([]);
  });
  it("names the platforms after the fixed sentence, and adds nothing when there are none", () => {
    expect(withPlatforms("Nothing was scheduled.", ["x", "bluesky"])).toBe("Nothing was scheduled. Platform: X, Bluesky.");
    expect(withPlatforms("Nothing was scheduled.", [])).toBe("Nothing was scheduled.");
  });
  it("every refusal code the scheduling function can return has a fixed sentence", () => {
    for (const code of ["empty", "over_limit", "nothing_to_schedule", "already_scheduled", "state_changed", "text_changed", "text_differs", "frozen", "connection_inactive", "unavailable", "bad_request", "not_found", "already_live", "already_sending"]) {
      expect(messageFor(SCHEDULE_MESSAGES, code), code).toBeTruthy();
    }
  });
});

// S-161 F1: the post page's already_sending banner reads the tabs: a stuck `unknown` tab (human-only platform) is "not sure", a tab really in flight is "being sent".
describe("S-161 F1: bannerTabOf", () => {
  const tab = (platform: string, status: string, attemptStatus: string | null, connected = true) => ({ platform, status, attemptStatus, connected });
  it("a stuck LinkedIn tab alone: stuck, and the sentence is the true one", () => {
    const b = bannerTabOf([tab("linkedin", "publishing", "unknown")]);
    expect(b).toEqual({ platform: "linkedin", stuckUnknown: true });
    expect(messageFor(SCHEDULE_MESSAGES, "already_sending", b.platform, b.stuckUnknown)).toContain("Spectravo is not sure whether this went out");
  });
  it("a LinkedIn tab still 'started', or Bluesky 'unknown': not stuck, the old sentence", () => {
    expect(bannerTabOf([tab("linkedin", "publishing", "started")])).toEqual({ platform: "linkedin", stuckUnknown: false });
    expect(bannerTabOf([tab("bluesky", "publishing", "unknown")])).toEqual({ platform: "bluesky", stuckUnknown: false });
  });
  it("a stuck tab next to a tab that really is in flight: the in-flight one is named (so 'being sent' is true)", () => {
    expect(bannerTabOf([tab("linkedin", "publishing", "unknown"), tab("bluesky", "publishing", "started")])).toEqual({ platform: "bluesky", stuckUnknown: false });
  });
  it("no publishing tab: the first connected tab, never stuck (as before)", () => {
    expect(bannerTabOf([tab("x", "draft", null, false), tab("linkedin", "scheduled", "unknown")])).toEqual({ platform: "linkedin", stuckUnknown: false });
    expect(bannerTabOf([])).toEqual({ platform: undefined, stuckUnknown: false });
  });
});
