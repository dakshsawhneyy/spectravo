import { createElement as h } from "react";
import { readFileSync, readdirSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MonthCalendar, WeekCalendar } from "@/components/calendar/calendar-screen";
import { CalChipView } from "@/components/calendar/chip";
import { DayPanel, MonthGridView, OutsideLane } from "@/components/calendar/month-grid";
import { CalSwitch, CalToolbar } from "@/components/calendar/toolbar";
import { WeekGridView } from "@/components/calendar/week-grid";
import { weekRange, type WeekOptions, type WeekRowInput } from "@/lib/week-view";
import { buildMonthGrid, buildWeekGrid, calHref, loginMarker, monthRange, switchTargets, toChip } from "@/lib/week-view-calendar";

// S-188: what the calendar looks like as HTML, with no database and no browser. Every chip is a link to its post; every state word is the shared one.
const NOW = new Date("2026-12-17T08:00:00Z"); // Thursday; 13:30 in Kolkata
const OPTS: WeekOptions = { timeZone: "Asia/Kolkata", now: NOW, graceMinutes: 15, maxAttempts: 4 };
const NOW_KEY = { monday: "2026-12-14", month: "2026-12" };

function row(variantId: string, iso: string, over: Partial<WeekRowInput> = {}): WeekRowInput {
  return {
    variantId, postId: `p-${variantId}`, platform: "bluesky", status: "scheduled", body: `Post ${variantId}\nsecond line`, at: new Date(iso), externalUrl: null,
    scheduledAt: new Date(iso), scheduledTimezone: "Asia/Kolkata", retryAt: null, attemptStatus: null, attemptError: null, attemptCount: 0, ...over,
  };
}
const rows = [
  row("a", "2026-12-14T03:30:00Z", { status: "published", externalUrl: "https://bsky.app/profile/t/post/1" }), // Mon 09:00
  row("b", "2026-12-15T09:00:00Z", { platform: "linkedin", status: "failed", attemptStatus: "failed", attemptError: "LinkedIn refused this post. Nothing was posted.", attemptCount: 1 }), // Tue 14:30
  row("c", "2026-12-17T08:10:00Z", { platform: "x", status: "publishing", attemptStatus: "started" }), // Thu 13:40
  row("d", "2026-12-18T09:00:00Z"), // Fri 14:30
  row("e", "2026-12-18T09:00:00Z", { platform: "x" }),
  row("f", "2026-12-19T04:00:00Z", { platform: "linkedin" }), // Sat 09:30
];
const range = weekRange({ now: NOW, timeZone: "Asia/Kolkata" });
const marker = loginMarker({ platform: "linkedin", status: "active", hardExpiresAt: new Date("2026-12-19T08:30:00Z") }, NOW, "Asia/Kolkata"); // Sat 14:00
const grid = buildWeekGrid({ rows, range, now: NOW, opts: OPTS, marker });
const html = renderToStaticMarkup(h(WeekGridView, { grid, label: range.label }));
const chipsIn = (markup: string) => [...markup.matchAll(/<a [^>]*data-testid="cal-chip"[^>]*>[\s\S]*?<\/a>/g)].map((m) => m[0]);

