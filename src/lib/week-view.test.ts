import { describe, expect, it } from "vitest";
import { explainUnsure } from "@/providers/linkedin-errors";
import {
  FIRST_STEPS, WEEK_SECTIONS, addDays, buildWeek, countPosts, excerpt, laterLine, mondayOf, needsYouLine, safeHttpsLink, sectionOf, sectionWords, toWeekRow, visibleSections, weekHref, weekRange,
  type WeekRowInput,
} from "@/lib/week-view";

// M6 (S-146): the words and the grouping of the week screen. No database.
const THU_17_DEC = new Date("2026-12-17T08:00:00Z"); // a Thursday
const OPTS = { timeZone: "Asia/Kolkata", now: THU_17_DEC, graceMinutes: 15, maxAttempts: 4 };

function row(over: Partial<WeekRowInput> & { variantId: string }): WeekRowInput {
  return {
    postId: "p1", platform: "bluesky", status: "scheduled", body: "Shipped the week view", at: new Date("2026-12-18T09:00:00Z"), externalUrl: null,
    scheduledAt: new Date("2026-12-18T09:00:00Z"), scheduledTimezone: "Asia/Kolkata", retryAt: null, attemptStatus: null, attemptError: null, attemptCount: 0, ...over,
  };
}

describe("which week", () => {
  it("a Thursday belongs to the week that starts on the Monday before it", () => {
    const r = weekRange({ now: THU_17_DEC, timeZone: "UTC" });
    expect(r.monday).toBe("2026-12-14");
    expect(r.label).toBe("14 - 20 Dec 2026");
    expect(r.isCurrent).toBe(true);
    expect(r.start.toISOString()).toBe("2026-12-14T00:00:00.000Z");
    expect(r.end.toISOString()).toBe("2026-12-21T00:00:00.000Z");
    expect(r.prev).toBe("2026-12-07");
    expect(r.next).toBe("2026-12-21");
  });
  it("a Sunday still belongs to the week before it, and a Monday starts a new one", () => {
    expect(weekRange({ now: new Date("2026-12-20T23:59:00Z"), timeZone: "UTC" }).monday).toBe("2026-12-14");
    expect(weekRange({ now: new Date("2026-12-21T00:00:00Z"), timeZone: "UTC" }).monday).toBe("2026-12-21");
  });
  it("the week is the one on the person's own clock, not on UTC's", () => {
    // Sunday 20 Dec, 20:00 UTC is already Monday 21 Dec, 01:30 in India
    const now = new Date("2026-12-20T20:00:00Z");
    expect(weekRange({ now, timeZone: "UTC" }).monday).toBe("2026-12-14");
    const india = weekRange({ now, timeZone: "Asia/Kolkata" });
    expect(india.monday).toBe("2026-12-21");
    expect(india.start.toISOString()).toBe("2026-12-20T18:30:00.000Z"); // Monday 00:00 in India
  });
  it("a week with a clock change is an hour longer or shorter, not a broken week (New York, 1 Nov 2026)", () => {
    const r = weekRange({ now: new Date("2026-10-28T12:00:00Z"), timeZone: "America/New_York" });
    expect(r.monday).toBe("2026-10-26");
    expect((r.end.getTime() - r.start.getTime()) / 3_600_000).toBe(169);
  });
  it("any date in a week names it; a wrong or silly one falls back to this week", () => {
    expect(weekRange({ now: THU_17_DEC, timeZone: "UTC", param: "2026-12-09" }).monday).toBe("2026-12-07");
    for (const bad of ["", "tomorrow", "2026-13-40", "2026-02-30", "1999-01-01", "2200-01-01", "2026-12-9", "<script>"]) {
      expect(weekRange({ now: THU_17_DEC, timeZone: "UTC", param: bad }).monday).toBe("2026-12-14");
    }
  });
  it("says whether the week is past, current or future", () => {
    expect(weekRange({ now: THU_17_DEC, timeZone: "UTC", param: "2026-12-07" }).tense).toBe("past");
    expect(weekRange({ now: THU_17_DEC, timeZone: "UTC", param: "2026-12-21" }).tense).toBe("future");
    expect(weekRange({ now: THU_17_DEC, timeZone: "UTC", param: "2026-12-16" }).tense).toBe("current");
  });
  it("labels weeks that cross a month or a year", () => {
    expect(weekRange({ now: new Date("2026-12-30T12:00:00Z"), timeZone: "UTC" }).label).toBe("28 Dec 2026 - 3 Jan 2027");
    expect(weekRange({ now: new Date("2026-12-02T12:00:00Z"), timeZone: "UTC" }).label).toBe("30 Nov - 6 Dec 2026");
  });
  it("calendar arithmetic does not care about clock changes", () => {
    expect(addDays("2026-03-08", 1)).toBe("2026-03-09");
    expect(addDays("2026-12-28", 7)).toBe("2027-01-04");
    expect(mondayOf("2026-12-20")).toBe("2026-12-14");
    expect(mondayOf("nope")).toBeNull();
  });
  it("the current week is plain /week; any other carries its Monday", () => {
    expect(weekHref("2026-12-14", "2026-12-14")).toBe("/week");
    expect(weekHref("2026-12-21", "2026-12-14")).toBe("/week?week=2026-12-21");
  });
});

