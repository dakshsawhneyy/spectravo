import { describe, expect, it, vi } from "vitest";
import { describeVariant } from "@/lib/status";
import { MONTH_CHIPS_PER_DAY } from "@/lib/month-load";
import { weekRange, buildWeek, toWeekRow, FIRST_STEPS, type WeekOptions, type WeekRowInput } from "@/lib/week-view";
import {
  DAY_CUT_WORDS,
  DAY_EMPTY_WORDS,
  GRID_FIRST_STEPS,
  DEFAULT_FIRST_HOUR,
  DEFAULT_LAST_HOUR,
  MONTH_CHIP_LIMIT,
  MONTH_DOT_LIMIT,
  SECTION_CUT_WORDS,
  attentionCutLine,
  attentionWeeks,
  buildMonthGrid,
  buildWeekGrid,
  calHref,
  cutLine,
  dayAndTime,
  countWords,
  dayCountWords,
  emptyWords,
  firstLine,
  groupByDay,
  hasMovingChip,
  hourSpan,
  laneCountWords,
  laneNoneShownWords,
  laterAfterMonth,
  loginMarker,
  monthRange,
  monthShort,
  parseView,
  selectedDayOf,
  startOfDay,
  switchTargets,
  toChip,
  validYmd,
  weekStartWords,
  weekdayShort,
  dayLong,
} from "@/lib/week-view-calendar";

// S-188: the calendar's pure part (no database, no clock, no browser): which days are on screen, where each post lands, the "+N more", the login marker.
const HOUR = 3_600_000;
const NOW = new Date("2026-12-17T08:00:00Z"); // Thursday; in Asia/Kolkata it is 13:30
const KOLKATA: WeekOptions = { timeZone: "Asia/Kolkata", now: NOW, graceMinutes: 15, maxAttempts: 4 };

function input(over: Partial<WeekRowInput> & { variantId: string }): WeekRowInput {
  return {
    postId: `post-${over.variantId}`, platform: "bluesky", status: "scheduled", body: "Shipped the calendar", at: new Date("2026-12-18T09:00:00Z"), externalUrl: null,
    scheduledAt: new Date("2026-12-18T09:00:00Z"), scheduledTimezone: "Asia/Kolkata", retryAt: null, attemptStatus: null, attemptError: null, attemptCount: 0, ...over,
  };
}
const at = (iso: string, over: Partial<WeekRowInput> & { variantId: string }) => input({ ...over, at: new Date(iso), scheduledAt: new Date(iso) });

describe("which view", () => {
  it("week is the default; month and list are only what they are called; anything else is the week", () => {
    expect(parseView(undefined)).toBe("week");
    expect(parseView(null)).toBe("week");
    expect(parseView("month")).toBe("month");
    expect(parseView("list")).toBe("list");
    expect(parseView("week")).toBe("week");
    expect(parseView("MONTH")).toBe("week");
    expect(parseView(["month", "list"])).toBe("week");
    expect(parseView("javascript:alert(1)")).toBe("week");
  });
  it("a date is only real if the calendar has it", () => {
    expect(validYmd("2026-12-31")).toBe("2026-12-31");
    expect(validYmd(" 2026-12-31 ")).toBe("2026-12-31");
    for (const bad of ["2026-02-30", "2026-13-01", "26-12-31", "1999-12-31", "2101-01-01", "", null, undefined, 5, ["2026-12-31"]]) expect(validYmd(bad)).toBeNull();
  });
});

describe("days in the person's own zone", () => {
  it("the same instant is on different calendar days in different zones", () => {
    const t = new Date("2026-12-17T20:00:00Z");
    expect(dayAndTime(t, "UTC")).toMatchObject({ ymd: "2026-12-17", time: "20:00", hour: 20, minute: 1200 });
    expect(dayAndTime(t, "Asia/Kolkata")).toMatchObject({ ymd: "2026-12-18", time: "01:30", hour: 1, minute: 90 });
    expect(dayAndTime(t, "America/Los_Angeles")).toMatchObject({ ymd: "2026-12-17", time: "12:00" });
    expect(dayAndTime(t, "Pacific/Auckland")).toMatchObject({ ymd: "2026-12-18", time: "09:00" }); // summer time, +13
  });
  it("midnight belongs to the NEW day, one minute before it to the old one", () => {
    expect(dayAndTime(new Date("2026-12-17T18:30:00Z"), "Asia/Kolkata")).toMatchObject({ ymd: "2026-12-18", time: "00:00" });
    expect(dayAndTime(new Date("2026-12-17T18:29:00Z"), "Asia/Kolkata")).toMatchObject({ ymd: "2026-12-17", time: "23:59" });
  });
  it("a bad zone name does not break it (it reads as UTC, like every other screen)", () => {
    expect(dayAndTime(new Date("2026-12-17T20:00:00Z"), "Nowhere/Land")).toMatchObject({ ymd: "2026-12-17", time: "20:00" });
  });
  it("names of days", () => {
    expect(weekdayShort("2026-12-21")).toBe("Mon");
    expect(dayLong("2026-12-25")).toBe("Friday 25 December");
  });
});

describe("the week starts on Monday, in the person's zone", () => {
  it("Sunday evening UTC is already Monday in Kolkata: that is the NEW week; in New York it is still the old one", () => {
    const sundayNight = new Date("2026-12-20T20:00:00Z");
    expect(weekRange({ now: sundayNight, timeZone: "UTC" }).monday).toBe("2026-12-14");
    expect(weekRange({ now: sundayNight, timeZone: "Asia/Kolkata" }).monday).toBe("2026-12-21");
    expect(weekRange({ now: sundayNight, timeZone: "America/New_York" }).monday).toBe("2026-12-14");
  });
  it("seven columns, Monday first, Sunday last, and the first column is the Monday asked for", () => {
    const range = weekRange({ now: NOW, timeZone: "Asia/Kolkata", param: "2026-12-23" }); // any day inside the week
    const grid = buildWeekGrid({ rows: [], range, now: NOW, opts: KOLKATA });
    expect(grid.columns.map((c) => c.ymd)).toEqual(["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"]);
    expect(grid.columns.map((c) => c.weekday)).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
    expect(grid.columns.filter((c) => c.isToday)).toEqual([]); // this is next week
    expect(grid.now).toBeNull();
  });
  it("today is marked in the column of the person's today, not UTC's", () => {
    const now = new Date("2026-12-17T20:00:00Z"); // 18 Dec 01:30 in Kolkata, 17 Dec in UTC
    const k = buildWeekGrid({ rows: [], range: weekRange({ now, timeZone: "Asia/Kolkata" }), now, opts: { ...KOLKATA, now } });
    expect(k.columns.find((c) => c.isToday)?.ymd).toBe("2026-12-18");
    expect(k.now).toMatchObject({ day: "2026-12-18", hour: 1, time: "01:30", fraction: 0.5 });
    const u = buildWeekGrid({ rows: [], range: weekRange({ now, timeZone: "UTC" }), now, opts: { ...KOLKATA, now, timeZone: "UTC" } });
    expect(u.columns.find((c) => c.isToday)?.ymd).toBe("2026-12-17");
  });
});

