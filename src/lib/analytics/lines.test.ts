import { describe, expect, it } from "vitest";
import type { CardState } from "./card-state";
import { STATE_ORDER } from "./card-state";
import {
  LINKEDIN_CARD, PAGE, asOfLines, costLine, unreadableNextText, type UnreadableNext, coverageText, dayInZone, dayText, viewsAsOfLines, followerSeriesText, followersLine, followersTileLines, interactionsTileLines, notesFor, notGivenText, postsTileLines, stateLine, viewsTileLines, whenText, agoText, signed,
} from "./lines";
import { emptyCoverage, type AsOf, type Coverage } from "./totals";

// S-299 R6: the words of the page are pinned (design 6.2, 6.4, test 6 and 13). A change of a word is a change of this file and of a test.
const NOW = new Date("2026-12-24T12:00:00Z");
const RESET = new Date("2027-01-01T00:00:00Z");
const ctx = (name: string, timeZone = "Asia/Kolkata") => ({ name, timeZone, now: NOW, monthResetAt: RESET });
const cs = (word: CardState["word"], o: Partial<CardState> = {}): CardState => ({ word, kinds: [], nextTry: null, httpStatus: null, lastOkAt: null, ...o });
const T = new Date("2026-12-25T00:00:00Z"); // 05:30 on 25 Dec in Kolkata

describe("the LinkedIn card: the exact words of design 6.4 (pinned)", () => {
  it("is exactly this, character for character", () => {
    expect(`${LINKEDIN_CARD.lead} ${LINKEDIN_CARD.body}`).toBe(
      "LinkedIn does not share this. LinkedIn would not let Spectravo read a post back when we tried (it answered 'access denied'). It only gives post and follower numbers to apps from registered companies that it has approved, and your Spectravo app is your own. So there are no LinkedIn numbers on this page, and none are made up. You can see them on LinkedIn itself. Your LinkedIn posts still go out as scheduled.",
    );
  });
  it("has no digit and no 'never' (a registered company could be approved one day, Q15), and does not say the numbers exist only for companies (F10)", () => {
    const all = `${LINKEDIN_CARD.lead} ${LINKEDIN_CARD.body}`;
    expect(all).not.toMatch(/\d/);
    expect(all.toLowerCase()).not.toContain("never");
    expect(all).not.toMatch(/only (exist|for companies)/i);
  });
});

