import { describe, expect, it } from "vitest";
import { monthSinceLabel, monthStartUtc, notConfirmedYet, xSpendTile, type Appointment } from "./x-spend-lines";

describe("the monthly X tile (design 7b)", () => {
  it("says 'estimate', the sum, the post count and the link count", () => {
    const t = xSpendTile({ posts: 12, withLinks: 2, microUsd: 430_000, sinceLabel: "1 Dec" });
    expect(t.headline).toBe("X this month (estimate): posts $0.43 for 12 posts, 2 with links.");
  });
  it("singular and zero cases read naturally", () => {
    expect(xSpendTile({ posts: 1, withLinks: 1, microUsd: 200_000, sinceLabel: "1 Dec" }).headline).toBe("X this month (estimate): posts $0.20 for 1 post, 1 with a link.");
    expect(xSpendTile({ posts: 3, withLinks: 0, microUsd: 45_000, sinceLabel: "1 Dec" }).headline).toBe("X this month (estimate): posts $0.045 for 3 posts.");
    expect(xSpendTile({ posts: 0, withLinks: 0, microUsd: 0, sinceLabel: "1 Dec" }).headline).toBe("X this month (estimate): posts $0.00 for 0 posts.");
  });
  it("states its limits itself: since 1 Dec (UTC), not the billing cycle; what is not counted; where the real number is", () => {
    const n = xSpendTile({ posts: 1, withLinks: 0, microUsd: 15_000, sinceLabel: "1 Dec" }).notes.join(" ");
    expect(n).toContain("since 1 Dec (UTC)");
    expect(n).toContain("billing cycle may start on another day");
    expect(n).toContain("failed or were never confirmed");
    expect(n).toContain("Usage page");
    expect(n).not.toMatch(/\bexact/i);
  });
  it("the month starts at 00:00 UTC on the 1st", () => {
    expect(monthStartUtc(new Date("2026-12-17T23:59:59Z")).toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(monthStartUtc(new Date("2027-01-01T00:00:00Z")).toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(monthSinceLabel(new Date("2026-12-17T00:00:00Z"))).toBe("1 Dec");
  });
});

describe("the 'Not confirmed yet' chip (design 6a)", () => {
  const t = (d: Date) => d.toISOString().slice(11, 16);
  const at = (hhmm: string) => new Date(`2026-12-17T${hhmm}:00Z`);
  const base = { sentAt: at("21:14"), time: t };

  it("the design's own example: one look done, one ahead, one spare", () => {
    const appts: Appointment[] = [
      { at: at("21:16"), done: true, result: "nothing" },
      { at: at("21:44"), done: false },
      { at: at("05:14"), done: false, spare: true },
    ];
    const r = notConfirmedYet({ ...base, appointments: appts, now: at("21:20") });
    expect(r.chip).toBe("Not confirmed yet");
    expect(r.detail).toBe("X did not confirm this post (sent 21:14). It may be live or not. Spectravo looked at 21:16 (X showed nothing) and will look again at 21:44 (and, only if a check fails, at 05:14). You can check x.com yourself any time.");
    expect(r.humanCheckOpen).toBe(false);
  });
  it("before the first look it says it will look; after all looks it says no more are planned", () => {
    expect(notConfirmedYet({ ...base, appointments: [{ at: at("21:16"), done: false }], now: at("21:15") }).detail).toContain("Spectravo will look at 21:16.");
    expect(notConfirmedYet({ ...base, appointments: [{ at: at("21:16"), done: true, result: "failed" }], now: at("23:00") }).detail).toContain("Spectravo looked at 21:16 (the check did not work). ");
    expect(notConfirmedYet({ ...base, appointments: [], now: at("21:30") }).detail).toContain("Spectravo has no more checks planned.");
  });
  it("the human check opens at minute 15, not before", () => {
    expect(notConfirmedYet({ ...base, appointments: [], now: at("21:28") }).humanCheckOpen).toBe(false);
    expect(notConfirmedYet({ ...base, appointments: [], now: at("21:29") }).humanCheckOpen).toBe(true);
  });
  it("never uses failure or success wording: not 'Failed', 'Posted', 'Missed', 'live' as a claim", () => {
    for (const result of ["nothing", "found", "failed", "full"] as const) {
      const r = notConfirmedYet({ ...base, appointments: [{ at: at("21:16"), done: true, result }], now: at("22:00") });
      expect(r.chip).toBe("Not confirmed yet");
      expect(r.detail).not.toMatch(/\b(Failed|Posted|Missed)\b/);
    }
  });
});
