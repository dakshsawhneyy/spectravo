import { describe, expect, it } from "vitest";
import { nextChip, isNavKey, type NavItem } from "@/lib/week-view-keys";

// S-188: arrow keys between the chips of the calendar. Pure: the page script (src/components/calendar/keys-dom.ts) feeds it the chips it can see.
const it_ = (id: string, day: number, minute: number): NavItem => ({ id, day, minute });
// A week: Monday (0) has two posts, Wednesday (2) three, Friday (4) one. Tuesday, Thursday and the weekend have none.
const week: NavItem[] = [it_("mon-9", 0, 540), it_("mon-13", 0, 780), it_("wed-8", 2, 480), it_("wed-10", 2, 600), it_("wed-18", 2, 1080), it_("fri-12", 4, 720)];

describe("arrow keys in the week grid", () => {
  it("Down and Up walk the posts of one day in time order, and stop at the ends (no wrap)", () => {
    expect(nextChip(week, "wed-8", "ArrowDown")).toBe("wed-10");
    expect(nextChip(week, "wed-10", "ArrowDown")).toBe("wed-18");
    expect(nextChip(week, "wed-18", "ArrowDown")).toBeNull();
    expect(nextChip(week, "wed-18", "ArrowUp")).toBe("wed-10");
    expect(nextChip(week, "wed-8", "ArrowUp")).toBeNull();
    expect(nextChip(week, "wed-10", "ArrowUp")).toBe("wed-8"); // from the SECOND post up to the first
    expect(nextChip(week, "mon-13", "ArrowUp")).toBe("mon-9");
  });
  it("Right and Left go to the next day that HAS a post (empty days are skipped), on the post closest in time", () => {
    expect(nextChip(week, "mon-13", "ArrowRight")).toBe("wed-10"); // 13:00: 10:00 is 3 h away, 8:00 and 18:00 are 5 h away
    expect(nextChip(week, "wed-18", "ArrowRight")).toBe("fri-12");
    expect(nextChip(week, "wed-18", "ArrowLeft")).toBe("mon-13");
    expect(nextChip(week, "fri-12", "ArrowLeft")).toBe("wed-10"); // 12:00: 10:00 is the closest
    expect(nextChip(week, "wed-10", "ArrowLeft")).toBe("mon-9"); // 10:00: 9:00 is the closest
  });
  it("a tie goes to the EARLIER post", () => {
    expect(nextChip([it_("a", 0, 540), it_("b", 1, 480), it_("c", 1, 600)], "a", "ArrowRight")).toBe("b");
  });
  it("it never wraps: Left on the first day and Right on the last day stay put", () => {
    expect(nextChip(week, "mon-9", "ArrowLeft")).toBeNull();
    expect(nextChip(week, "fri-12", "ArrowRight")).toBeNull();
  });
  it("Down at the end of a day does NOT jump to another week in the week grid", () => {
    expect(nextChip(week, "mon-13", "ArrowDown", 0)).toBeNull();
    expect(nextChip(week, "wed-8", "ArrowUp", 0)).toBeNull();
  });
  it("Home and End: the first and the last post of the day", () => {
    expect(nextChip(week, "wed-10", "Home")).toBe("wed-8");
    expect(nextChip(week, "wed-10", "End")).toBe("wed-18");
    expect(nextChip(week, "wed-8", "Home")).toBeNull();
    expect(nextChip(week, "wed-18", "End")).toBeNull();
  });
  it("with nothing focused, or a chip that is not on screen any more, the first post is the answer; with no posts, nothing", () => {
    expect(nextChip(week, null, "ArrowDown")).toBe("mon-9");
    expect(nextChip(week, "gone", "ArrowRight")).toBe("mon-9");
    expect(nextChip([], "x", "ArrowDown")).toBeNull();
  });
  it("only the six navigation keys do anything: Enter opens the link by itself, letters and Tab are not ours", () => {
    for (const k of ["Enter", "Tab", "a", " ", "Escape", "PageDown", ""]) {
      expect(isNavKey(k)).toBe(false);
      expect(nextChip(week, "wed-10", k)).toBeNull();
    }
    for (const k of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"]) expect(isNavKey(k)).toBe(true);
  });
});

describe("arrow keys in the month grid (a week is 7 days)", () => {
  // day numbers count from the first cell of the grid: 3 = a Thursday of week 1; 10 and 24 are Thursdays of weeks 2 and 4 (week 3 has nothing on Thursday)
  const month: NavItem[] = [it_("w1-a", 3, 540), it_("w2-a", 10, 480), it_("w2-b", 10, 900), it_("w4-a", 24, 600), it_("w4-b", 11, 600)];
  it("Down past the last post of a day goes to the same weekday of the NEXT week that has posts (an empty week is skipped)", () => {
    expect(nextChip(month, "w1-a", "ArrowDown", 7)).toBe("w2-a");
    expect(nextChip(month, "w2-a", "ArrowDown", 7)).toBe("w2-b"); // still inside the day first
    expect(nextChip(month, "w2-b", "ArrowDown", 7)).toBe("w4-a"); // day 17 has nothing: on to day 24
    expect(nextChip(month, "w4-a", "ArrowDown", 7)).toBeNull();
  });
  it("Up past the first post of a day goes to the LAST post of the same weekday of an earlier week", () => {
    expect(nextChip(month, "w4-a", "ArrowUp", 7)).toBe("w2-b");
    expect(nextChip(month, "w2-a", "ArrowUp", 7)).toBe("w1-a");
    expect(nextChip(month, "w1-a", "ArrowUp", 7)).toBeNull();
  });
  it("Right/Left move to the next/previous day with posts, across the end of a week", () => {
    expect(nextChip(month, "w2-b", "ArrowRight", 7)).toBe("w4-b"); // day 11, the very next day
    expect(nextChip(month, "w4-b", "ArrowLeft", 7)).toBe("w2-a"); // day 10; 10:00 is 120 min from 08:00 and 300 from 15:00
  });
});