describe("one row", () => {
  it("a scheduled post says when it goes out, in the person's zone, and links to our post page", () => {
    const r = toWeekRow(row({ variantId: "v1" }), OPTS);
    expect(r.state).toBe("scheduled");
    expect(r.label).toBe("Scheduled");
    expect(r.when).toBe("Goes out Fri, 18 Dec 2026, 14:30");
    expect(r.openHref).toBe("/posts/p1");
    expect(r.platformName).toBe("Bluesky");
    expect(r.detail).toBeNull();
    expect(r.platformLink).toBeNull();
  });
  it("a live post links to the platform's own page, but only an https address ever becomes a link", () => {
    const live = toWeekRow(row({ variantId: "v1", status: "published", externalUrl: "https://bsky.app/profile/x/post/abc", at: new Date("2026-12-15T09:00:00Z") }), OPTS);
    expect(live.state).toBe("live");
    expect(live.when).toBe("Went out Tue, 15 Dec 2026, 14:30");
    expect(live.platformLink).toEqual({ href: "https://bsky.app/profile/x/post/abc", text: "See it on Bluesky" });
    for (const bad of ["javascript:alert(1)", "http://insecure.example/x", "data:text/html,hi", "//evil.example", "not a url", ""]) {
      expect(toWeekRow(row({ variantId: "v2", status: "published", externalUrl: bad }), OPTS).platformLink).toBeNull();
    }
    expect(safeHttpsLink("https://bsky.app/x")).toBe("https://bsky.app/x");
    expect(safeHttpsLink(null)).toBeNull();
  });
  it("a failed post gives the plain reason and says nothing was posted", () => {
    const r = toWeekRow(row({ variantId: "v1", status: "failed", attemptStatus: "failed", attemptError: "Bluesky said the login is no longer valid. Nothing was posted.", attemptCount: 1, at: new Date("2026-12-15T09:00:00Z") }), OPTS);
    expect(r.state).toBe("failed");
    expect(r.when).toBe("Was due Tue, 15 Dec 2026, 14:30");
    expect(r.detail).toContain("Bluesky said the login is no longer valid");
  });
  it("a missed post says it was NOT posted late, with the real grace window", () => {
    const r = toWeekRow(row({ variantId: "v1", status: "missed", at: new Date("2026-12-15T09:00:00Z") }), { ...OPTS, graceMinutes: 30 });
    expect(r.state).toBe("missed");
    expect(r.label).toBe("Missed");
    expect(r.detail).toContain("30 minutes");
    expect(r.detail).toContain("not posted late");
    expect(r.detail).toContain("Nothing was posted");
  });
  it("a paused post says its login stopped, that nothing was posted or lost, and what to do; the time is in the person's zone", () => {
    // S-163 (A3): its time AND the grace have passed, so the row says what reconnecting would do (Missed), in the same words as the post page.
    const past = toWeekRow(row({ variantId: "v1", status: "paused", platform: "x", at: new Date("2026-12-15T09:00:00Z"), scheduledAt: new Date("2026-12-15T09:00:00Z") }), OPTS);
    expect(past.state).toBe("paused");
    expect(past.label).toBe("Paused, would now be missed");
    expect(past.platformName).toBe("X");
    expect(past.when).toBe("Was due Tue, 15 Dec 2026, 14:30");
    expect(past.detail).toContain("your X login ended");
    expect(past.detail).toContain("it becomes Missed");
    expect(past.detail).toContain("never posted late");
    expect(past.detail).toContain("Nothing was posted");
    // still inside its time: plain Paused
    const soon = toWeekRow(row({ variantId: "v5", status: "paused", platform: "linkedin" }), OPTS);
    expect(soon.label).toBe("Paused");
    expect(soon.detail).toContain("Paused: your LinkedIn login ended.");
    expect(soon.detail).toContain("Reconnect LinkedIn to resume it");
    expect(soon.detail).toContain("nothing was lost");
    expect(past.openHref).toBe("/posts/p1");
    expect(past.platformLink).toBeNull();
    expect(past.reconnectLink).toEqual({ href: "/connect/x", text: "Reconnect X" });
    expect(toWeekRow(row({ variantId: "v3", status: "paused", platform: "bluesky" }), OPTS).reconnectLink).toEqual({ href: "/#connect", text: "Reconnect on the Posts page" });
    // only a paused row has one
    for (const status of ["scheduled", "published", "failed", "missed"]) expect(toWeekRow(row({ variantId: "v4", status, platform: "x" }), OPTS).reconnectLink, status).toBeNull();
    expect(toWeekRow(row({ variantId: "v2", status: "paused" }), OPTS).when).toBe("Due Fri, 18 Dec 2026, 14:30");
  });
  it("a scheduled post is shown in whatever zone the person chose, for the same moment", () => {
    const india = toWeekRow(row({ variantId: "v1" }), OPTS);
    const newYork = toWeekRow(row({ variantId: "v1" }), { ...OPTS, timeZone: "America/New_York" });
    const utc = toWeekRow(row({ variantId: "v1" }), { ...OPTS, timeZone: "UTC" });
    expect(india.when).toBe("Goes out Fri, 18 Dec 2026, 14:30");
    expect(newYork.when).toBe("Goes out Fri, 18 Dec 2026, 04:00");
    expect(utc.when).toBe("Goes out Fri, 18 Dec 2026, 09:00");
    expect(india.at.getTime()).toBe(newYork.at.getTime());
  });
  it("an overdue scheduled post is Queued and asks if the worker is running; a retrying one says when it tries again", () => {
    const overdue = toWeekRow(row({ variantId: "v1", at: new Date("2026-12-17T07:00:00Z"), scheduledAt: new Date("2026-12-17T07:00:00Z") }), OPTS);
    expect(overdue.state).toBe("queued");
    expect(overdue.late).toBe(true);
    expect(overdue.detail).toContain("Is Spectravo running?");
    const retry = toWeekRow(row({ variantId: "v2", retryAt: new Date("2026-12-17T09:00:00Z"), at: new Date("2026-12-17T09:00:00Z"), attemptStatus: "failed", attemptError: "Bluesky was busy.", attemptCount: 1 }), OPTS);
    expect(retry.state).toBe("retrying");
    expect(retry.when.startsWith("Next try ")).toBe(true);
  });
  it("a post whose answer was lost is 'Not sure yet', and a platform that is not known does not break the row", () => {
    const unsure = toWeekRow(row({ variantId: "v1", status: "publishing", attemptStatus: "unknown" }), OPTS);
    expect(unsure.state).toBe("unknown");
    expect(unsure.label).toBe("Not sure yet");
    const nameless = toWeekRow(row({ variantId: "v2", platform: null }), OPTS);
    expect(nameless.platformName).toBe("A platform");
    expect(nameless.platform).toBeNull();
  });
  it("the text is the first words of the post, on one line, with an ellipsis when long; an empty one is named", () => {
    expect(excerpt("hello\n\n  world   again")).toBe("hello world again");
    expect(excerpt("x".repeat(300)).length).toBe(140);
    expect(excerpt("x".repeat(300)).endsWith("\u2026")).toBe(true);
    expect(excerpt("   ")).toBe("Untitled draft");
  });
  it("hostile text stays text (the page escapes it; the row only carries a string)", () => {
    expect(toWeekRow(row({ variantId: "v1", body: "<img src=x onerror=alert(1)>" }), OPTS).text).toBe("<img src=x onerror=alert(1)>");
  });
});