describe("the state lines (design 6.2)", () => {
  const L = (state: CardState, name = "Bluesky", tz = "Asia/Kolkata") => stateLine(state, ctx(name, tz));

  it("ok has no line and no pill; no_first_read says the first read comes within 15 minutes", () => {
    expect(L(cs("ok"))).toEqual({ pill: null, line: null });
    expect(L(cs("no_first_read"), "X").line).toBe("No numbers yet. Spectravo reads your X numbers in the background; the first read usually happens within 15 minutes of connecting.");
  });

  it("the transient lines name the next try in the person's zone, and say 'next round' when there is none", () => {
    expect(L(cs("unreachable", { nextTry: T }), "X")).toEqual({ pill: "Trying again", line: "X did not answer. Spectravo will try again at 25 Dec, 05:30." });
    expect(L(cs("server_error", { nextTry: T }), "X").line).toBe("X had a problem on its side. Spectravo will try again at 25 Dec, 05:30.");
    expect(L(cs("rate_limited", { nextTry: T }), "X").line).toBe("X asked Spectravo to slow down. Next try at 25 Dec, 05:30.");
    expect(L(cs("no_token", { nextTry: T }), "X").line).toBe("Spectravo could not get a fresh X login just now and will try again at 25 Dec, 05:30.");
    expect(L(cs("unreachable"), "X").line).toBe("X did not answer. Spectravo looks again at its next round (every 15 minutes).");
    expect(L(cs("unreachable", { nextTry: T }), "X", "UTC").line).toContain("25 Dec, 00:00"); // another zone, another clock
  });

  it("late: the old date in the person's zone, a pill", () => {
    const r = L(cs("late", { lastOkAt: new Date("2026-12-22T00:40:00Z"), nextTry: T }));
    expect(r.pill).toBe("Older than usual");
    expect(r.line).toBe("The numbers below are from 22 Dec, 06:10. Spectravo will try again at 25 Dec, 05:30.");
  });

  it("unreadable: posts, followers, both; Bluesky says Bluesky and never 'API' or a console", () => {
    const p = L(cs("unreadable", { kinds: ["posts"] })).line!;
    expect(p).toContain("Bluesky answered with something Spectravo did not understand when it read your post numbers, so it kept the old numbers and guessed nothing.");
    // no stop row handed over: no day and no 'tomorrow' is promised (S-309 L1)
    expect(p).toContain("It does not keep asking: it reads each post 1, 7 and 28 days after it went out, and asks once more a day after a read it could not understand.");
    expect(p).not.toContain("one new post a day"); // [S-311 L1b] that is the probe, not the per-post rule
    expect(p).toContain("Your follower count is still read every day. If this lasts more than a day, please report it.");
    const f = L(cs("unreadable", { kinds: ["followers"] })).line!;
    expect(f).toContain("when it read your follower count");
    expect(f).toContain("It does not keep asking: it waits until Spectravo is updated.");
    expect(f).toContain("Your post numbers are still read.");
    const both = L(cs("unreadable", { kinds: ["posts", "followers"] })).line!;
    expect(both).toContain("when it read your post numbers and your follower count");
    expect(both).not.toContain("still read");
    for (const t of [p, f, both]) expect(t).not.toMatch(/API|console|tomorrow/);
  });

  describe("[S-309 L1] the unreadable state line says the same as the note under it, from the state row: no 'tomorrow' the worker does not keep", () => {
    const AT = new Date("2026-12-25T00:00:00Z"); // 25 Dec in Kolkata and in UTC, 24 Dec in New York
    const U = (kinds: Array<"posts" | "followers">, posts: UnreadableNext, followers: UnreadableNext, tz = "Asia/Kolkata") =>
      stateLine(cs("unreadable", { kinds }), { ...ctx("Bluesky", tz), unreadable: { posts, followers } }).line!;
    const R = { kind: "rule" } as const;
    it("posts, the retry still to come: names the day in the person's zone; the retry waits for a post that is due once its time has passed; spent: the daily look", () => {
      expect(U(["posts"], { kind: "retry", at: AT }, R)).toContain("It does not keep asking: it will try once more when one of these posts is next due to be read (1, 7 and 28 days after it went out), not before 25 Dec, then looks at one new post a day until it can read one, or until Spectravo is updated.");
      expect(U(["posts"], { kind: "retry", at: AT }, R, "America/New_York")).toContain("not before 24 Dec, then");
      expect(U(["posts"], { kind: "retry_due" }, R)).toContain("It does not keep asking: it will try once more when one of these posts is next due to be read (1, 7 and 28 days after it went out), then looks at one new post a day until it can read one, or until Spectravo is updated.");
      expect(U(["posts"], { kind: "probe" }, R)).toContain("It does not keep asking: it has used its one more try, and now looks at one new post a day until it can read one, or until Spectravo is updated.");
    });
    it("followers: the retry runs at the next round once its time has passed; after it nothing is asked until Spectravo is updated", () => {
      expect(U(["followers"], R, { kind: "retry", at: AT })).toContain("It does not keep asking: it will try once more on 25 Dec, then waits until Spectravo is updated.");
      expect(U(["followers"], R, { kind: "retry_due" })).toContain("it will try once more at its next round, then waits until Spectravo is updated.");
      expect(U(["followers"], R, { kind: "probe" })).toContain("it has used its one more try, and waits until Spectravo is updated.");
    });
    it("both kinds: one clause each, in the order of the sentence", () => {
      expect(U(["posts", "followers"], { kind: "probe" }, { kind: "retry", at: AT })).toContain("It does not keep asking: it has used its one more try, and now looks at one new post a day until it can read one, or until Spectravo is updated; for your follower count, it will try once more on 25 Dec, then waits until Spectravo is updated.");
    });
    it("never the word 'tomorrow', whatever the state row says", () => {
      const all: UnreadableNext[] = [{ kind: "retry", at: AT }, { kind: "retry_due" }, { kind: "probe" }, { kind: "rule" }];
      for (const p of all) for (const f of all) for (const kinds of [["posts"], ["followers"], ["posts", "followers"]] as const) expect(U([...kinds], p, f)).not.toMatch(/tomorrow/);
    });
    it("the state line and the note name the SAME facts for the posts kind (one sentence, two places)", () => {
      for (const next of [{ kind: "retry", at: AT }, { kind: "retry_due" }, { kind: "probe" }, { kind: "rule" }] as UnreadableNext[]) {
        const note = unreadableNextText(next, "Asia/Kolkata").replace(/\.$/, "");
        const line = U(["posts"], next, R);
        // the line is the note's sentence with its first letter in lower case, then (for the first two) the after-part of the posts rule; [S-311 L1b] `rule` is in the loop too
        expect(line, JSON.stringify(next)).toContain(note.charAt(0).toLowerCase() + note.slice(1));
      }
    });
  });

  it("rejected: X 403 sends the person to the developer console; every other case (and Bluesky) says it is Spectravo's side; the code is the stored number", () => {
    expect(L(cs("rejected", { httpStatus: 403 }), "X").line).toBe("X refused the request (code 403). Spectravo kept the old numbers. Check the app's permissions in the X developer console.");
    expect(L(cs("rejected", { httpStatus: 400 }), "X").line).toBe("X refused the request (code 400). Spectravo kept the old numbers. This looks like a problem on Spectravo's side. If it lasts more than a day, please report it.");
    const bsky = L(cs("rejected", { httpStatus: 403 }), "Bluesky").line!;
    expect(bsky).toBe("Bluesky refused the request (code 403). Spectravo kept the old numbers. This looks like a problem on Spectravo's side. If it lasts more than a day, please report it.");
    expect(bsky).not.toMatch(/console|permissions/);
  });

  it("login_ended names the day it ended (in the person's zone); login_rejected and credits_empty are as designed", () => {
    expect(L(cs("login_ended", { endedAt: new Date("2026-12-18T10:00:00Z") }), "X").line).toBe("Your X login ended on 18 Dec. Spectravo cannot read your numbers until you reconnect X (Settings). Your old numbers stay here.");
    expect(L(cs("login_ended"), "X").line).toBe("Your X login ended. Spectravo cannot read your numbers until you reconnect X (Settings). Your old numbers stay here.");
    expect(L(cs("login_rejected"), "X").line).toBe("X did not accept the saved X login for reading your numbers, even after Spectravo asked for a fresh one. It has stopped asking. Reconnect X in Settings. Your old numbers stay here.");
    expect(L(cs("credits_empty"), "X").line).toBe("X says your API credits are used up, so it will not show Spectravo your numbers. Add credits in the X developer console. Posting is blocked until you do.");
  });

  it("the three account states: the time of the next look is in the person's zone (R12)", () => {
    expect(L(cs("account_not_found", { nextTry: T })).line).toBe("Bluesky could not find this account. Spectravo kept the old numbers and will look again on 25 Dec, 05:30 your time.");
    expect(L(cs("account_deactivated", { nextTry: T })).line).toBe("Bluesky says this account is deactivated. Spectravo kept the old numbers and will look again on 25 Dec, 05:30 your time.");
    expect(L(cs("account_suspended", { nextTry: T })).line).toBe("Bluesky has suspended this account. Spectravo kept the old numbers and will look again on 25 Dec, 05:30 your time.");
  });

  it("'Posting is blocked' appears on credits_empty and nowhere else; 'developer console' only for X (credits_empty and login_rejected are X-only states)", () => {
    for (const w of STATE_ORDER) {
      for (const name of ["Bluesky", "X"]) {
        const line = L(cs(w, { kinds: ["posts"], httpStatus: 403 }), name).line ?? "";
        if (w !== "credits_empty") expect(line, `${w}/${name}`).not.toContain("Posting is blocked");
        if (name === "Bluesky" && w !== "credits_empty") expect(line, `${w}/${name}`).not.toMatch(/developer console/);
      }
    }
  });

  it("no sentence contains a template leftover, 'undefined', 'null', 'NaN', or a technical word (R11): every state word, both platform names", () => {
    for (const w of [...STATE_ORDER, "not_read" as const]) {
      for (const name of ["Bluesky", "X"]) {
        const r = L(cs(w, { kinds: ["posts", "followers"], httpStatus: 500, lastOkAt: new Date("2026-12-22T00:40:00Z"), nextTry: T, endedAt: T }), name);
        const text = `${r.pill ?? ""} ${r.line ?? ""}`;
        expect(text, `${w}/${name}`).not.toMatch(/undefined|null|NaN|\$\{|\[object|HTTP|JSON|OAuth|token|endpoint|\bAPI\b(?! credits)/);
      }
    }
  });
});

describe("the notes under a state line", () => {
  const cov = (o: Partial<Coverage>): Coverage => ({ ...emptyCoverage(), ...o });
  it("each note, exactly, with the counts", () => {
    expect(notesFor("bluesky", cov({ total: 14, unreadable: 1 }))).toEqual(["Spectravo could not read the numbers of 1 of your 14 posts, so it left that post out and did not guess. It reads each post 1, 7 and 28 days after it went out, and asks once more a day after a read it could not understand."]);
    expect(notesFor("bluesky", cov({ total: 9, notReturned: 2 }))).toEqual(["Bluesky did not show 2 of your 9 posts. They were deleted, or Bluesky has not shown them yet. They are left out, not counted as 0."]);
    expect(notesFor("bluesky", cov({ total: 5, noLink: 2 }))).toEqual(["Spectravo has no link to read 2 of your 5 posts, so they are left out."]);
    expect(notesFor("bluesky", cov({ total: 5 }))).toEqual([]);
  });
  it("[S-309 L1] the unreadable note says what the worker will really do, in the Skeptic's four texts: the retry still to come (with its day), the retry's time passed (it waits for a post that is due), the retry spent, and no stop armed", () => {
    const c = cov({ total: 3, unreadable: 2 });
    const head = "Spectravo could not read the numbers of 2 of your 3 posts, so it left them out and did not guess. ";
    const AT = new Date("2026-12-25T00:00:00Z");
    expect(notesFor("bluesky", c, { kind: "retry", at: AT }, "Asia/Kolkata")).toEqual([`${head}It will try once more when one of these posts is next due to be read (1, 7 and 28 days after it went out), not before 25 Dec.`]);
    expect(notesFor("bluesky", c, { kind: "retry", at: AT }, "America/New_York")).toEqual([`${head}It will try once more when one of these posts is next due to be read (1, 7 and 28 days after it went out), not before 24 Dec.`]); // the day is the person's
    expect(notesFor("bluesky", c, { kind: "retry_due" })).toEqual([`${head}It will try once more when one of these posts is next due to be read (1, 7 and 28 days after it went out).`]);
    expect(notesFor("bluesky", c, { kind: "probe" })).toEqual([`${head}It has used its one more try, and now looks at one new post a day until it can read one.`]);
    expect(notesFor("bluesky", c, { kind: "rule" })).toEqual([`${head}It reads each post 1, 7 and 28 days after it went out, and asks once more a day after a read it could not understand.`]);
    for (const n of [{ kind: "retry_due" }, { kind: "probe" }, { kind: "rule" }] as UnreadableNext[]) expect(notesFor("bluesky", c, n)[0]).not.toContain("tomorrow");
    // the other notes do not depend on it
    expect(notesFor("bluesky", cov({ total: 5, noLink: 2 }), { kind: "probe" })).toEqual(["Spectravo has no link to read 2 of your 5 posts, so they are left out."]);
  });
  it("they come in the design's order", () => {
    const n = notesFor("bluesky", cov({ total: 20, unreadable: 3, notReturned: 2, noLink: 1 }));
    expect(n).toHaveLength(3);
    expect(n[0]).toContain("could not read");
    expect(n[1]).toContain("did not show");
    expect(n[2]).toContain("no link");
  });
});

describe("tile words", () => {
  it("Views: Bluesky gives none: 'Not given by Bluesky', never a number; X not read in this build: 'Not read yet'", () => {
    expect(viewsTileLines({ kind: "not_given", networks: ["bluesky"] })).toMatchObject({ big: null, ng: "Not given by Bluesky" });
    expect(viewsTileLines({ kind: "not_given", networks: ["bluesky", "x"] }).ng).toBe("Not given by Bluesky or X");
    expect(notGivenText([])).toBe("Not given by the network");
    const nr = viewsTileLines({ kind: "not_read_yet", networks: ["x"], coverage: emptyCoverage() });
    expect(nr).toMatchObject({ big: null, ng: "Not read yet" });
  });

  it("Views with a number says where it comes from and names the posts without a view number", () => {
    const c = { ...emptyCoverage(), total: 4, counted: 3, notReadYet: 1 };
    const r = viewsTileLines({ kind: "number", value: 12345, coverage: c, viewsMissing: 2, asOf: null });
    expect(r.big).toBe("12,345");
    expect(r.note).toContain("from 3 of 4 posts");
    expect(r.note).toContain("2 posts had no view number and are left out");
  });

  it("Interactions: 'No posts yet' with none, 'No numbers yet' when posts exist but none is read; a number says from how many; a 0 is a 0", () => {
    expect(interactionsTileLines({ kind: "none", coverage: emptyCoverage() }).ng).toBe("No posts yet");
    expect(interactionsTileLines({ kind: "none", coverage: { ...emptyCoverage(), total: 3, notReadYet: 3 } })).toMatchObject({ big: null, ng: "No numbers yet" });
    const r = interactionsTileLines({ kind: "number", value: 0, coverage: { ...emptyCoverage(), total: 2, counted: 2 }, asOf: { posts: 2, oldest: NOW, newest: NOW, keptNotReturned: null, keptUnreadable: null } });
    expect(r.big).toBe("0");
    expect(r.note).toContain("from 2 of 2 posts");
  });

  it("coverage text names every reason, with a singular and a plural", () => {
    const t = coverageText({ total: 20, counted: 10, tooNew: 1, notReadYet: 2, notReturned: 1, unreadable: 2, noLink: 1, notReadPlatform: 3 });
    expect(t.from).toBe("from 10 of 20 posts");
    expect(t.reasons).toEqual([
      "1 post younger than 24 hours (still settling)", "2 posts not read yet", "1 post the network did not return", "2 posts Spectravo could not read", "1 post with no link to read", "3 posts on a network Spectravo does not read yet",
    ]);
    expect(coverageText({ ...emptyCoverage(), total: 1, counted: 1 }).from).toBe("from 1 of 1 post");
  });

  it("Posts published: signed deltas, 'Nothing earlier to compare yet.' without a fair previous period, never 0 for it", () => {
    expect(postsTileLines({ value: 5, previous: null, delta: null }, 30)).toMatchObject({ delta: "Nothing earlier to compare yet.", tone: "na" });
    expect(postsTileLines({ value: 5, previous: 3, delta: 2 }, 30)).toMatchObject({ delta: "+2 vs previous 30 days", tone: "up" });
    expect(postsTileLines({ value: 1, previous: 3, delta: -2 }, 7)).toMatchObject({ delta: "\u22122 vs previous 7 days", tone: "down" });
    expect(postsTileLines({ value: 3, previous: 3, delta: 0 }, 7)).toMatchObject({ delta: "Same as the previous 7 days", tone: "flat" });
  });

  it("Followers: every kind has words; 'Counting starts tomorrow'; different periods names each account; a leftOut is named", () => {
    expect(followersTileLines({ kind: "counting_starts", waiting: [{ label: "me.bsky", snapshots: 1 }, { label: "@x", snapshots: 0 }] })).toMatchObject({
      big: null, ng: "Counting starts tomorrow", detail: ["me.bsky: counting starts tomorrow", "@x: no follower number yet"],
    });
    const dp = followersTileLines({ kind: "different_periods", waiting: [], accounts: [{ connectionId: "a", label: "@x", platform: "x", gain: 30, since: "2026-11-24" }, { connectionId: "b", label: "b.bsky", platform: "bluesky", gain: -2, since: "2026-12-22" }] });
    expect(dp).toMatchObject({ big: null, ng: "Counted over different periods", note: "@x +30 since 24 Nov; b.bsky \u22122 since 22 Dec" });
    const sum = followersTileLines({ kind: "sum", value: 12, since: "2026-11-24", included: [{ connectionId: "a", label: "@x", platform: "x", gain: 12, since: "2026-11-24" }], leftOut: [{ label: "@gap" }], waiting: [], previous: null, delta: null });
    expect(sum).toMatchObject({ big: "+12", delta: "Nothing earlier to compare yet.", note: "Since 24 Nov. One account." });
    expect(sum.detail).toContain("@gap: left out (no follower number on 24 Nov)");
    const neg = followersTileLines({ kind: "sum", value: -3, since: "2026-11-24", included: [], leftOut: [], waiting: [], previous: 4, delta: -7 });
    expect(neg).toMatchObject({ big: "\u22123", delta: "\u22127 vs previous period", tone: "down" });
  });

  it("the card's follower line: number, gain with its own start, or words; the picture's text alternative says how many days were counted", () => {
    expect(followersLine({ now: null, gain: null, countingSince: null, snapshotsInRange: 0 }, 30)).toEqual({ big: null, gain: null, ng: "Counting starts at the first read" });
    expect(followersLine({ now: { value: 26, day: "2026-12-24" }, gain: null, countingSince: null, snapshotsInRange: 1 }, 30)).toEqual({ big: "26", gain: null, ng: "Counting starts tomorrow" });
    expect(followersLine({ now: { value: 26, day: "2026-12-24" }, gain: { value: 6, since: "2026-12-10", fromWindowStart: false }, countingSince: "2026-12-10", snapshotsInRange: 2 }, 30).gain).toBe("+6 since 10 Dec");
    expect(followersLine({ now: { value: 26, day: "2026-12-24" }, gain: { value: 0, since: "2026-11-24", fromWindowStart: true }, countingSince: null, snapshotsInRange: 9 }, 30).gain).toBe("0 in the last 30 days");
    expect(followerSeriesText({ series: [{ day: "2026-12-10", followers: 20 }, { day: "2026-12-24", followers: 26 }], countingSince: "2026-12-10" }, 30)).toBe(
      "2 daily counts in the last 30 days, counting since 10 Dec (nothing before that is drawn): 20 followers on 10 Dec, 26 on 24 Dec.",
    );
    expect(followerSeriesText({ series: [], countingSince: null }, 7)).toBe("No follower numbers counted in this range yet.");
    // [S-305 L2] a full range holds days + 1 dates (the start day and today): the words count daily counts, never '31 of 30 days'
    const month = Array.from({ length: 31 }, (_, i) => ({ day: `2026-${i < 7 ? "11" : "12"}-${String(i < 7 ? 24 + i : i - 6).padStart(2, "0")}`, followers: 900 + i * 3 }));
    expect(followerSeriesText({ series: month, countingSince: null }, 30)).toBe("31 daily counts in the last 30 days: 900 followers on 24 Nov, 990 on 24 Dec.");
    expect(followerSeriesText({ series: month.slice(0, 1), countingSince: null }, 30)).toBe("1 daily count in the last 30 days: 900 followers on 24 Nov.");
  });
});

describe("the cost line (the reads spent this month against the cap)", () => {
  it("says how many reads, the estimate against the cap, that it is Spectravo's own estimate, and when the month starts again in the person's zone", () => {
    const c = costLine({ reads: 412, bluesky: 412, other: 0, estMicroUsd: 0, capMicroUsd: 2_000_000, resetAt: RESET, timeZone: "Asia/Kolkata" });
    expect(c.headline).toBe("412 reads this month, about $0.00 of $2.00");
    expect(c.detail).toContain("412 Bluesky reads (free)");
    expect(c.detail).toContain("its own estimate, not what a network charged");
    expect(c.detail).toContain("1 Jan, 05:30 your time");
    expect(costLine({ reads: 1, bluesky: 0, other: 1, estMicroUsd: 1_500_000, capMicroUsd: 2_000_000, resetAt: RESET, timeZone: "UTC" })).toMatchObject({ headline: "1 read this month, about $1.50 of $2.00" });
  });
});

describe("small helpers", () => {
  it("times: local zone, day names, 'ago'", () => {
    expect(whenText(new Date("2026-12-24T23:50:00Z"), "Asia/Kolkata")).toBe("25 Dec, 05:20");
    expect(whenText(new Date("2026-12-24T23:50:00Z"), "UTC")).toBe("24 Dec, 23:50");
    expect(dayText("2026-12-06")).toBe("6 Dec");
    expect(agoText(new Date(NOW.getTime() - 20_000), NOW)).toBe("just now");
    expect(agoText(new Date(NOW.getTime() - 60_000), NOW)).toBe("1 minute ago");
    expect(agoText(new Date(NOW.getTime() - 125 * 60_000), NOW)).toBe("2 h ago");
    expect(agoText(new Date(NOW.getTime() - 72 * 3_600_000), NOW)).toBe("3 days ago");
    expect([signed(5), signed(-5), signed(0)]).toEqual(["+5", "\u22125", "0"]);
  });
  it("the page words: the lede is the mockup's, the 'How we count' list names the five things", () => {
    expect(PAGE.how.map(([n]) => n)).toEqual(["Posts published", "Views", "Interactions", "Followers gained", "Previous period"]);
    expect(PAGE.empty.rows.map((r) => r.id)).toEqual(["bluesky", "x"]);
  });
});

// ---- [S-305 M1] the dates under a total of post numbers -----------------------------------------------------------------------------------------
describe("[S-305 M1] the 'as of' words: every post number carries the date of its read; a number kept from a post that later disappeared says so", () => {
  const D = (s: string) => new Date(s);
  const A = (o: Partial<AsOf> = {}): AsOf => ({ posts: 2, oldest: D("2026-12-10T12:00:00Z"), newest: D("2026-12-19T12:00:00Z"), keptNotReturned: null, keptUnreadable: null, ...o });

  it("dayInZone writes the day of the moment in the person's zone, with the month, never a time", () => {
    expect(dayInZone(D("2026-12-23T20:00:00Z"), "Asia/Kolkata")).toBe("24 Dec");
    expect(dayInZone(D("2026-12-23T20:00:00Z"), "America/New_York")).toBe("23 Dec");
    expect(dayInZone(D("2026-12-23T20:00:00Z"), "UTC")).toBe("23 Dec");
    expect(dayInZone(D("2026-03-01T00:30:00Z"), "UTC")).toBe("1 Mar");
  });

  it("no counted post: no line at all (a total that is not there has no date)", () => {
    expect(asOfLines(null, "Bluesky", "UTC")).toEqual({ asOf: null, kept: [] });
  });

  it("one day: 'Post numbers as of 24 Dec.' (two reads on the same local day are one day); two days: both named, month included, and 'each post as of its own last read'", () => {
    expect(asOfLines(A({ oldest: D("2026-12-24T01:00:00Z"), newest: D("2026-12-24T22:00:00Z") }), "Bluesky", "UTC").asOf).toBe("Post numbers as of 24 Dec.");
    // the same two moments are TWO days in Kolkata (UTC+5:30): the day is the person's
    expect(asOfLines(A({ oldest: D("2026-12-24T01:00:00Z"), newest: D("2026-12-24T22:00:00Z") }), "Bluesky", "Asia/Kolkata").asOf).toBe("Post numbers as of 24 Dec to 25 Dec: each post as of its own last read.");
    expect(asOfLines(A({ oldest: D("2026-11-30T09:00:00Z"), newest: D("2026-12-04T09:00:00Z") }), "Bluesky", "UTC").asOf).toBe("Post numbers as of 30 Nov to 4 Dec: each post as of its own last read.");
  });

  it("a counted post that Bluesky no longer shows: singular and plural, the network named (or 'the network'), the OLDEST kept read dated", () => {
    const one = asOfLines(A({ keptNotReturned: { posts: 1, oldestRead: D("2026-12-10T12:00:00Z") } }), "Bluesky", "UTC").kept;
    expect(one).toEqual(["1 of these posts is no longer shown by Bluesky (deleted, or not shown yet). Its numbers are kept from its last read, on 10 Dec."]);
    const many = asOfLines(A({ keptNotReturned: { posts: 3, oldestRead: D("2026-12-02T12:00:00Z") } }), "the network", "UTC").kept;
    expect(many).toEqual(["3 of these posts are no longer shown by the network (deleted, or not shown yet). Their numbers are kept from their last reads, the oldest on 2 Dec."]);
  });

  it("a counted post that could not be read the last time: singular and plural; both notes together keep their order (gone first)", () => {
    expect(asOfLines(A({ keptUnreadable: { posts: 1, oldestRead: D("2026-12-15T12:00:00Z") } }), "Bluesky", "UTC").kept).toEqual([
      "1 of these posts could not be read the last time Spectravo looked. Its numbers are kept from an earlier read, on 15 Dec.",
    ]);
    const both = asOfLines(A({ keptNotReturned: { posts: 2, oldestRead: D("2026-12-18T12:00:00Z") }, keptUnreadable: { posts: 4, oldestRead: D("2026-12-03T12:00:00Z") } }), "Bluesky", "UTC").kept;
    expect(both).toEqual([
      "2 of these posts are no longer shown by Bluesky (deleted, or not shown yet). Their numbers are kept from their last reads, the oldest on 18 Dec.",
      "4 of these posts could not be read the last time Spectravo looked. Their numbers are kept from earlier reads, the oldest on 3 Dec.",
    ]);
  });

  it("the Views tile with a number carries the same dates (X, when its reader exists)", () => {
    const c = { ...emptyCoverage(), total: 2, counted: 2 };
    expect(viewsTileLines({ kind: "number", value: 9, coverage: c, viewsMissing: 0, asOf: A() })).toMatchObject({ big: "9" });
    expect(viewsAsOfLines({ kind: "number", value: 9, coverage: c, viewsMissing: 0, asOf: A() }, "X", "UTC").asOf).toBe("Post numbers as of 10 Dec to 19 Dec: each post as of its own last read.");
    expect(viewsAsOfLines({ kind: "number", value: 9, coverage: c, viewsMissing: 0, asOf: null }, "X", "UTC")).toEqual({ asOf: null, kept: [] });
    expect(viewsAsOfLines({ kind: "not_given", networks: ["bluesky"] }, "Bluesky", "UTC")).toEqual({ asOf: null, kept: [] });
  });
});