describe("the week grid, rendered", () => {
  it("one chip per post variant, each a link to the post page", () => {
    const chips = chipsIn(html);
    expect(chips).toHaveLength(rows.length);
    for (const r of rows) {
      const mine = chips.filter((c) => c.includes(`data-id="${r.variantId}"`));
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatch(new RegExp(`^<a [^>]*href="/posts/p-${r.variantId}"`));
    }
  });
  it("a chip shows the platform mark, the time in the person's zone, the state word and the first line", () => {
    const d = chipsIn(html).find((c) => c.includes('data-id="d"'))!;
    expect(d).toContain('href="#i-bluesky"');
    expect(d).toMatch(/<time class="cc-time num" dateTime="2026-12-18T09:00:00.000Z">14:30<\/time>/);
    expect(d).toContain('<span class="cc-state" data-testid="cal-state">Scheduled</span>');
    expect(d).toContain('<span class="cc-text">Post d</span>');
    expect(d).not.toContain("second line");
    expect(d).toContain('aria-label="14:30 Scheduled Post d. Bluesky, Friday 18 December"');
  });
  it("the state word is the shared one, in every state on screen", () => {
    const words = chipsIn(html).map((c) => /data-testid="cal-state">([^<]*)</.exec(c)![1]);
    expect(words.sort()).toEqual(["Failed", "Live", "Publishing", "Scheduled", "Scheduled", "Scheduled"]);
    for (const c of chipsIn(html)) expect(c).toMatch(/data-state="(scheduled|live|failed|publishing)"/);
  });
  it("seven days, Monday first, in page order, each in its own section; today is marked; the chips of a day sit in time order", () => {
    const days = [...html.matchAll(/data-testid="cal-day" data-ymd="([\d-]+)"/g)].map((m) => m[1]);
    expect(days).toEqual(["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"]);
    expect(html.match(/data-today="true"/g)).toHaveLength(1);
    expect(/<section class="cal-day" id="day-2026-12-17"[^>]*data-today="true"/.test(html)).toBe(true);
    const friday = /id="day-2026-12-18"[\s\S]*?<\/section>/.exec(html)![0];
    expect([...friday.matchAll(/data-id="(\w+)"/g)].map((m) => m[1])).toEqual(["d", "e"]); // bluesky before x at the same minute
  });
  it("the hour axis and the today line", () => {
    expect(html).toMatch(/<div class="cal-hr num">08:00<\/div>/);
    expect(html).toMatch(/<div class="cal-hr num">18:00<\/div>/);
    expect(html).not.toMatch(/<div class="cal-hr num">(07|19):00<\/div>/);
    const now = /data-testid="cal-now"/.exec(html);
    expect(now).not.toBeNull();
    expect(html.match(/data-testid="cal-now"/g)).toHaveLength(1); // one line, in today's column only
    expect(/data-testid="cal-day" data-ymd="2026-12-14"/.test(html)).toBe(true);
    const monday = /id="day-2026-12-14"[\s\S]*?<\/section>/.exec(html)![0];
    expect(monday).not.toContain("cal-now");
    expect(/id="day-2026-12-17"[\s\S]*?data-hour="13"[^>]*>\s*<span class="cal-now" style="top:50%"/.test(html)).toBe(true); // 13:30
  });
  it("the day the LinkedIn login ends has the marker, once, in its hour, in words", () => {
    expect(html.match(/data-testid="login-ends"/g)).toHaveLength(1);
    const saturday = /id="day-2026-12-19"[\s\S]*?<\/section>/.exec(html)![0];
    expect(saturday).toContain("LinkedIn login ends");
    expect(saturday).toMatch(/data-hour="14"[^>]*data-has="true">[\s\S]*?LinkedIn login ends<\/strong> <span class="num">14:00<\/span>/);
  });
  it("an empty day says so in plain words (shown only in the phone agenda), and is marked empty", () => {
    const wed = /id="day-2026-12-16"[\s\S]*?<\/section>/.exec(html)![0];
    expect(wed).toContain('data-empty="true"');
    expect(wed).toContain('<p class="cal-none">Nothing on this day.</p>');
    expect(/id="day-2026-12-18"[^>]*data-empty/.test(html)).toBe(false);
  });
  it("it is plain markup for the keyboard: wrapped for the arrow keys, nothing with a tabindex, no button, no form", () => {
    expect(html).toContain('data-cal-keys="" data-week-step="0"');
    expect(html).not.toMatch(/tabindex/i);
    expect(html).not.toMatch(/<button|<form|<input|onclick|contenteditable|draggable/i);
    for (const c of chipsIn(html)) expect(c).toMatch(/data-cal-chip=""/);
    expect(html.match(/<a /g)).toHaveLength(chipsIn(html).length); // the only links are the chips; no link inside a link
  });
  it("the days of the grid know their column for the arrow keys", () => {
    const d = chipsIn(html).find((c) => c.includes('data-id="d"'))!;
    expect(d).toContain('data-day="4"');
    expect(d).toContain('data-min="870"');
  });
});