describe("grouping and order", () => {
  const rows = [
    row({ variantId: "a", at: new Date("2026-12-19T09:00:00Z") }),
    row({ variantId: "b", at: new Date("2026-12-18T09:00:00Z") }),
    row({ variantId: "c", status: "published", at: new Date("2026-12-14T09:00:00Z"), externalUrl: "https://bsky.app/x/1" }),
    row({ variantId: "d", status: "published", at: new Date("2026-12-16T09:00:00Z"), externalUrl: "https://bsky.app/x/2" }),
    row({ variantId: "e", status: "failed", at: new Date("2026-12-15T09:00:00Z") }),
    row({ variantId: "f", status: "missed", at: new Date("2026-12-15T10:00:00Z") }),
    row({ variantId: "g", status: "draft" }),
    row({ variantId: "h", status: "cancelled" }),
    row({ variantId: "i", status: "publishing", attemptStatus: "started", at: new Date("2026-12-17T08:00:00Z") }),
  ];
  const w = buildWeek(rows, OPTS);
  it("puts each state in its section; drafts and cancelled posts are not on this screen", () => {
    expect(w.coming.map((r) => r.key)).toEqual(["i", "b", "a"]);
    expect(w.live.map((r) => r.key)).toEqual(["d", "c"]);
    expect(w.failed.map((r) => r.key)).toEqual(["e"]);
    expect(w.missed.map((r) => r.key)).toEqual(["f"]);
    expect(sectionOf("draft")).toBeNull();
    expect(sectionOf("cancelled")).toBeNull();
    expect(sectionOf("paused")).toBe("paused");
  });
  it("coming up is soonest first; the others newest first", () => {
    expect(w.coming[0].at.getTime()).toBeLessThan(w.coming[2].at.getTime());
    expect(w.live[0].at.getTime()).toBeGreaterThan(w.live[1].at.getTime());
  });
  it("the same moment on several platforms always lists them in the platform order (Bluesky, X, LinkedIn), whatever order the database gave", () => {
    const same = new Date("2026-12-18T09:00:00Z");
    const mixed = buildWeek([
      row({ variantId: "z-li", platform: "linkedin", at: same }),
      row({ variantId: "a-x", platform: "x", at: same }),
      row({ variantId: "m-bs", platform: "bluesky", at: same }),
    ], OPTS);
    expect(mixed.coming.map((r) => r.platform)).toEqual(["bluesky", "x", "linkedin"]);
  });
  it("always has the four sections, in the order of the questions; Paused is a fifth that only shows when something is in it", () => {
    expect(WEEK_SECTIONS).toEqual(["coming", "live", "failed", "missed", "paused", "late"]);
    expect(Object.keys(buildWeek([], OPTS))).toEqual(["coming", "live", "failed", "missed", "paused", "late"]);
    expect(visibleSections(buildWeek([], OPTS))).toEqual(["coming", "live", "failed", "missed"]);
    expect(visibleSections(buildWeek([row({ variantId: "p", status: "paused" })], OPTS))).toEqual(["coming", "live", "failed", "missed", "paused"]);
  });
  it("S-157: a scheduled post more than 15 minutes late is listed under Late (needs you), not Coming up; 14 minutes late is still Coming up", () => {
    const at = (minAgo: number) => new Date(THU_17_DEC.getTime() - minAgo * 60_000);
    const w = buildWeek([
      row({ variantId: "late", postId: "pl", at: at(16), scheduledAt: at(16) }),
      row({ variantId: "edge", postId: "pe", at: at(14), scheduledAt: at(14) }),
      row({ variantId: "fresh", postId: "pf", at: at(1), scheduledAt: at(1) }),
    ], OPTS);
    expect(w.late.map((r) => r.key)).toEqual(["late"]);
    expect(w.coming.map((r) => r.key).sort()).toEqual(["edge", "fresh"]);
    expect(w.late[0].detail).toBe("This will not be posted (it is more than 15 minutes late) and will show as Missed. Is Spectravo running?");
    expect(w.late[0].detail).not.toMatch(/worker/i);
    expect(visibleSections(w)).toEqual(["coming", "live", "failed", "missed", "late"]);
    expect(needsYouLine(0, 0, 0, countPosts(w.late))).toBe("1 post is late and will not be posted. Nothing was posted for it.");
    expect(needsYouLine(1, 0, 0, 2)).toBe("1 post failed and 2 posts are late and will not be posted. Nothing was posted for them.");
  });
});