describe("weeks and months over a clock change (DST)", () => {
  it("the week of the spring change in New York is 167 hours, the week of the autumn change 169, an ordinary week 168; each still has seven days", () => {
    const len = (param: string, timeZone = "America/New_York") => {
      const r = weekRange({ now: NOW, timeZone, param });
      return (r.end.getTime() - r.start.getTime()) / HOUR;
    };
    expect(len("2026-03-02")).toBe(167); // 8 Mar 2026: 02:00 -> 03:00
    expect(len("2026-10-26")).toBe(169); // 1 Nov 2026: 02:00 -> 01:00
    expect(len("2026-12-14")).toBe(168);
    expect(len("2026-10-19", "Europe/London")).toBe(169); // London goes back on 25 Oct
    expect(len("2026-10-12", "Europe/London")).toBe(168);
    expect(len("2026-10-19", "Asia/Kolkata")).toBe(168);
    const g = buildWeekGrid({ rows: [], range: weekRange({ now: NOW, timeZone: "America/New_York", param: "2026-03-02" }), now: NOW, opts: { ...KOLKATA, timeZone: "America/New_York" } });
    expect(g.columns.map((c) => c.ymd)).toEqual(["2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05", "2026-03-06", "2026-03-07", "2026-03-08"]);
  });
  it("the first instant of a day is local midnight on both sides of the change", () => {
    expect(startOfDay("2026-03-08", "America/New_York").toISOString()).toBe("2026-03-08T05:00:00.000Z"); // EST
    expect(startOfDay("2026-03-09", "America/New_York").toISOString()).toBe("2026-03-09T04:00:00.000Z"); // EDT
  });
  it("on the day the clocks jump, a post lands on the right day at the right wall-clock time (the missing 02:30 is 03:30)", () => {
    const rows = [
      at("2026-03-08T06:59:00Z", { variantId: "before" }), // 01:59 EST
      at("2026-03-08T07:00:00Z", { variantId: "after" }), // 03:00 EDT: the hour 02:xx does not exist
      at("2026-03-08T07:30:00Z", { variantId: "later" }), // 03:30 EDT
    ];
    const now = new Date("2026-03-04T15:00:00Z");
    const opts = { ...KOLKATA, now, timeZone: "America/New_York" };
    const g = buildWeekGrid({ rows, range: weekRange({ now, timeZone: "America/New_York" }), now, opts });
    const sunday = g.columns[6];
    expect(sunday.ymd).toBe("2026-03-08");
    expect(sunday.chips.map((c) => [c.key, c.time, c.hour])).toEqual([["before", "01:59", 1], ["after", "03:00", 3], ["later", "03:30", 3]]);
    expect([...sunday.byHour.keys()]).toEqual([1, 3]);
  });
  it("on the day the clocks go back, the two 01:30s are both on that day, in time order, and both in the 01:00 row", () => {
    const rows = [
      at("2026-11-01T06:30:00Z", { variantId: "second" }), // 01:30 EST (the second time it is 01:30)
      at("2026-11-01T05:30:00Z", { variantId: "first" }), // 01:30 EDT
    ];
    const now = new Date("2026-10-28T15:00:00Z");
    const g = buildWeekGrid({ rows, range: weekRange({ now, timeZone: "America/New_York" }), now, opts: { ...KOLKATA, now, timeZone: "America/New_York" } });
    const sunday = g.columns[6];
    expect(sunday.ymd).toBe("2026-11-01");
    expect(sunday.chips.map((c) => [c.key, c.time])).toEqual([["first", "01:30"], ["second", "01:30"]]);
    expect(sunday.byHour.get(1)?.map((c) => c.key)).toEqual(["first", "second"]);
  });
  it("a month over a clock change: first and last instants are local midnights, and the days are whole calendar days", () => {
    const m = monthRange({ now: NOW, timeZone: "America/New_York", param: "2026-03" });
    expect(m.days[0]).toBe("2026-02-23"); // Monday before 1 March
    expect(m.days[m.days.length - 1]).toBe("2026-04-05");
    expect(m.start.toISOString()).toBe("2026-02-23T05:00:00.000Z");
    expect(m.end.toISOString()).toBe("2026-04-06T04:00:00.000Z"); // EDT by then
    expect(m.days).toHaveLength(42);
  });
});

