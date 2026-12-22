import { describe, expect, it } from "vitest";
import { capabilitiesOf } from "@/providers/capabilities";
import { getProvider } from "@/providers";
import { blueskyProvider } from "@/providers/bluesky";
import type { Provider } from "@/providers/types";

// Test 74 (design A6): a provider that says nothing is "human-only" (no lookup at all), so a missing or mistyped field can never bring
// back an every-round paid read. Bluesky is "free" through the helper's own table while its files keep zero changed lines.
const silent = { platform: "somewhere" } as Pick<Provider, "platform" | "capabilities">;

describe("test 74: capabilitiesOf", () => {
  it("a provider that declares nothing gets the cautious defaults", () => {
    expect(capabilitiesOf(silent)).toEqual({
      idempotency: "none",
      refresh: "none",
      pausesOnExpiry: false,
      autoResendAfterAbsent: false,
      lookupPolicy: "human-only",
      humanCheckAfterMs: 3_600_000,
    });
    expect(capabilitiesOf(null).lookupPolicy).toBe("human-only");
    expect(capabilitiesOf(undefined).autoResendAfterAbsent).toBe(false);
  });

  it("Bluesky is 'free' (every-round lookup), a client key, session refresh, fails loudly on expiry: exactly what M3 approved", () => {
    expect(capabilitiesOf(blueskyProvider)).toEqual({
      idempotency: "client-key",
      refresh: "session",
      pausesOnExpiry: false,
      notFoundGraceMs: 120_000,
      humanCheckAfterMs: 3_600_000,
      autoResendAfterAbsent: true,
      lookupPolicy: "free",
    });
    // and Bluesky's own file declares none of it (the table lives in the helper)
    expect(blueskyProvider.capabilities).toBeUndefined();
    expect(blueskyProvider.oauth).toBeUndefined();
  });

  it.each([
    ["undefined", undefined],
    ["a typo", "paid_scheduled"],
    ["wrong case", "Free"],
    ["a number", 3],
    ["null", null],
    ["an empty string", ""],
  ])("a mistyped lookupPolicy (%s) is ignored: it never becomes 'free'", (_n, bad) => {
    const p = { platform: "somewhere", capabilities: { lookupPolicy: bad } } as unknown as Pick<Provider, "platform" | "capabilities">;
    expect(capabilitiesOf(p).lookupPolicy).toBe("human-only");
  });

  it("a provider can only say well-formed things; the rest falls back", () => {
    const p = {
      platform: "somewhere",
      capabilities: { lookupPolicy: "paid-scheduled", pausesOnExpiry: "yes", humanCheckAfterMs: -5, lookupScheduleMs: [60_000, "soon"], refresh: "rotating" },
    } as unknown as Pick<Provider, "platform" | "capabilities">;
    const c = capabilitiesOf(p);
    expect(c.lookupPolicy).toBe("paid-scheduled");
    expect(c.refresh).toBe("rotating");
    expect(c.pausesOnExpiry).toBe(false);
    expect(c.humanCheckAfterMs).toBe(3_600_000);
    expect(c.lookupScheduleMs).toBeUndefined();
  });

  it("every registered provider except Bluesky declares its own lookupPolicy (none is registered yet; A2 and B1 add theirs)", () => {
    for (const platform of ["bluesky", "x", "linkedin", "threads"]) {
      const p = getProvider(platform);
      if (!p || p.platform === "bluesky") continue;
      expect(p.capabilities?.lookupPolicy, `${platform} must declare lookupPolicy`).toBeTruthy();
    }
    expect(getProvider("bluesky")).toBe(blueskyProvider);
  });
});
