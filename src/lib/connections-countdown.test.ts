// M5a A4: the login countdown (design 5a). Amber from 7 days left, red from 1 day left (day 59 of 60), "ended" when the date has passed or the
// login is not active. The number on screen is whole days rounded UP, so "amber at 7 days" and the sentence "ends in 7 days" always agree.
import { describe, expect, it } from "vitest";
import { AMBER_FROM_DAYS_LEFT, COUNTDOWN_PLATFORMS, RED_FROM_DAYS_LEFT, daysWord, endDateText, endsInText, loginCountdown } from "./connections-countdown";

const NOW = new Date("2026-12-22T10:00:00Z");
const inDays = (d: number, extraMs = 0) => new Date(NOW.getTime() + d * 86_400_000 + extraMs);
const cd = (hardExpiresAt: Date | null, status = "active") => loginCountdown({ status, hardExpiresAt, now: NOW });

describe("loginCountdown: the colour and the number", () => {
  it("60 days left (a fresh login) is plain, 8 days is plain, exactly 7 days is amber", () => {
    expect(cd(inDays(60))).toMatchObject({ kind: "ok", daysLeft: 60 });
    expect(cd(inDays(8))).toMatchObject({ kind: "ok", daysLeft: 8 });
    expect(cd(inDays(7))).toMatchObject({ kind: "amber", daysLeft: 7 });
  });
  it("a little over 7 days is still plain (it would say 8 days), a little under is amber and says 7 days", () => {
    expect(cd(inDays(7, 60_000))).toMatchObject({ kind: "ok", daysLeft: 8 });
    expect(cd(inDays(7, -60_000))).toMatchObject({ kind: "amber", daysLeft: 7 });
  });
  it("2 days is amber; exactly 1 day, and anything under a day, is red", () => {
    expect(cd(inDays(2))).toMatchObject({ kind: "amber", daysLeft: 2 });
    expect(cd(inDays(1))).toMatchObject({ kind: "red", daysLeft: 1 });
    expect(cd(inDays(0, 3_600_000))).toMatchObject({ kind: "red", daysLeft: 1 });
    expect(cd(inDays(1, 60_000))).toMatchObject({ kind: "amber", daysLeft: 2 });
  });
  it("the two limits are the design's: 7 and 1 (day 53 and day 59 of 60)", () => {
    expect(AMBER_FROM_DAYS_LEFT).toBe(7);
    expect(RED_FROM_DAYS_LEFT).toBe(1);
  });
  it("the end date passed (even if the health job has not flipped the row yet), or the login is not active: ended", () => {
    expect(cd(inDays(0))).toEqual({ kind: "ended", ends: inDays(0) });
    expect(cd(inDays(-3))).toMatchObject({ kind: "ended" });
    expect(cd(inDays(40), "expired")).toMatchObject({ kind: "ended" });
    expect(cd(inDays(40), "revoked")).toMatchObject({ kind: "ended" });
    expect(cd(null, "expired")).toEqual({ kind: "ended", ends: null });
  });
  it("an active login with no stored end date is 'no_date': never an invented number", () => {
    expect(cd(null)).toEqual({ kind: "no_date" });
    expect(cd(new Date("not a date"))).toEqual({ kind: "no_date" });
  });
  it("only LinkedIn has a countdown (Bluesky renews itself; X has a refresh token)", () => {
    expect([...COUNTDOWN_PLATFORMS]).toEqual(["linkedin"]);
  });
});

describe("the words", () => {
  it("'1 day', '2 days'", () => {
    expect(daysWord(1)).toBe("1 day");
    expect(daysWord(41)).toBe("41 days");
  });
  it("the date is in the person's zone with the zone NAMED: India says IST", () => {
    const ends = new Date("2027-02-01T08:50:00Z"); // 14:20 in India
    expect(endDateText(ends, "Asia/Kolkata")).toBe("Mon, 1 Feb 2027, 14:20 IST");
    expect(endDateText(ends, "Asia/Calcutta")).toBe("Mon, 1 Feb 2027, 14:20 IST");
    expect(endDateText(ends, "UTC")).toBe("Mon, 1 Feb 2027, 08:50 UTC");
  });
  it("another zone is named too (never a bare time); a bad zone falls back to UTC", () => {
    const ends = new Date("2027-02-01T08:50:00Z");
    expect(endDateText(ends, "America/New_York")).toMatch(/^Mon, 1 Feb 2027, 03:50 (EST|GMT-5)$/);
    expect(endDateText(ends, "not/azone")).toBe("Mon, 1 Feb 2027, 08:50 UTC");
  });
  it("'Login ends in 41 days (Mon, 1 Feb 2027, 14:20 IST)'", () => {
    const ends = new Date("2027-02-01T08:50:00Z");
    expect(endsInText({ daysLeft: 41, ends }, "Asia/Kolkata")).toBe("Login ends in 41 days (Mon, 1 Feb 2027, 14:20 IST)");
    expect(endsInText({ daysLeft: 1, ends }, "Asia/Kolkata")).toBe("Login ends in 1 day (Mon, 1 Feb 2027, 14:20 IST)");
  });
});