describe("the month: whole weeks, Monday first", () => {
  it("December 2026 starts on a Tuesday, so the grid starts on Monday 30 November and has five weeks", () => {
    const m = monthRange({ now: NOW, timeZone: "UTC" });
    expect(m).toMatchObject({ month: "2026-12", label: "December 2026", isThisMonth: true, isCurrent: true, tense: "current", prev: "2026-11", next: "2027-01", today: "2026-12-17" });
    expect(m.days).toHaveLength(35);
    expect(m.days[0]).toBe("2026-11-30");
    expect(m.days[34]).toBe("2027-01-03");
    expect(m.weeks).toHaveLength(5);
    expect(m.weeks.every((w) => w.length === 7)).toBe(true);
    expect(weekdayShort(m.weeks[0][0])).toBe("Mon");
  });
  it("a month that fits four weeks exactly (February 2027, a Monday start) and one that needs six (August 2026)", () => {
    expect(monthRange({ now: NOW, timeZone: "UTC", param: "2027-02" }).days).toHaveLength(28);
    const aug = monthRange({ now: NOW, timeZone: "UTC", param: "2026-08" });
    expect(aug.days).toHaveLength(42);
    expect(aug.days[0]).toBe("2026-07-27");
    expect(aug.days[41]).toBe("2026-09-06");
  });
  it("leap February, year ends, and the neighbours", () => {
    expect(monthRange({ now: NOW, timeZone: "UTC", param: "2028-02" }).days).toContain("2028-02-29");
    const jan = monthRange({ now: NOW, timeZone: "UTC", param: "2027-01" });
    expect(jan.prev).toBe("2026-12");
    expect(jan.next).toBe("2027-02");
    expect(monthRange({ now: NOW, timeZone: "UTC", param: "2026-12-18" }).month).toBe("2026-12"); // any date in the month works
  });
  it("a missing or wrong month means the month of TODAY in the person's zone", () => {
    const lateDec = new Date("2026-12-31T20:00:00Z"); // already 1 Jan 2027 in Kolkata
    expect(monthRange({ now: lateDec, timeZone: "UTC" }).month).toBe("2026-12");
    expect(monthRange({ now: lateDec, timeZone: "Asia/Kolkata" }).month).toBe("2027-01");
    for (const bad of ["", "nonsense", "2026-13", "1999-01", "2026-02-30", null, undefined]) expect(monthRange({ now: NOW, timeZone: "UTC", param: bad }).month).toBe("2026-12");
  });
  it("tense, and 'is today on screen' (the leading days of the next month count)", () => {
    expect(monthRange({ now: NOW, timeZone: "UTC", param: "2026-11" }).tense).toBe("past");
    expect(monthRange({ now: NOW, timeZone: "UTC", param: "2027-01" }).tense).toBe("future");
    // 30 Nov 2026 is on the December grid, but December is not November
    const nov30 = new Date("2026-11-30T12:00:00Z");
    const dec = monthRange({ now: nov30, timeZone: "UTC", param: "2026-12" });
    expect(dec.isCurrent).toBe(true);
    expect(dec.isThisMonth).toBe(false);
  });
});

describe("a chip says what the one shared function says", () => {
  const cases: Array<[string, Partial<WeekRowInput>]> = [
    ["scheduled", { status: "scheduled" }],
    ["queued/late", { status: "scheduled", at: new Date("2026-12-17T07:00:00Z"), scheduledAt: new Date("2026-12-17T07:00:00Z") }],
    ["queued", { status: "scheduled", at: new Date("2026-12-17T07:50:00Z"), scheduledAt: new Date("2026-12-17T07:50:00Z") }],
    ["retrying", { status: "scheduled", retryAt: new Date("2026-12-18T10:00:00Z"), attemptStatus: "failed", attemptError: "Bluesky was busy.", attemptCount: 1 }],
    ["publishing", { status: "publishing", attemptStatus: "started" }],
    ["unknown", { status: "publishing", attemptStatus: "unknown" }],
    ["unknown, nobody can look", { status: "publishing", platform: "linkedin", attemptStatus: "unknown", attemptError: "We could not read LinkedIn's answer." }],
    ["live", { status: "published", externalUrl: "https://bsky.app/profile/t/post/1" }],
    ["live, confirmed by you", { status: "published", confirmedByYou: true }],
    ["failed", { status: "failed", attemptStatus: "failed", attemptError: "Nothing was posted.", attemptCount: 1 }],
    ["missed", { status: "missed" }],
    ["paused", { status: "paused" }],
    ["paused, would be missed", { status: "paused", at: new Date("2026-12-10T09:00:00Z"), scheduledAt: new Date("2026-12-10T09:00:00Z") }],
  ];
  for (const [name, over] of cases) {
    it(`${name}: the state word is the one the list row has, and the one describeVariant gives`, () => {
      const row = input({ variantId: "v", ...over });
      const chip = toChip(row, KOLKATA);
      expect(chip.label).toBe(toWeekRow(row, KOLKATA).label);
      expect(chip.state).toBe(toWeekRow(row, KOLKATA).state);
      const direct = describeVariant({
        status: row.status, externalUrl: row.externalUrl, attempt: row.attemptStatus ? { status: row.attemptStatus, errorMessage: row.attemptError, errorCode: row.attemptCode } : null,
        scheduledAt: row.scheduledAt, scheduledTimezone: "Asia/Kolkata", retryAt: row.retryAt, attemptCount: row.attemptCount, attemptsAtSchedule: row.attemptsAtSchedule, maxAttempts: 4,
        graceMinutes: 15, now: NOW, platform: row.platform ?? undefined, missedLoginEnded: false, confirmedByUser: row.confirmedByYou === true, anyLookNotSeen: false,
      });
      expect(chip.label).toBe(direct.label);
      expect(chip.late).toBe(direct.late === true);
      expect(chip.needsCheck).toBe(direct.humanCheck === true);
    });
  }
  it("it never invents a state: the words are describeVariant's (including the long ones) and nothing else", () => {
    const labels = new Set(cases.map(([, over]) => toChip(input({ variantId: "v", ...over }), KOLKATA).label));
    expect([...labels].sort()).toEqual(["Failed", "Live", "Live, confirmed by you", "Missed", "Not sure yet", "Overdue", "Paused", "Paused, would now be missed", "Publishing", "Queued", "Retrying", "Scheduled"]);
  });
  it("time, day, link, first line and the sentence for a screen reader", () => {
    const chip = toChip(input({ variantId: "v", postId: "p1", platform: "linkedin", body: "  Line one is   here\nline two is not shown", at: new Date("2026-12-18T09:00:00Z") }), KOLKATA);
    expect(chip).toMatchObject({ time: "14:30", hour: 14, minute: 870, day: "2026-12-18", openHref: "/posts/p1", platformName: "LinkedIn", text: "Line one is here" });
    expect(chip.sentence).toBe("14:30 Scheduled Line one is here. LinkedIn, Friday 18 December");
  });
  it("S-214 N4: a first line that already ends in a full stop (or ! ? or an ellipsis) does not get a second one in the screen-reader sentence, and the drawn words are still inside it", () => {
    for (const [body, said] of [["Live now: the new week view.", "Live now: the new week view."], ["Is it live?", "Is it live?"], ["Done!", "Done!"], ["x".repeat(200), `${"x".repeat(89)}\u2026`]] as const) {
      const chip = toChip(input({ variantId: "v", postId: "p1", platform: "linkedin", body, at: new Date("2026-12-18T09:00:00Z") }), KOLKATA);
      expect(chip.sentence, body).toBe(`14:30 Scheduled ${said} LinkedIn, Friday 18 December`);
      expect(chip.sentence, body).not.toContain("..");
    }
    expect(toChip(input({ variantId: "v", postId: "p1", platform: "linkedin", body: "No stop here", at: new Date("2026-12-18T09:00:00Z") }), KOLKATA).sentence).toBe("14:30 Scheduled No stop here. LinkedIn, Friday 18 December");
  });
  it("the first line: the first line with words, one space between words, cut with an ellipsis, 'No text' for nothing", () => {
    expect(firstLine("\n\n  hello   world \nsecond")).toBe("hello world");
    expect(firstLine("")).toBe("No text");
    expect(firstLine("   \n \n")).toBe("No text");
    expect(firstLine("x".repeat(200))).toHaveLength(90);
    expect(firstLine("x".repeat(200)).endsWith("\u2026")).toBe(true);
    expect(firstLine("x".repeat(90))).toHaveLength(90);
    expect(firstLine("x".repeat(90)).endsWith("\u2026")).toBe(false);
  });
});

