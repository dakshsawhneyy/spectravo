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
    expect(endsInText({ calendarDays: 41, ends }, "Asia/Kolkata")).toBe("Login ends in 41 days (Mon, 1 Feb 2027, 14:20 IST)");
    expect(endsInText({ calendarDays: 2, ends }, "Asia/Kolkata")).toBe("Login ends in 2 days (Mon, 1 Feb 2027, 14:20 IST)");
  });
  it("the last two days are 'today' and 'tomorrow', never '1 day' or '0 days'", () => {
    const ends = new Date("2027-02-01T08:50:00Z");
    expect(endsInText({ calendarDays: 1, ends }, "Asia/Kolkata")).toBe("Login ends tomorrow (Mon, 1 Feb 2027, 14:20 IST)");
    expect(endsInText({ calendarDays: 0, ends }, "Asia/Kolkata")).toBe("Login ends today (Mon, 1 Feb 2027, 14:20 IST)");
  });
});

// S-169 L2: the number of days must never contradict the date printed next to it. The colour still follows the exact time left (amber at 7 days,
// red at 1 day, to the millisecond); the WORDS follow the calendar in the person's zone: today / tomorrow / in N days, N = calendar days between
// today's date and the printed end date. One function (calendarDaysBetween) feeds the card, the banner and the connect page.
describe("L2: the day count and the printed date agree (calendar days in the person's zone)", () => {
  const sentence = (now: string, ends: string, zone: string) => {
    const c = loginCountdown({ status: "active", hardExpiresAt: new Date(ends), now: new Date(now), timeZone: zone });
    if (c.kind !== "ok" && c.kind !== "amber" && c.kind !== "red") throw new Error(`not a countdown: ${c.kind}`);
    return { text: endsInText(c, zone), kind: c.kind };
  };
  it("now Sun 31 Jan 10:00 IST, ends Mon 1 Feb 10:01 IST: 'tomorrow' (was '2 days' next to a date that is tomorrow)", () => {
    expect(sentence("2027-01-31T10:00:00+05:30", "2027-02-01T10:01:00+05:30", "Asia/Kolkata").text).toBe("Login ends tomorrow (Mon, 1 Feb 2027, 10:01 IST)");
  });
  it("now Sun 31 Jan 14:00 IST, ends 14:05 the same day: 'today' (was '1 day' for five minutes)", () => {
    expect(sentence("2027-01-31T14:00:00+05:30", "2027-01-31T14:05:00+05:30", "Asia/Kolkata")).toEqual({ text: "Login ends today (Sun, 31 Jan 2027, 14:05 IST)", kind: "red" });
  });
  it("across midnight: now 23:50, ends 00:10 the next morning (20 minutes) is 'tomorrow', because the date printed is tomorrow's", () => {
    expect(sentence("2027-01-31T23:50:00+05:30", "2027-02-01T00:10:00+05:30", "Asia/Kolkata").text).toBe("Login ends tomorrow (Mon, 1 Feb 2027, 00:10 IST)");
  });
  it("the same instant is a different calendar day in another zone: the zone decides (UTC says today, India says tomorrow)", () => {
    const now = "2027-01-31T20:00:00Z"; // 01:30 on 1 Feb in India
    expect(sentence(now, "2027-02-01T08:00:00Z", "UTC").text).toBe("Login ends tomorrow (Mon, 1 Feb 2027, 08:00 UTC)");
    expect(sentence(now, "2027-02-01T08:00:00Z", "Asia/Kolkata").text).toBe("Login ends today (Mon, 1 Feb 2027, 13:30 IST)");
  });
  it("the colours do not move: exactly 7 days is amber and says 'in 7 days'; 7 days and a minute is plain and says 'in 8 days' only when the DATE is 8 days away", () => {
    expect(sentence("2027-01-25T09:00:00+05:30", "2027-02-01T09:00:00+05:30", "Asia/Kolkata")).toEqual({ text: "Login ends in 7 days (Mon, 1 Feb 2027, 09:00 IST)", kind: "amber" });
    expect(sentence("2027-01-25T09:00:00+05:30", "2027-02-02T08:59:00+05:30", "Asia/Kolkata")).toEqual({ text: "Login ends in 8 days (Tue, 2 Feb 2027, 08:59 IST)", kind: "ok" });
    // a minute over 7 days, but the date is still 7 days away: plain colour, the date's own count
    expect(sentence("2027-01-25T00:01:00+05:30", "2027-02-01T23:59:00+05:30", "Asia/Kolkata")).toEqual({ text: "Login ends in 7 days (Mon, 1 Feb 2027, 23:59 IST)", kind: "ok" });
  });
  it("clocks changing (America/New_York, Sun 14 Mar 2027): a day with 23 hours in it is still one calendar day", () => {
    // 12:00 EST on Sat 13 Mar -> 12:00 EDT on Sun 14 Mar is only 23 hours: 'tomorrow', red (under a day left)
    expect(sentence("2027-03-13T12:00:00-05:00", "2027-03-14T12:00:00-04:00", "America/New_York")).toEqual({ text: "Login ends tomorrow (Sun, 14 Mar 2027, 12:00 GMT-4)", kind: "red" });
    // 7 days minus the lost hour: amber, and the date is 7 days away
    expect(sentence("2027-03-07T12:00:00-05:00", "2027-03-14T12:00:00-04:00", "America/New_York")).toEqual({ text: "Login ends in 7 days (Sun, 14 Mar 2027, 12:00 GMT-4)", kind: "amber" });
    // the autumn change (Sun 7 Nov 2027, a 25-hour day): 12:00 EDT Sat -> 12:00 EST Sun is 25 hours: amber, but only 'tomorrow'
    expect(sentence("2027-11-06T12:00:00-04:00", "2027-11-07T12:00:00-05:00", "America/New_York")).toEqual({ text: "Login ends tomorrow (Sun, 7 Nov 2027, 12:00 GMT-5)", kind: "amber" });
  });
  it("a half-hour clock change (Australia/Lord_Howe) and a plain half-hour zone (Asia/Kolkata) agree with the printed date too", () => {
    expect(sentence("2027-04-03T10:00:00+11:00", "2027-04-04T09:00:00+10:30", "Australia/Lord_Howe").text).toMatch(/^Login ends tomorrow \(Sun, 4 Apr 2027, 09:00 /);
  });
  it("a bad zone name falls back to UTC for the count and for the date (the same zone for both)", () => {
    expect(sentence("2027-01-31T10:00:00Z", "2027-02-01T10:01:00Z", "not/azone").text).toBe("Login ends tomorrow (Mon, 1 Feb 2027, 10:01 UTC)");
  });
  it("GRID: for 6 zones, many 'now' times across a day boundary and both clock changes, the number of days equals the difference between the printed dates", () => {
    const printedDay = (d: Date, zone: string) => {
      const m = /^[A-Za-z]{3}, (\d{1,2}) ([A-Za-z]{3,4}) (\d{4}),/.exec(endDateText(d, zone)); // en-GB prints "Sept" for September
      if (!m) throw new Error("unreadable date text");
      return Date.UTC(Number(m[3]), ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].indexOf(m[2].slice(0, 3)), Number(m[1])) / 86_400_000;
    };
    let checked = 0;
    for (const zone of ["Asia/Kolkata", "UTC", "America/New_York", "Australia/Lord_Howe", "Pacific/Auckland", "Asia/Kathmandu"]) {
      for (const start of ["2027-01-30T00:00:00Z", "2027-03-12T00:00:00Z", "2027-11-05T00:00:00Z", "2027-04-02T00:00:00Z", "2027-09-24T00:00:00Z"]) {
        for (let step = 0; step < 24; step++) {
          const now = new Date(Date.parse(start) + step * 37 * 60_000 * 3);
          for (const leftMs of [60_000, 5 * 3_600_000, 23.9 * 3_600_000, 24 * 3_600_000, 25 * 3_600_000, 47 * 3_600_000, 49 * 3_600_000, 6.9 * 86_400_000, 7 * 86_400_000, 7.1 * 86_400_000, 40 * 86_400_000]) {
            const ends = new Date(now.getTime() + leftMs);
            const c = loginCountdown({ status: "active", hardExpiresAt: ends, now, timeZone: zone });
            if (c.kind !== "ok" && c.kind !== "amber" && c.kind !== "red") throw new Error(c.kind);
            const diff = printedDay(ends, zone) - printedDay(now, zone);
            const text = endsInText(c, zone);
            const expected = diff === 0 ? "Login ends today (" : diff === 1 ? "Login ends tomorrow (" : `Login ends in ${diff} days (`;
            expect(text.startsWith(expected), `${zone} now ${now.toISOString()} left ${leftMs}: ${text}`).toBe(true);
            checked++;
          }
        }
      }
    }
    expect(checked).toBe(6 * 5 * 24 * 11);
  }, 60_000);
  it("the banner and the connect page use the same words as the card (one source)", async () => {
    const { bannerItems } = await import("./connections-banner");
    const items = bannerItems([{ platform: "linkedin", status: "active", hardExpiresAt: new Date("2027-02-01T10:01:00+05:30"), pausedPosts: 0 }], new Date("2027-01-31T10:00:00+05:30"), "Asia/Kolkata");
    expect(items).toHaveLength(1);
    expect(items[0].text).toBe("Your LinkedIn login ends tomorrow (Mon, 1 Feb 2027, 10:01 IST). Reconnect before then, or posts due after it will be paused.");
    const same = bannerItems([{ platform: "linkedin", status: "active", hardExpiresAt: new Date("2027-01-31T14:05:00+05:30"), pausedPosts: 0 }], new Date("2027-01-31T14:00:00+05:30"), "Asia/Kolkata");
    expect(same[0].text).toContain("login ends today (Sun, 31 Jan 2027, 14:05 IST)");
    const week = bannerItems([{ platform: "linkedin", status: "active", hardExpiresAt: new Date("2027-02-01T09:00:00+05:30"), pausedPosts: 0 }], new Date("2027-01-25T09:00:00+05:30"), "Asia/Kolkata");
    expect(week[0].text).toContain("login ends in 7 days (Mon, 1 Feb 2027, 09:00 IST)");
  });
});