describe("the month grid, rendered", () => {
  const mrange = monthRange({ now: NOW, timeZone: "Asia/Kolkata" });
  const many = [...Array.from({ length: 5 }, (_, i) => row(`m${i}`, `2026-12-18T0${i + 3}:00:00Z`, { platform: i % 2 ? "x" : "bluesky" })), row("solo", "2026-12-22T05:00:00Z"), row("three1", "2026-12-23T05:00:00Z"), row("three2", "2026-12-23T06:00:00Z"), row("three3", "2026-12-23T07:00:00Z")];
  const mgrid = buildMonthGrid({ rows: many, range: mrange, opts: OPTS, marker });
  const dayHrefs = Object.fromEntries(mrange.days.map((d) => [d, `${calHref({ view: "month", month: mrange.month, day: d }, NOW_KEY)}#cal-day`]));
  const mhtml = renderToStaticMarkup(h(MonthGridView, { grid: mgrid, range: mrange, dayHrefs, selected: "2026-12-18" }));
  const cellOf = (ymd: string) => new RegExp(`<div class="cal-mcell" id="day-${ymd}"[\\s\\S]*?<div class="cal-mchips">[\\s\\S]*?</div></div>`).exec(mhtml)![0];

  it("whole weeks: 35 day cells for December 2026, seven weekday heads, Monday first", () => {
    expect(mhtml.match(/data-testid="cal-mday"/g)).toHaveLength(35);
    expect([...mhtml.matchAll(/<span>(\w{3})<\/span>/g)].map((m) => m[1])).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
    expect(mhtml).toContain('data-week-step="7"');
  });
  it("a day with five posts shows three chips and '+2 more' that opens that day; the three are the earliest", () => {
    const cell = cellOf("2026-12-18");
    expect(chipsIn(cell).map((c) => /data-id="(\w+)"/.exec(c)![1])).toEqual(["m0", "m1", "m2"]);
    expect(cell).toMatch(/<a class="cal-more" data-testid="cal-more" href="\/week\?view=month&amp;day=2026-12-18#cal-day">\+2 more<span class="sr-only"> on Friday 18 December<\/span><\/a>/);
  });
  it("three posts: all three, no 'more'; one post: no 'more'; no posts: nothing", () => {
    expect(chipsIn(cellOf("2026-12-23"))).toHaveLength(3);
    expect(cellOf("2026-12-23")).not.toContain("cal-more");
    expect(cellOf("2026-12-22")).not.toContain("cal-more");
    expect(chipsIn(cellOf("2026-12-22"))).toHaveLength(1);
    expect(chipsIn(cellOf("2026-12-24"))).toHaveLength(0);
  });
  it("every day is a link that opens the day (for the phone, where there are dots instead of chips), with the date and the count in words", () => {
    expect(mhtml).toContain('aria-label="18, Friday 18 December: 5 posts"');
    expect(mhtml).toContain('aria-label="22, Tuesday 22 December: 1 post"');
    expect(mhtml).toContain('aria-label="24, Thursday 24 December: nothing planned"');
    expect(mhtml).toContain('aria-label="17, Thursday 17 December, today: nothing planned"');
    const link = /<a class="cal-mday" aria-label="18, Friday 18 December: 5 posts"[^>]*href="([^"]+)"/.exec(mhtml)!;
    expect(link[1]).toBe("/week?view=month&amp;day=2026-12-18#cal-day");
  });
  it("one dot per post (four at most, then a plus), coloured by the state", () => {
    const dots = (ymd: string) => /<span class="cal-dots"[^>]*>([\s\S]*?)<\/span>/.exec(new RegExp(`id="day-${ymd}"[\\s\\S]*?cal-dots[^>]*>[\\s\\S]*?</span>`).exec(mhtml)![0] + "</span>")?.[0] ?? "";
    expect((dots("2026-12-18").match(/<i /g) ?? []).length).toBe(4);
    expect(dots("2026-12-18")).toContain("<b>+</b>");
    const own = renderToStaticMarkup(h(MonthGridView, { grid: buildMonthGrid({ rows, range: mrange, opts: OPTS }), range: mrange, dayHrefs, selected: null })); // a, b, c ... in their own states
    expect(/id="day-2026-12-15"[\s\S]*?<i data-state="([a-z]+)"/.exec(own)![1]).toBe("failed"); // the dot says what the chip says (b is the failed post)
    expect(/id="day-2026-12-14"[\s\S]*?<i data-state="([a-z]+)"/.exec(own)![1]).toBe("live");
    expect((dots("2026-12-23").match(/<i /g) ?? []).length).toBe(3);
    expect(dots("2026-12-23")).not.toContain("<b>");
  });
  it("the opened day is marked, today is marked, days of other months are marked", () => {
    expect(mhtml).toMatch(/id="day-2026-12-18"[^>]*data-selected="true"/);
    expect(mhtml.match(/data-selected="true"/g)).toHaveLength(1);
    expect(mhtml).toMatch(/id="day-2026-12-17"[^>]*data-today="true"/);
    expect(mhtml).toMatch(/id="day-2026-11-30"[^>]*data-out="true"/);
    expect(mhtml.match(/data-out="true"/g)).toHaveLength(4);
  });
  it("the login marker is on its day only", () => {
    expect(mhtml.match(/data-testid="login-ends"/g)).toHaveLength(1);
    expect(/id="day-2026-12-19"[\s\S]*?LinkedIn login ends/.test(mhtml)).toBe(true);
    expect(chipsIn(mhtml).length).toBeGreaterThan(0);
    expect(mhtml).not.toMatch(/<button|<form|<input|tabindex|draggable/i);
  });
  it("the day under the grid: every post of that day, as links, in time order; an empty day says so", () => {
    const cells = mgrid.weeks.flat();
    const fri = cells.find((c) => c.ymd === "2026-12-18")!;
    const panel = renderToStaticMarkup(h(DayPanel, { ymd: "2026-12-18", chips: fri.chips, matched: fri.count, posts: fri.posts, marker: null, weekHref: "/week?week=2026-12-14#day-2026-12-18", closeHref: "/week?view=month", emptyWords: "Nothing on this day." }));
    expect(panel).toContain('data-testid="cal-day-panel" data-ymd="2026-12-18"');
    expect(panel).toContain("Friday 18 December");
    expect(panel).toContain(">5 posts<");
    expect(chipsIn(panel)).toHaveLength(5);
    expect(chipsIn(panel).every((c) => !c.includes("data-cal-chip"))).toBe(true); // not part of the arrow keys of the grid
    expect(panel).toContain('href="/week?week=2026-12-14#day-2026-12-18"');
    expect(panel).toContain('href="/week?view=month"');
    const none = renderToStaticMarkup(h(DayPanel, { ymd: "2026-12-24", chips: [], matched: 0, posts: 0, marker: null, weekHref: "/week", closeHref: "/week?view=month", emptyWords: "Nothing on this day." }));
    expect(none).toContain("No posts");
    expect(none).toContain('<p class="empty">Nothing on this day.</p>');
  });
});