describe("grouping posts into days", () => {
  const chips = [
    toChip(at("2026-12-18T18:29:00Z", { variantId: "a" }), KOLKATA), // 17 Dec... 23:59 IST, Thursday
    toChip(at("2026-12-18T18:30:00Z", { variantId: "b" }), KOLKATA), // Friday 00:00 IST
    toChip(at("2026-12-18T03:00:00Z", { variantId: "c", platform: "x" }), KOLKATA),
    toChip(at("2026-12-18T03:00:00Z", { variantId: "d", platform: "bluesky" }), KOLKATA),
  ];
  it("by the person's day: 23:59 stays on the old day, 00:00 is the new one", () => {
    const { byDay } = groupByDay(chips, ["2026-12-17", "2026-12-18", "2026-12-19"]);
    expect(byDay.get("2026-12-18")!.map((c) => c.key)).toEqual(["d", "c", "a"]);
    expect(byDay.get("2026-12-19")!.map((c) => c.key)).toEqual(["b"]);
    expect(byDay.get("2026-12-17")).toEqual([]);
  });
  it("ties in time are put in the product's platform order, then by id, so the order never changes between loads", () => {
    const { byDay } = groupByDay(chips, ["2026-12-18"]);
    expect(byDay.get("2026-12-18")!.slice(0, 2).map((c) => c.platform)).toEqual(["bluesky", "x"]);
  });
  it("a post on no day of the screen is returned in `outside`, never dropped and never moved onto a day", () => {
    const { byDay, outside } = groupByDay(chips, ["2026-12-19"]);
    expect([...byDay.values()].flat()).toHaveLength(1);
    expect(outside.map((c) => c.key).sort()).toEqual(["a", "c", "d"]);
  });
});

describe("the week grid", () => {
  const range = weekRange({ now: NOW, timeZone: "Asia/Kolkata" }); // 14 - 20 Dec
  it("keeps 08:00 to 18:59 on screen, and grows for an earlier or a later post", () => {
    const g = (iso: string) => buildWeekGrid({ rows: [at(iso, { variantId: "v" })], range, now: NOW, opts: KOLKATA }).hours;
    expect(g("2026-12-18T09:00:00Z")).toEqual(Array.from({ length: 11 }, (_, i) => 8 + i)); // 14:30
    expect(DEFAULT_FIRST_HOUR).toBe(8);
    expect(DEFAULT_LAST_HOUR).toBe(18);
    expect(g("2026-12-17T23:00:00Z")[0]).toBe(4); // 04:30 Friday
    expect(g("2026-12-17T23:00:00Z")).toHaveLength(15);
    expect(g("2026-12-18T18:00:00Z").at(-1)).toBe(23); // 23:30
    expect(hourSpan([{ hour: 2 }, { hour: 22 }])).toEqual({ first: 2, last: 22 });
  });
  it("a post outside the days of the week is not on the grid and does not stretch it", () => {
    const g = buildWeekGrid({ rows: [at("2026-12-10T02:00:00Z", { variantId: "old" })], range, now: NOW, opts: KOLKATA });
    expect(g.outside.map((c) => c.key)).toEqual(["old"]);
    expect(g.columns.flatMap((c) => c.chips)).toEqual([]);
    expect(g.hours).toHaveLength(11);
    expect(g.total).toBe(1);
  });
  it("the grid stretches to the hour of 'now' so the today line is always drawn (this week only)", () => {
    const late = new Date("2026-12-17T19:00:00Z"); // 00:30 Friday in Kolkata
    const g = buildWeekGrid({ rows: [], range: weekRange({ now: late, timeZone: "Asia/Kolkata" }), now: late, opts: { ...KOLKATA, now: late } });
    expect(g.hours[0]).toBe(0);
    expect(g.now).toMatchObject({ day: "2026-12-18", hour: 0 });
    const other = buildWeekGrid({ rows: [], range: weekRange({ now: late, timeZone: "Asia/Kolkata", param: "2026-12-28" }), now: late, opts: { ...KOLKATA, now: late } });
    expect(other.hours[0]).toBe(8);
  });
  it("a login-end marker on ANOTHER week neither shows nor stretches this week's hours", () => {
    const far = { platform: "linkedin" as const, day: "2026-12-25", time: "03:00", hour: 3, ended: false, text: "LinkedIn login ends" };
    const g = buildWeekGrid({ rows: [], range, now: NOW, opts: KOLKATA, marker: far });
    expect(g.hours[0]).toBe(8);
    expect(g.columns.every((c) => c.marker === null)).toBe(true);
    const here = buildWeekGrid({ rows: [], range, now: NOW, opts: KOLKATA, marker: { ...far, day: "2026-12-18" } });
    expect(here.hours[0]).toBe(3); // the same marker on a day of this week does stretch the grid, so it can be drawn
    expect(here.columns[4].marker).not.toBeNull();
  });
  it("posts in one hour are stacked in time order inside that hour of that day", () => {
    const rows = [at("2026-12-18T08:45:00Z", { variantId: "late-in-hour" }), at("2026-12-18T08:35:00Z", { variantId: "early-in-hour" })]; // 14:15 and 14:05
    const fri = buildWeekGrid({ rows, range, now: NOW, opts: KOLKATA }).columns[4];
    expect(fri.byHour.get(14)!.map((c) => c.key)).toEqual(["early-in-hour", "late-in-hour"]);
  });
  it("shows the month word on the first column and on the first of a month", () => {
    const g = buildWeekGrid({ rows: [], range: weekRange({ now: NOW, timeZone: "UTC", param: "2026-12-28" }), now: NOW, opts: { ...KOLKATA, timeZone: "UTC" } });
    expect(g.columns.map((c) => c.monthWord)).toEqual(["Dec", null, null, null, "Jan", null, null]);
  });
});

