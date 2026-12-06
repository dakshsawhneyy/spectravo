import { describe, expect, it } from "vitest";
import { SCHEDULE_MESSAGES, messageFor, platformsFromParam, withPlatforms } from "@/lib/schedule-messages";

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