describe("posts that belong to no day on screen", () => {
  it("are listed with their own date, every one, in plain words; none is placed on a day", () => {
    const old = [row("old1", "2026-12-07T04:00:00Z", { status: "failed", attemptStatus: "failed", attemptError: "Nothing was posted.", attemptCount: 1 }), row("old2", "2026-12-08T04:00:00Z", { status: "paused" })];
    const g = buildWeekGrid({ rows: old, range, now: NOW, opts: OPTS });
    expect(g.columns.flatMap((c) => c.chips)).toEqual([]);
    const out = renderToStaticMarkup(h(OutsideLane, { chips: g.outside, unit: "week" }));
    expect(out).toContain("From other days");
    expect(out).toContain("(2)");
    expect(out).toContain("These are not on a day of this week, so they are listed here with their own date. Nothing is hidden.");
    expect(out).toContain("Mon 7 Dec, 09:30");
    expect(out).toContain("Tue 8 Dec, 09:30");
    expect(chipsIn(out)).toHaveLength(2);
    expect(renderToStaticMarkup(h(OutsideLane, { chips: [], unit: "week" }))).toBe("");
    // S-219 N5: the lane is told its own true count; when it is more than the chips, the words carry the true numbers and never say "Nothing is hidden"
    const cut = renderToStaticMarkup(h(OutsideLane, { chips: g.outside, count: 4, unit: "week" }));
    expect(cut).not.toContain("Nothing is hidden");
    expect(cut).toContain("Only the newest are listed here.");
    expect(cut).toContain("showing the newest 2 of 4");
    expect(cut).not.toContain("there are more");
    // S-220 T5 (mutant W12: `chips.length < total - 1`): a lane cut by exactly ONE line is a cut, and never says "Nothing is hidden"
    const oneCut = renderToStaticMarkup(h(OutsideLane, { chips: g.outside, count: 3, unit: "week" }));
    expect(oneCut).not.toContain("Nothing is hidden");
    expect(oneCut).toContain("Only the newest are listed here.");
    expect(oneCut).toContain("showing the newest 2 of 3");
    // a count equal to the chips is not a cut; a count the lane was not given is not a cut either
    expect(renderToStaticMarkup(h(OutsideLane, { chips: g.outside, count: 2, unit: "week" }))).toContain("Nothing is hidden.");
    // no line read at all: the lane still shows, and says how many are not shown
    const none = renderToStaticMarkup(h(OutsideLane, { chips: [], count: 3, unit: "week" }));
    expect(none).toContain("From other days");
    expect(none).toContain("(3 not shown)");
    expect(none).toContain("3 lines from other days are not shown.");
    expect(none).not.toContain("Nothing is hidden");
    expect(chipsIn(none)).toHaveLength(0);
  });
});