describe("the month grid: three chips and '+N more'", () => {
  const range = monthRange({ now: NOW, timeZone: "UTC" });
  const optsUtc = { ...KOLKATA, timeZone: "UTC" };
  const day = (n: number) => at(`2026-12-${String(n).padStart(2, "0")}T09:00:00Z`, { variantId: `v${n}-${Math.random()}` });
  const cell = (rows: WeekRowInput[], ymd: string) => buildMonthGrid({ rows, range, opts: optsUtc }).weeks.flat().find((c) => c.ymd === ymd)!;
  it("0, 1, 3 posts: all shown, no 'more'", () => {
    expect(MONTH_CHIP_LIMIT).toBe(3);
    for (const n of [0, 1, 3]) {
      const c = cell(Array.from({ length: n }, () => day(18)), "2026-12-18");
      expect([c.chips.length, c.shown.length, c.more]).toEqual([n, n, 0]);
    }
  });
  it("4 posts: three shown and '+1 more'; 9 posts: three shown and '+6 more'; every post is still in `chips`", () => {
    const four = cell(Array.from({ length: 4 }, () => day(18)), "2026-12-18");
    expect([four.shown.length, four.more, four.chips.length]).toEqual([3, 1, 4]);
    const nine = cell(Array.from({ length: 9 }, () => day(18)), "2026-12-18");
    expect([nine.shown.length, nine.more, nine.chips.length]).toEqual([3, 6, 9]);
  });
  it("the three shown are the EARLIEST of the day", () => {
    const rows = ["10", "08", "12", "09", "07"].map((h) => at(`2026-12-18T${h}:00:00Z`, { variantId: `h${h}` }));
    expect(cell(rows, "2026-12-18").shown.map((c) => c.time)).toEqual(["07:00", "08:00", "09:00"]);
  });
  it("whole weeks: the days of the neighbouring months are cells too, marked as outside the month, and their posts are there", () => {
    const g = buildMonthGrid({ rows: [at("2026-11-30T09:00:00Z", { variantId: "nov" }), at("2027-01-02T09:00:00Z", { variantId: "jan" })], range, opts: optsUtc });
    const cells = g.weeks.flat();
    expect(cells).toHaveLength(35);
    expect(cells.filter((c) => !c.inMonth).map((c) => c.ymd)).toEqual(["2026-11-30", "2027-01-01", "2027-01-02", "2027-01-03"]);
    expect(cells.find((c) => c.ymd === "2026-11-30")!.chips.map((c) => c.key)).toEqual(["nov"]);
    expect(cells.find((c) => c.ymd === "2027-01-02")!.chips.map((c) => c.key)).toEqual(["jan"]);
    expect(cells.find((c) => c.ymd === "2026-12-17")!.isToday).toBe(true);
    expect(cells.filter((c) => c.isToday)).toHaveLength(1);
  });
  it("a post on no day of the grid (an old failure, a far-off paused post) is in `outside`, counted in `total`", () => {
    const g = buildMonthGrid({ rows: [at("2026-10-05T09:00:00Z", { variantId: "old", status: "failed" }), day(18)], range, opts: optsUtc });
    expect(g.outside.map((c) => c.key)).toEqual(["old"]);
    expect(g.total).toBe(2);
    expect(g.weeks.flat().flatMap((c) => c.chips)).toHaveLength(1);
  });
  it("the day opened by ?day= must be a real date on screen", () => {
    expect(selectedDayOf("2026-12-18", range)).toBe("2026-12-18");
    expect(selectedDayOf("2026-11-30", range)).toBe("2026-11-30"); // a leading day of the grid
    for (const bad of ["2026-12-32", "2026-10-01", "abc", undefined, ["2026-12-18"]]) expect(selectedDayOf(bad, range)).toBeNull();
  });
  it("S-200 N2: a day's number of posts is the database's, else exact when every line was read, else UNKNOWN (null: the screen says 'lines') and never the number of lines", () => {
    const dayRows = (n: number, post: (i: number) => string) => Array.from({ length: n }, (_, i) => ({ ...day(18), variantId: `v${i}`, postId: post(i) }));
    const posts = (g: ReturnType<typeof buildMonthGrid>, ymd: string) => g.weeks.flat().find((x) => x.ymd === ymd)!.posts;
    // every line read: 3 lines of 2 posts
    expect(posts(buildMonthGrid({ rows: dayRows(3, (i) => `p${i >> 1}`), range, opts: optsUtc }), "2026-12-18")).toBe(2);
    expect(posts(buildMonthGrid({ rows: dayRows(3, (i) => `p${i >> 1}`), range, opts: optsUtc, counts: { "2026-12-18": 3 } }), "2026-12-18")).toBe(2);
    // not every line read: the database's post count, or unknown
    const four = dayRows(4, (i) => `p${i >> 1}`);
    expect(posts(buildMonthGrid({ rows: four, range, opts: optsUtc, counts: { "2026-12-18": 330 }, postCounts: { "2026-12-18": 165 } }), "2026-12-18")).toBe(165);
    expect(posts(buildMonthGrid({ rows: four, range, opts: optsUtc, counts: { "2026-12-18": 330 } }), "2026-12-18")).toBeNull();
    expect(posts(buildMonthGrid({ rows: [], range, opts: optsUtc, counts: { "2026-12-19": 2 } }), "2026-12-19")).toBeNull();
    expect(posts(buildMonthGrid({ rows: [], range, opts: optsUtc, counts: {}, postCounts: {} }), "2026-12-19")).toBe(0);
  });
  it("S-197: with the database's counts, a day's number and its '+N more' are the true ones even when only a few chips were read", () => {
    const rows = Array.from({ length: 4 }, () => day(18)); // the loader reads four per day
    const g = buildMonthGrid({ rows, range, opts: optsUtc, counts: { "2026-12-18": 330, "2026-12-19": 2 }, outsideCount: 57 });
    const c = g.weeks.flat().find((x) => x.ymd === "2026-12-18")!;
    expect([c.count, c.shown.length, c.more, c.chips.length]).toEqual([330, 3, 327, 4]);
    const sat = g.weeks.flat().find((x) => x.ymd === "2026-12-19")!; // a day whose lines were not read at all (counted only)
    expect([sat.count, sat.shown.length, sat.more]).toEqual([2, 0, 2]);
    expect(g.weeks.flat().find((x) => x.ymd === "2026-12-20")!.count).toBe(0);
    expect(g.outsideCount).toBe(57);
    expect(g.total).toBe(330 + 2 + 57);
    // without counts the rows are all there is (the old behaviour)
    const old = buildMonthGrid({ rows, range, opts: optsUtc });
    expect([old.total, old.outsideCount]).toEqual([4, 0]);
  });
  it("S-197: what the loader reads per day is enough for the three chips and the four phone dots", () => {
    expect(MONTH_CHIPS_PER_DAY).toBeGreaterThanOrEqual(MONTH_DOT_LIMIT);
    expect(MONTH_DOT_LIMIT).toBeGreaterThan(MONTH_CHIP_LIMIT);
  });
});