describe("the words", () => {
  it("every section says what it is and, when empty, what would fill it; plain words, no jargon", () => {
    for (const s of WEEK_SECTIONS) {
      for (const tense of ["past", "current", "future"] as const) {
        const w = sectionWords(s, tense, 15);
        expect(w.title.length).toBeGreaterThan(2);
        expect(w.what.length).toBeGreaterThan(20);
        expect(w.empty.length).toBeGreaterThan(20);
        expect(`${w.what} ${w.empty}`).not.toMatch(/queue|worker|idempot|pg-boss|cron|webhook|payload|\bnull\b|undefined/i);
      }
    }
  });
  it("the empty 'Coming up' of this week teaches the one next step", () => {
    expect(sectionWords("coming", "current", 15).empty).toContain("Write a post");
    expect(sectionWords("coming", "current", 15).empty).toContain("Schedule");
  });
  it("the empty 'Live' of this week says what moves a post there; the empty 'Missed' names the real window", () => {
    expect(sectionWords("live", "current", 15).empty).toContain("moves here");
    expect(sectionWords("missed", "current", 45).empty).toContain("45 minutes");
  });
  it("a failure or a miss is never hidden behind a success: the top line counts them and says nothing was posted", () => {
    expect(needsYouLine(0, 0)).toBeNull();
    expect(needsYouLine(0, 0, 0)).toBeNull();
    expect(needsYouLine(0, 0, 1)).toBe("1 post is paused. Nothing was posted for it.");
    expect(needsYouLine(1, 2, 3)).toBe("1 post failed, 2 posts were missed and 3 posts are paused. Nothing was posted for them.");
    expect(needsYouLine(1, 0)).toBe("1 post failed. Nothing was posted for it.");
    expect(needsYouLine(2, 1)).toBe("2 posts failed and 1 post was missed. Nothing was posted for them.");
    expect(needsYouLine(0, 3)).toBe("3 posts were missed. Nothing was posted for them.");
  });
  it("counts what is scheduled after this week", () => {
    expect(laterLine(0)).toBeNull();
    expect(laterLine(1)).toBe("1 more post is scheduled after this week.");
    expect(laterLine(4)).toBe("4 more posts are scheduled after this week.");
  });
  it("a person with no posts is told the three steps", () => {
    expect(FIRST_STEPS).toHaveLength(3);
    expect(FIRST_STEPS.join(" ")).toContain("Schedule");
  });
});

