import { describe, expect, it } from "vitest";
import { SCHEDULE_MESSAGES, messageFor } from "@/lib/schedule-messages";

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