describe("S-197 L1: which weeks of the list hold what a line at the top counted", () => {
  const failedAt = (variantId: string, iso: string, over: Partial<WeekRowInput> = {}) =>
    at(iso, { variantId, status: "failed", attemptStatus: "failed", attemptError: "Bluesky is not answering. Nothing was posted.", ...over });
  const weeks = (rows: WeekRowInput[]) => attentionWeeks(buildWeek(rows, KOLKATA), "Asia/Kolkata");
  it("a failure on Sunday 23:30 and one on Monday 00:30 (the person's clock) are in two different weeks; two lines of one post count once", () => {
    const w = weeks([
      failedAt("a", "2026-11-29T18:00:00Z"), // Sun 29 Nov 23:30 IST
      failedAt("b", "2026-11-29T19:00:00Z"), // Mon 30 Nov 00:30 IST
      failedAt("b2", "2026-11-29T19:00:00Z", { postId: "post-b", platform: "x" }), // the same post on a second platform
    ]);
    expect(w.needs).toEqual([{ monday: "2026-11-23", posts: 1 }, { monday: "2026-11-30", posts: 1 }]);
    expect([w.looked, w.unsure]).toEqual([[], []]);
  });
  it("missed, paused and late rows are counted with the failed ones; a post you looked for is under 'looked', not 'needs'; a post nobody can confirm is under 'unsure'", () => {
    const w = weeks([
      at("2026-12-01T05:00:00Z", { variantId: "m", status: "missed" }),
      at("2027-01-03T05:00:00Z", { variantId: "p", status: "paused" }),
      at("2026-12-10T05:00:00Z", { variantId: "l" }), // scheduled and long past: late
      failedAt("seen", "2026-12-08T05:00:00Z", { attemptCode: "confirmed_absent_by_user" }),
      at("2026-12-17T07:00:00Z", { variantId: "u", platform: "linkedin", status: "publishing", attemptStatus: "unknown", attemptError: "We could not read LinkedIn's answer." }),
    ]);
    expect(w.needs.map((x) => x.monday)).toEqual(["2026-11-30", "2026-12-07", "2026-12-28"]);
    expect(w.looked).toEqual([{ monday: "2026-12-07", posts: 1 }]);
    expect(w.unsure).toEqual([{ monday: "2026-12-14", posts: 1 }]);
  });
  it("weekStartWords names the Monday the link opens", () => {
    expect(weekStartWords("2026-11-30")).toBe("30 Nov");
    expect(weekStartWords("2026-12-07")).toBe("7 Dec");
  });
});

describe("S-197 L5: the day formatters are made once", () => {
  it("naming a day 500 times builds no new Intl.DateTimeFormat after the first (it cost about 60 microseconds a call before: two or three per chip)", () => {
    const days = ["2026-12-18", "2027-01-01", "2026-03-08"];
    for (const d of days) {
      weekdayShort(d); // the first call of each shape makes its formatter
      dayLong(d);
      monthShort(d);
    }
    const made = vi.spyOn(Intl, "DateTimeFormat");
    try {
      for (let i = 0; i < 500; i++) {
        const d = days[i % 3];
        weekdayShort(d);
        dayLong(d);
        monthShort(d);
      }
      expect(made).not.toHaveBeenCalled();
    } finally {
      made.mockRestore();
    }
    expect(dayLong("2026-12-18")).toBe("Friday 18 December");
    expect(weekdayShort("2026-12-18")).toBe("Fri");
    expect(monthShort("2026-12-18")).toBe("Dec");
  });
});

describe("S-197 L2: the first steps on the grids", () => {
  it("share the list's first two steps and never point at 'Coming up' (only the list has that section)", () => {
    expect(GRID_FIRST_STEPS).toHaveLength(3);
    expect(GRID_FIRST_STEPS.slice(0, 2)).toEqual(FIRST_STEPS.slice(0, 2));
    expect(GRID_FIRST_STEPS.join(" ")).not.toContain("Coming up");
    expect(FIRST_STEPS[2]).toContain("Coming up"); // the list keeps its own
  });
});