// The three things a first-time reader gets wrong (S-150 review, W1-W4), pinned.
describe("first-time misreadings", () => {
  it("W1: a retrying row writes the time beside it and in its sentence in ONE zone, even when the post was scheduled in another", () => {
    const at = new Date("2026-12-17T09:00:00Z");
    const r = toWeekRow(
      row({ variantId: "v1", retryAt: at, at, scheduledTimezone: "America/New_York", attemptStatus: "failed", attemptError: "Bluesky was busy.", attemptCount: 1 }),
      { ...OPTS, timeZone: "UTC" },
    );
    expect(r.state).toBe("retrying");
    expect(r.when).toBe("Next try Thu, 17 Dec 2026, 09:00");
    expect(r.detail).toContain("try again at Thu, 17 Dec 2026, 09:00");
    expect(r.detail).not.toContain("04:00"); // the old text showed New York's clock here
    expect(r.zone).toBe("UTC");
  });
  it("W1: every row carries the zone its times are in", () => {
    expect(toWeekRow(row({ variantId: "v1" }), OPTS).zone).toBe("Asia/Kolkata");
    expect(toWeekRow(row({ variantId: "v1" }), { ...OPTS, timeZone: "America/New_York" }).zone).toBe("America/New_York");
  });
  it("W2: 'Not sure yet' does not promise that the screen updates itself, and still says not to post again", () => {
    const r = toWeekRow(row({ variantId: "v1", status: "publishing", attemptStatus: "unknown" }), OPTS);
    expect(r.label).toBe("Not sure yet");
    expect(r.detail).not.toMatch(/updates by itself/i);
    expect(r.detail).toContain("does not refresh by itself");
    expect(r.detail).toContain("reload");
    expect(r.detail).toContain("Please don't post it again until it says Live or Failed");
    expect(r.detail).toContain("Bluesky");
    expect(r.when).toBe("Sending now");
    expect(r.zone).toBeNull(); // no clock time on this line, so no zone beside it
  });
  it("W3: the top line counts posts, not platform lines", () => {
    const rows = [{ postId: "a" }, { postId: "a" }, { postId: "b" }];
    expect(countPosts(rows)).toBe(2);
    expect(countPosts([])).toBe(0);
    const sections = buildWeek(
      [
        row({ variantId: "v1", postId: "a", status: "failed", platform: "bluesky", attemptStatus: "failed", attemptError: "no", attemptCount: 1, at: new Date("2026-12-15T09:00:00Z") }),
        row({ variantId: "v2", postId: "a", status: "failed", platform: "linkedin", attemptStatus: "failed", attemptError: "no", attemptCount: 1, at: new Date("2026-12-15T09:00:00Z") }),
      ],
      OPTS,
    );
    expect(sections.failed).toHaveLength(2);
    expect(needsYouLine(countPosts(sections.failed), 0)).toBe("1 post failed. Nothing was posted for it.");
  });
  it("W4: a queued post past its time says 'Was due', not 'Goes out'", () => {
    const late = toWeekRow(row({ variantId: "v1", at: new Date("2026-12-17T07:00:00Z"), scheduledAt: new Date("2026-12-17T07:00:00Z") }), OPTS);
    expect(late.state).toBe("queued");
    expect(late.when).toBe("Was due Thu, 17 Dec 2026, 12:30");
    const soon = toWeekRow(row({ variantId: "v2", at: new Date("2026-12-17T08:00:30Z"), scheduledAt: new Date("2026-12-17T08:00:30Z") }), OPTS);
    expect(soon.when.startsWith("Goes out")).toBe(true);
  });
  it("S-157: the /week failed row shows the error text scrubbed, so a screenshot never carries a Bearer token shape", () => {
    const r = toWeekRow(row({ variantId: "v1", status: "failed", at: new Date("2026-12-15T09:00:00Z"), attemptStatus: "failed", attemptError: "LinkedIn refused this post. Bearer abcdefgh12345678xyz seen.", attemptCount: 1 }), OPTS);
    expect(r.detail).toBe("LinkedIn refused this post. [hidden] seen.");
  });
  it("a missed post says it will not be posted late, and Missed is a section of its own", () => {
    const r = toWeekRow(row({ variantId: "v1", status: "missed", at: new Date("2026-12-15T09:00:00Z") }), OPTS);
    expect(r.detail).toContain("not posted late");
    expect(sectionOf("missed")).toBe("missed");
    expect(sectionWords("missed", "current", 15).what).toContain("NOT posted late");
  });
});