// S-197 L3 (S-192 axe finding): WCAG 2.5.3 Label in Name. A voice-control user says what they SEE, so the words drawn on a link must be inside its accessible name.
// The check reads the markup the way axe's label-content-name-mismatch rule does: the drawn text (no icons, nothing aria-hidden), whitespace collapsed, lower case,
// must be contained in the aria-label.
describe("Label in Name: what is drawn on a chip or a day link is inside its accessible name (WCAG 2.5.3)", () => {
  const drawn = (inner: string) =>
    inner
      .replace(/<svg[\s\S]*?<\/svg>/g, "")
      .replace(/<(\w+)[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/\1>/g, "")
      .replace(/<[^>]+>/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  const pairs = (markup: string, cls: string) =>
    [...markup.matchAll(new RegExp(`<a class="${cls}"[^>]*aria-label="([^"]*)"[^>]*>([\\s\\S]*?)</a>`, "g"))].map((m) => ({ name: m[1].replace(/\s+/g, " ").toLowerCase(), visible: drawn(m[2]), raw: m[2] }));
  const lane = renderToStaticMarkup(h(OutsideLane, { chips: buildWeekGrid({ rows: [row("old1", "2026-12-07T04:00:00Z", { status: "failed", attemptStatus: "failed", attemptError: "Nothing was posted.", attemptCount: 1 })], range, now: NOW, opts: OPTS }).outside, unit: "week" }));
  const mrange = monthRange({ now: NOW, timeZone: "Asia/Kolkata" });
  const mhtml = renderToStaticMarkup(h(MonthGridView, { grid: buildMonthGrid({ rows, range: mrange, opts: OPTS, marker }), range: mrange, dayHrefs: Object.fromEntries(mrange.days.map((d) => [d, `/week?view=month&day=${d}`])), selected: null }));

  it("every chip of the week grid, the month and the lane (with its date) starts from the words it draws", () => {
    const all = [...pairs(html, "cal-chip"), ...pairs(mhtml, "cal-chip"), ...pairs(lane, "cal-chip")];
    expect(all.length).toBeGreaterThanOrEqual(rows.length + 1);
    for (const c of all) {
      expect(c.visible.length, c.raw).toBeGreaterThan(0);
      expect(c.name, `name "${c.name}" must contain what is drawn "${c.visible}"`).toContain(c.visible);
    }
  });
  it("every day link of the month (a plain number, and the first of a month with its month word) says its drawn words first", () => {
    const days = pairs(mhtml, "cal-mday");
    expect(days).toHaveLength(35);
    for (const d of days) expect(d.name, `name "${d.name}" must contain "${d.visible}"`).toContain(d.visible);
    for (const d of days) expect(d.name.startsWith(d.visible), `name "${d.name}" must START with "${d.visible}" (the long date comes after)`).toBe(true);
    expect(days.some((d) => d.visible === "30 nov")).toBe(true); // the month word is drawn on the first cell and on the first of a month
    expect(days.some((d) => d.visible === "1 jan")).toBe(true);
    expect(days.some((d) => /^\d+$/.test(d.visible))).toBe(true);
  });
});

describe("the switch and the toolbar", () => {
  const t = switchTargets({ view: "week", monday: "2026-12-14", month: "2026-12", today: "2026-12-17" });
  it("Week, Month, List: three links, the open one marked, each with its address", () => {
    const out = renderToStaticMarkup(h(CalSwitch, { view: "month", targets: t, now: NOW_KEY }));
    expect([...out.matchAll(/<a [^>]*href="([^"]+)"[^>]*>(\w+)<\/a>/g)].map((m) => [m[2], m[1]])).toEqual([["Week", "/week"], ["Month", "/week?view=month"], ["List", "/week?view=list"]]);
    expect(out.match(/aria-current="page"/g)).toHaveLength(1);
    expect(/aria-current="page"[^>]*data-testid="cal-tab-month"/.test(out)).toBe(true);
  });
  it("earlier, today and later are links with names a screen reader can read", () => {
    const out = renderToStaticMarkup(h(CalToolbar, { title: "14 - 20 Dec 2026", isCurrent: true, currentWord: "This week", prev: "/week?week=2026-12-07", next: "/week?week=2026-12-21", today: "/week", unit: "week", zone: "Asia/Kolkata", children: h("span", null, "switch") }));
    expect(out).toContain('aria-label="Earlier week" data-testid="cal-earlier" href="/week?week=2026-12-07"');
    expect(out).toContain('aria-label="Later week" data-testid="cal-later" href="/week?week=2026-12-21"');
    expect(out).toMatch(/aria-current="date"[^>]*href="\/week">Today<\/a>/);
    expect(out).toContain("This week");
    expect(out).toContain("Your schedule in <strong>Asia/Kolkata</strong>. Weeks start on Monday.");
    expect(out).toContain('href="/settings"');
  });
});

describe("the whole screens", () => {
  const targets = switchTargets({ view: "week", monday: "2026-12-14", month: "2026-12", today: "2026-12-17" });
  const base = { targets, nowKey: NOW_KEY, lines: { needs: null, unsure: null, looked: null }, listHref: "/week?view=list", later: null, truncatedLine: null, laneMatched: 0, hasAnyPost: true, moving: false };
  it("a week with nothing in it says so in plain words (this week, a past week, a future week) and still shows the grid", () => {
    const empty = buildWeekGrid({ rows: [], range, now: NOW, opts: OPTS });
    const out = renderToStaticMarkup(h(WeekCalendar, { ...base, range, grid: empty, marker: null }));
    expect(out).toContain("Nothing is planned this week. Write a post and press Schedule: it shows up here at its time.");
    expect(out).toContain('data-testid="cal-week"');
    const past = weekRange({ now: NOW, timeZone: "Asia/Kolkata", param: "2026-12-07" });
    expect(renderToStaticMarkup(h(WeekCalendar, { ...base, range: past, grid: buildWeekGrid({ rows: [], range: past, now: NOW, opts: OPTS }), marker: null }))).toContain("Nothing was scheduled or sent in that week.");
    const future = weekRange({ now: NOW, timeZone: "Asia/Kolkata", param: "2027-01-04" });
    expect(renderToStaticMarkup(h(WeekCalendar, { ...base, range: future, grid: buildWeekGrid({ rows: [], range: future, now: NOW, opts: OPTS }), marker: null }))).toContain("Nothing is scheduled for that week yet.");
  });
  it("someone who has never written a post gets the three steps and a button, not an empty grid", () => {
    const empty = buildWeekGrid({ rows: [], range, now: NOW, opts: OPTS });
    const out = renderToStaticMarkup(h(WeekCalendar, { ...base, hasAnyPost: false, range, grid: empty, marker: null }));
    expect(out).toContain("Nothing here yet. This is how it works.");
    expect(out).toContain("Write your first post");
    expect(out).not.toContain("cal-week");
  });
  it("the lines at the top (what failed, what is not sure) are the list's own sentences, with a way to the list", () => {
    const lines = { needs: "1 post failed. Nothing was posted for it.", unsure: "1 post was not confirmed by its platform. It may or may not be live. Open it and tell Spectravo what you found.", looked: null };
    const out = renderToStaticMarkup(h(WeekCalendar, { ...base, lines, range, grid, marker }));
    expect(out).toContain("1 post failed. Nothing was posted for it.");
    expect(out).toContain('data-testid="needs-check"');
    expect(out).toContain('href="/week?view=list"');
  });
  it("things the list also says: more posts later, and the reload line only when something is moving", () => {
    const out = renderToStaticMarkup(h(WeekCalendar, { ...base, later: "3 more posts are scheduled after this week.", moving: true, range, grid, marker }));
    expect(out).toContain("3 more posts are scheduled after this week.");
    expect(out).toContain("See next week");
    expect(out).toContain("This screen does not refresh by itself: reload it to see the latest.");
    expect(renderToStaticMarkup(h(WeekCalendar, { ...base, range, grid, marker }))).not.toContain("does not refresh");
    expect(renderToStaticMarkup(h(WeekCalendar, { ...base, range, grid, marker }))).toContain("Drafts and cancelled posts are not on this screen");
  });
  it("the month screen: tap-a-day line without a day, the day panel with one; 'this month' and 'See next month'", () => {
    const mrange = monthRange({ now: NOW, timeZone: "Asia/Kolkata" });
    const mgrid = buildMonthGrid({ rows, range: mrange, opts: OPTS, marker });
    const noDay = renderToStaticMarkup(h(MonthCalendar, { ...base, range: mrange, grid: mgrid, selected: null, selectedChips: [], selectedMatched: 0, selectedPosts: 0, selectedMarker: null, weekOf: (d: string) => `/week#day-${d}`, later: "2 more posts are scheduled after this month." }));
    expect(noDay).toContain("Tap a day to see its posts.");
    expect(noDay).not.toContain("cal-day-panel");
    expect(noDay).toContain("This month");
    expect(noDay).toContain("December 2026");
    expect(noDay).toContain("See next month");
    expect(noDay).toContain('href="/week?view=month&amp;month=2027-01"');
    expect(noDay).toContain('href="/week?view=month&amp;month=2026-11"');
    const sat = mgrid.weeks.flat().find((c) => c.ymd === "2026-12-19")!;
    const withDay = renderToStaticMarkup(h(MonthCalendar, { ...base, range: mrange, grid: mgrid, selected: "2026-12-19", selectedChips: sat.chips, selectedMatched: sat.count, selectedPosts: sat.posts, selectedMarker: sat.marker, weekOf: (d: string) => `/week#day-${d}` }));
    expect(withDay).toContain('data-testid="cal-day-panel"');
    expect(withDay).not.toContain("Tap a day");
    expect(withDay.match(/data-testid="login-ends"/g)).toHaveLength(2); // in its cell and in the opened day
  });
});

describe("a chip alone", () => {
  it("a post nobody can name a platform for still has a chip (a plain dot instead of a mark)", () => {
    const chip = toChip(row("np", "2026-12-18T09:00:00Z", { platform: null }), OPTS);
    const out = renderToStaticMarkup(h(CalChipView, { chip, dayIndex: 4 }));
    expect(out).toContain("cc-unknown");
    expect(out).toContain("A platform, Friday 18 December");
  });
  it("is the same link in the grid, the panel and the lane", () => {
    const chip = toChip(row("same", "2026-12-18T09:00:00Z"), OPTS);
    for (const props of [{ chip, dayIndex: 1 }, { chip, arrows: false }, { chip, arrows: false, dated: true }]) expect(renderToStaticMarkup(h(CalChipView, props))).toContain('href="/posts/p-same"');
  });
});

describe("the calendar writes nothing", () => {
  const files = [
    "src/app/week/page.tsx",
    "src/lib/week-view-calendar.ts",
    "src/lib/week-view-keys.ts",
    "src/lib/week-view-load.ts",
    ...readdirSync("src/components/calendar").filter((f) => /\.(ts|tsx)$/.test(f) && !f.endsWith(".test.ts")).map((f) => `src/components/calendar/${f}`),
  ];
  const source = (f: string) => readFileSync(f, "utf8");
  it("names the files it checks (so a new file is not skipped)", () => {
    expect(files.length).toBeGreaterThanOrEqual(11);
    expect(files).toContain("src/components/calendar/week-grid.tsx");
    expect(files).toContain("src/components/calendar/cal-keys.tsx");
  });
  it("no Server Action, no form, no button that submits, no fetch, no storage, no drag and drop", () => {
    for (const f of files) {
      const s = source(f);
      expect(s, f).not.toMatch(/["']use server["']/);
      expect(s, f).not.toMatch(/<form|<input|<textarea|<select|type="submit"|formAction|\baction=/);
      expect(s, f).not.toMatch(/\bfetch\(|XMLHttpRequest|sendBeacon|localStorage|sessionStorage|document\.cookie/);
      expect(s, f).not.toMatch(/draggable|onDrag|onDrop|dataTransfer/);
      expect(s, f).not.toMatch(/from "@\/app\/actions"|from "@\/lib\/(schedule|move-to-scheduled|drafts|compose|copies)"/);
    }
  });
  it("the only database reads are selects; no insert, update or delete in any of them", () => {
    for (const f of files) expect(source(f), f).not.toMatch(/\b(insert\s+into|update\s+\w+\s+set|delete\s+from|truncate|drop\s+table|alter\s+table)\b/i);
    const load = source("src/lib/week-view-load.ts");
    expect([...load.matchAll(/\.query\(\s*\n?\s*"([^"]+)"/g)].map((m) => m[1].split(" ")[0])).toEqual(["select"]);
    const page = source("src/app/week/page.tsx");
    expect([...page.matchAll(/\.query\(\s*"([^"]+)"/g)].map((m) => m[1].split(" ")[0])).toEqual(["select"]);
  });
  it("the only client code is the arrow-key wrapper", () => {
    const client = files.filter((f) => /^\s*["']use client["']/.test(source(f)));
    expect(client).toEqual(["src/components/calendar/cal-keys.tsx"]);
  });
  it("it uses the one shared function for state words: no state word is written in the calendar", () => {
    for (const f of files) {
      const s = source(f);
      expect(s, f).not.toMatch(/label:\s*"(Scheduled|Live|Failed|Missed|Paused|Overdue|Queued|Retrying|Publishing|Not sure yet)"/);
    }
    expect(source("src/lib/week-view-calendar.ts")).toContain('from "@/lib/week-view"'); // toWeekRow -> describeVariant
    expect(source("src/lib/week-view-calendar.ts")).not.toMatch(/from "@\/lib\/status"/); // never imports or re-implements it directly
  });
  it("S-214 N4: the green 'now' line is under the chips (z-index 0, chips are positioned and come after it), so it never strikes through a chip's text", () => {
    const css = source("src/app/sv/sv-calendar.css");
    const now = /\.sv \.cal-now \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(now).toMatch(/position: absolute/);
    expect(now).toMatch(/z-index: 0;/);
    const chip = /\.sv \.cal-chip \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(chip).toMatch(/position: relative/);
    expect(chip).not.toMatch(/z-index/);
    // the line is the first child of its hour (pinned above, `data-hour="13"><span class="cal-now"`), so every chip of that hour comes after it and is drawn on top
  });
  it("every animation and transition of the calendar's CSS is switched off for prefers-reduced-motion", () => {
    const css = source("src/app/sv/sv-calendar.css");
    const calm = /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
    expect(calm).toMatch(/\.cal-chip \{ animation: none; transition: none; \}/);
    expect(calm).toMatch(/cc-state::before \{ animation: none; \}/);
    expect(calm).toMatch(/\.cal-mday \{ transition: none; \}/);
  });
});