describe("S-197: the words when something was not read", () => {
  it("cutLine says how many were read of how many there are (with thousands grouped), and which ones come first", () => {
    expect(cutLine(300, 412)).toBe("Showing the first 300 of 412 lines. The ones that need you come first, then the newest; the rest are left out here.");
    // S-214 N3: the words follow what is kept (CUT_ORDER_SQL): nearest to now on the current week, the earliest on a future week
    expect(cutLine(300, 412, "past")).toBe(cutLine(300, 412));
    expect(cutLine(300, 412, "current")).toContain("then the ones nearest to now;");
    expect(cutLine(300, 412, "future")).toContain("then the earliest;");
    expect(cutLine(300, 12345)).toContain("of 12,345 lines");
  });
  it("attentionCutLine, dayCountWords and laneCountWords say 'first N' only when something is left out", () => {
    expect(attentionCutLine(1000, 1010)).toBe("Showing the first 1,000 of 1,010 lines that need you. The lines above count only those.");
    expect([dayCountWords(0, 0, 0), dayCountWords(1, 1, 1), dayCountWords(5, 5, 5)]).toEqual(["No posts", "1 post", "5 posts"]);
    expect(dayCountWords(310, 300, 310)).toBe("310 posts. Showing the first 300.");
    // S-200 N2: lines are not posts. A post on two platforms is two lines; an unknown number of posts is never guessed
    expect(dayCountWords(310, 300, 155)).toBe("155 posts, 310 lines. Showing the first 300.");
    expect([countWords(7, 4), countWords(2, 1), countWords(1, 1), countWords(1, null), countWords(244, null), countWords(244, 122), countWords(0, 0), countWords(1234, 617)]).toEqual([
      "4 posts, 7 lines",
      "1 post, 2 lines",
      "1 post",
      "1 line",
      "244 lines",
      "122 posts, 244 lines",
      "No posts",
      "617 posts, 1,234 lines",
    ]);
    expect(laneCountWords(3, 3)).toBe("3");
    expect(laneCountWords(10, 57)).toBe("showing the newest 10 of 57");
    // S-219 N5: the week counts its lane in the same query, so the words carry true numbers; no line read = how many are not shown
    expect(laneCountWords(2, 4)).toBe("showing the newest 2 of 4");
    expect(laneCountWords(300, 302)).toBe("showing the newest 300 of 302");
    expect(laneCountWords(300, 300)).toBe("300");
    // S-220 T5: a lane cut by exactly ONE line still says both numbers (mutant W13: `shown < matched - 1` gave "301")
    expect(laneCountWords(300, 301)).toBe("showing the newest 300 of 301");
    expect(laneCountWords(2, 3)).toBe("showing the newest 2 of 3");
    expect(laneCountWords(1, 2)).toBe("showing the newest 1 of 2");
    expect(laneCountWords(0, 2)).toBe("2 not shown");
    expect([laneNoneShownWords(2), laneNoneShownWords(1), laneNoneShownWords(1234)]).toEqual([
      "2 lines from other days are not shown.",
      "1 line from another day is not shown.",
      "1,234 lines from other days are not shown.",
    ]);
  });
  it("a cut week's empty day does not say 'Nothing on this day'; the sentence for the cut never claims emptiness", () => {
    expect(DAY_CUT_WORDS).not.toMatch(/nothing/i);
    expect(SECTION_CUT_WORDS).not.toMatch(/nothing/i);
    const range = weekRange({ now: NOW, timeZone: "UTC" });
    expect(buildWeekGrid({ rows: [], range, now: NOW, opts: { ...KOLKATA, timeZone: "UTC" }, cut: true }).cut).toBe(true);
    expect(buildWeekGrid({ rows: [], range, now: NOW, opts: { ...KOLKATA, timeZone: "UTC" } }).cut).toBe(false);
  });
});

describe("where the LinkedIn login ends (display only)", () => {
  const li = (over: Partial<{ status: string; hardExpiresAt: Date | null; platform: string }> = {}) => ({ platform: "linkedin", status: "active", hardExpiresAt: new Date("2026-12-19T08:30:00Z"), ...over });
  it("an active login with a date: the day and the time it ends, in the person's zone", () => {
    expect(loginMarker(li(), NOW, "Asia/Kolkata")).toEqual({ platform: "linkedin", day: "2026-12-19", time: "14:00", hour: 14, ended: false, text: "LinkedIn login ends" });
  });
  it("the zone decides the day: 20:00 UTC on the 25th is already the 26th in Kolkata", () => {
    const c = li({ hardExpiresAt: new Date("2026-12-25T20:00:00Z") });
    expect(loginMarker(c, NOW, "UTC")?.day).toBe("2026-12-25");
    expect(loginMarker(c, NOW, "Asia/Kolkata")?.day).toBe("2026-12-26");
  });
  it("a date that has passed says it ended", () => {
    expect(loginMarker(li({ hardExpiresAt: new Date("2026-12-10T08:30:00Z"), status: "expired" }), NOW, "UTC")).toMatchObject({ ended: true, text: "LinkedIn login ended", day: "2026-12-10" });
    expect(loginMarker(li({ hardExpiresAt: new Date("2026-12-10T08:30:00Z") }), NOW, "UTC")?.ended).toBe(true); // the health job has not flipped it yet: the date is the truth
  });
  it("at the very instant the date is reached the login has ended (the same rule as the countdown: nothing left = ended)", () => {
    const at = new Date("2026-12-19T08:30:00Z");
    expect(loginMarker(li({ hardExpiresAt: at }), at, "UTC")).toMatchObject({ ended: true, text: "LinkedIn login ended" });
    expect(loginMarker(li({ hardExpiresAt: at }), new Date(at.getTime() - 1), "UTC")).toMatchObject({ ended: false, text: "LinkedIn login ends" });
  });
  it("no stored date = no marker (nothing is invented); another platform = none; a login someone disconnected (not active, date still ahead) = none", () => {
    expect(loginMarker(li({ hardExpiresAt: null }), NOW, "UTC")).toBeNull();
    expect(loginMarker(null, NOW, "UTC")).toBeNull();
    expect(loginMarker(li({ platform: "x" }), NOW, "UTC")).toBeNull();
    expect(loginMarker(li({ status: "revoked" }), NOW, "UTC")).toBeNull();
    expect(loginMarker(li({ hardExpiresAt: new Date("garbage") }), NOW, "UTC")).toBeNull();
  });
  it("in the grids: only on the day it falls on, and only if that day is on screen; it makes room for its hour", () => {
    const marker = loginMarker(li({ hardExpiresAt: new Date("2026-12-19T22:30:00Z") }), NOW, "UTC")!; // Sat 19 Dec 22:30 UTC
    const range = weekRange({ now: NOW, timeZone: "UTC" });
    const g = buildWeekGrid({ rows: [], range, now: NOW, opts: { ...KOLKATA, timeZone: "UTC" }, marker });
    expect(g.columns.map((c) => c.marker?.day ?? null)).toEqual([null, null, null, null, null, "2026-12-19", null]);
    expect(g.hours.at(-1)).toBe(22);
    const next = buildWeekGrid({ rows: [], range: weekRange({ now: NOW, timeZone: "UTC", param: "2026-12-21" }), now: NOW, opts: { ...KOLKATA, timeZone: "UTC" }, marker });
    expect(next.columns.every((c) => c.marker === null)).toBe(true);
    const m = buildMonthGrid({ rows: [], range: monthRange({ now: NOW, timeZone: "UTC" }), opts: { ...KOLKATA, timeZone: "UTC" }, marker });
    expect(m.weeks.flat().filter((c) => c.marker).map((c) => c.ymd)).toEqual(["2026-12-19"]);
    const jan = buildMonthGrid({ rows: [], range: monthRange({ now: NOW, timeZone: "UTC", param: "2027-02" }), opts: { ...KOLKATA, timeZone: "UTC" }, marker });
    expect(jan.weeks.flat().some((c) => c.marker)).toBe(false);
  });
  it("it adds no state to any post: posts after the date are whatever describeVariant says (scheduled stays scheduled)", () => {
    const rows = [at("2026-12-20T09:00:00Z", { variantId: "after", platform: "linkedin" })];
    const marker = loginMarker(li(), NOW, "UTC")!;
    const g = buildWeekGrid({ rows, range: weekRange({ now: NOW, timeZone: "UTC" }), now: NOW, opts: { ...KOLKATA, timeZone: "UTC" }, marker });
    expect(g.columns[6].chips.map((c) => c.label)).toEqual(["Scheduled"]);
  });
});