// S-159 F1: /week for a platform nobody can look up. The Bluesky line (W2 above) is untouched; for LinkedIn nobody is "checking" and nothing is "sending now".
describe("S-159 F1: /week 'Not sure yet' for a human-only platform", () => {
  const stored = explainUnsure(500);
  const FALSE_FOR_LINKEDIN = /checking|updates by itself|refresh by itself|until it says Live or Failed|reload it|Sending now/i;
  it("shows the stored 'open LinkedIn, look at Posts' sentence and says it is not confirmed, instead of 'Sending now' and 'Spectravo is checking'", () => {
    const r = toWeekRow(row({ variantId: "v1", platform: "linkedin", status: "publishing", attemptStatus: "unknown", attemptError: stored }), OPTS);
    expect(r).toMatchObject({ state: "unknown", label: "Not sure yet", when: "Not confirmed by LinkedIn", platformName: "LinkedIn" });
    expect(r.detail).toBe(`${stored} Open the post and tell Spectravo what you found.`); // M5a A5: one line added so /week leads to the post page where the person settles it
    expect(r.detail).toContain("look at Posts");
    expect(`${r.when} ${r.detail}`).not.toMatch(FALSE_FOR_LINKEDIN);
    expect(r.zone).toBeNull();
  });
  it("S-161 F2: the /week row shows the stored sentence through scrub(): a Bearer token shape never reaches the screen", () => {
    const jwt = ["eyJhbG...NiJ9", "eyJzdW...EifQ", "c2lnbmF0dXJlLXRlc3Q"].join("."); // joined at run time (secret scan)
    const plain = ["abcdefgh", "12345678xyz"].join("");
    const dirty = `${stored} Debug: Bearer ${jwt} and Bearer ${plain}`;
    const r = toWeekRow(row({ variantId: "v1", platform: "linkedin", status: "publishing", attemptStatus: "unknown", attemptError: dirty }), OPTS);
    expect(r.detail).toContain("look at Posts");
    expect(r.detail).toContain("Debug: [hidden] and [hidden]");
    expect(r.detail).not.toContain("eyJ");
    expect(r.detail).not.toContain("abcdefgh12345678xyz");
  });
  it("with no stored sentence it falls back to the true one, never the Bluesky one", () => {
    const r = toWeekRow(row({ variantId: "v1", platform: "linkedin", status: "publishing", attemptStatus: "unknown", attemptError: null }), OPTS);
    expect(r.detail).toContain("look at Posts");
    expect(`${r.when} ${r.detail}`).not.toMatch(FALSE_FOR_LINKEDIN);
    expect(r.detail).not.toMatch(/bluesky/i);
  });
});