describe("addresses and the switch", () => {
  const now = { monday: "2026-12-14", month: "2026-12" };
  it("the current week and month are the plain address; anything else carries its date; the order of parameters is fixed", () => {
    expect(calHref({ view: "week", week: "2026-12-14" }, now)).toBe("/week");
    expect(calHref({ view: "week", week: "2026-12-21" }, now)).toBe("/week?week=2026-12-21");
    expect(calHref({ view: "list", week: "2026-12-14" }, now)).toBe("/week?view=list");
    expect(calHref({ view: "list", week: "2026-12-07" }, now)).toBe("/week?view=list&week=2026-12-07");
    expect(calHref({ view: "month", month: "2026-12" }, now)).toBe("/week?view=month");
    expect(calHref({ view: "month", month: "2027-01" }, now)).toBe("/week?view=month&month=2027-01");
    expect(calHref({ view: "month", month: "2026-12", day: "2026-12-18" }, now)).toBe("/week?view=month&day=2026-12-18");
    expect(calHref({ view: "month", month: "2027-01", day: "2027-01-05" }, now)).toBe("/week?view=month&month=2027-01&day=2027-01-05");
  });
  it("changing the view keeps you on the same stretch of time", () => {
    const t = switchTargets({ view: "week", monday: "2026-12-21", month: "2026-12", today: "2026-12-17" });
    expect(t.week).toEqual({ view: "week", week: "2026-12-21" });
    expect(t.list).toEqual({ view: "list", week: "2026-12-21" });
    expect(t.month).toEqual({ view: "month", month: "2026-12" });
    // a week that straddles two months belongs to the month of its Thursday
    expect(switchTargets({ view: "week", monday: "2026-11-30", month: "2026-12", today: "2026-12-17" }).month.month).toBe("2026-12");
    expect(switchTargets({ view: "week", monday: "2026-12-28", month: "2026-12", today: "2026-12-17" }).month.month).toBe("2026-12"); // Thursday is 31 Dec
    // but this week's own month is the month of today
    expect(switchTargets({ view: "week", monday: "2026-12-28", month: "2026-12", today: "2027-01-01" }).month.month).toBe("2027-01");
  });
  it("from the month: the week of the opened day, else this week (this month), else the week of the 1st", () => {
    const base = { view: "month" as const, monday: "2026-12-14", month: "2026-12", today: "2026-12-17" };
    expect(switchTargets({ ...base, selectedDay: "2026-12-25" }).week.week).toBe("2026-12-21");
    expect(switchTargets(base).week.week).toBe("2026-12-14");
    expect(switchTargets({ ...base, month: "2027-02" }).week.week).toBe("2027-02-01");
    expect(switchTargets({ ...base, month: "2027-03" }).list.week).toBe("2027-03-01");
    expect(switchTargets({ ...base, month: "2027-03", selectedDay: "2026-12-25" }).week.week).toBe("2027-03-01"); // a day of another month is ignored
  });
});

describe("words", () => {
  it("empty states are plain and true for the tense of the page", () => {
    expect(emptyWords("week", "current")).toBe("Nothing is planned this week. Write a post and press Schedule: it shows up here at its time.");
    expect(emptyWords("week", "past")).toBe("Nothing was scheduled or sent in that week.");
    expect(emptyWords("month", "future")).toBe("Nothing is scheduled for that month yet.");
    expect(DAY_EMPTY_WORDS).toBe("Nothing on this day.");
  });
  it("what is scheduled after this month", () => {
    expect(laterAfterMonth(0)).toBeNull();
    expect(laterAfterMonth(1)).toBe("1 more post is scheduled after this month.");
    expect(laterAfterMonth(4)).toBe("4 more posts are scheduled after this month.");
  });
  it("the 'reload' line only when something is being sent or checked", () => {
    expect(hasMovingChip([{ state: "scheduled" }, { state: "live" }, { state: "failed" }])).toBe(false);
    for (const s of ["publishing", "unknown", "retrying"] as const) expect(hasMovingChip([{ state: "live" }, { state: s }])).toBe(true);
  });
});
