// S-178 N1 (Skeptic S-176): "Nothing was posted" is said ONLY when it is proven. A person looked for the post once (the newest attempt has the code
// `confirmed_absent_by_user`) and nothing newer was tried: then Cancelled, Missed, Paused and Late must not claim it, whatever the state is called.
// Pure words, no database (the same facts are walked through real rows in n1-looked-cancel-missed.int.test.ts).
import { describe, expect, it } from "vitest";
import { describeVariant, type VariantView } from "@/lib/status";
import { buildWeek, sectionWords, toWeekRow, weekTopLines, type WeekRowInput } from "@/lib/week-view";
import { buildAlertMessage, type AlertContext } from "@/lib/alerts";
import { ABSENT_BY_USER_CODE } from "@/lib/absent-by-user";
import { doublePostWarning, earlierLookWords } from "@/lib/check-by-hand-words";

const NOW = new Date("2026-12-22T10:00:00Z");
const DUE = new Date("2026-12-22T08:00:00Z");
const NOTHING = /Nothing was posted/i;
const LOOKED = earlierLookWords("LinkedIn");
const absent = { status: "failed", errorMessage: "You looked on LinkedIn and did not see this post. It can still show up later, and Spectravo cannot check LinkedIn for you.", errorCode: ABSENT_BY_USER_CODE };
const ordinary = { status: "failed", errorMessage: "LinkedIn is busy.", errorCode: "rate_limited" };
const base: VariantView = { status: "x", externalUrl: null, attempt: absent, platform: "linkedin", scheduledAt: DUE, scheduledTimezone: "UTC", graceMinutes: 15, now: NOW };

describe("N1: describeVariant reads the newest attempt's code for EVERY state that can say 'Nothing was posted'", () => {
  it("Cancelled", () => {
    const s = describeVariant({ ...base, status: "cancelled" });
    expect(s.lookedNotSeen).toBe(true);
    expect(s.detail).not.toMatch(NOTHING);
    expect(s.detail).toContain(LOOKED);
    expect(describeVariant({ ...base, status: "cancelled", attempt: ordinary })).toEqual({ state: "cancelled", label: "Cancelled", detail: "You cancelled this post. Nothing was posted.", link: null, inFlight: false });
    expect(describeVariant({ ...base, status: "cancelled", attempt: null }).detail).toBe("You cancelled this post. Nothing was posted.");
  });
  it("Missed (the worker was down) and Missed (the login had ended)", () => {
    for (const missedLoginEnded of [false, true]) {
      const s = describeVariant({ ...base, status: "missed", missedLoginEnded });
      expect(s.lookedNotSeen, `loginEnded=${missedLoginEnded}`).toBe(true);
      expect(s.detail).not.toMatch(NOTHING);
      expect(s.detail).toContain(LOOKED);
      expect(s.detail).toContain("NOT posted late"); // that part is still true
      const plain = describeVariant({ ...base, status: "missed", missedLoginEnded, attempt: ordinary });
      expect(plain.lookedNotSeen).toBeUndefined();
      expect(plain.detail).toContain("Nothing was posted.");
    }
    expect(describeVariant({ ...base, status: "missed", attempt: null }).detail).toContain("Nothing was posted. Post it now, or pick a new time.");
  });
  it("Paused (both wordings) names the look, says reconnecting sends it, and never says 'Nothing was posted'", () => {
    for (const overdue of [false, true]) {
      const s = describeVariant({ ...base, status: "paused", scheduledAt: overdue ? DUE : new Date(NOW.getTime() + 3_600_000) });
      expect(s.lookedNotSeen, `overdue=${overdue}`).toBe(true);
      expect(s.detail).not.toMatch(NOTHING);
      expect(s.detail).toContain(LOOKED);
      expect(s.detail).toContain(doublePostWarning("LinkedIn"));
      const plain = describeVariant({ ...base, status: "paused", attempt: ordinary, scheduledAt: overdue ? DUE : new Date(NOW.getTime() + 3_600_000) });
      expect(plain.lookedNotSeen).toBeUndefined();
      expect(plain.detail).toContain("Nothing was posted");
    }
  });
  it("Late (scheduled again, past its grace) carries the flag so /week does not count it as proven", () => {
    const late = describeVariant({ ...base, status: "scheduled", scheduledAt: DUE });
    expect(late.late).toBe(true);
    expect(late.lookedNotSeen).toBe(true);
    expect(describeVariant({ ...base, status: "scheduled", scheduledAt: DUE, attempt: ordinary }).lookedNotSeen).toBeUndefined();
  });
  it("states that make no such claim stay as they were (no flag): scheduled in the future, live, in flight", () => {
    expect(describeVariant({ ...base, status: "scheduled", scheduledAt: new Date(NOW.getTime() + 3_600_000) }).lookedNotSeen).toBeUndefined();
    expect(describeVariant({ ...base, status: "published", externalUrl: "https://example.test/x" }).lookedNotSeen).toBeUndefined();
    expect(describeVariant({ ...base, status: "publishing", attempt: { status: "started", errorMessage: null } }).lookedNotSeen).toBeUndefined();
  });
});

const opts = { timeZone: "UTC", now: NOW, graceMinutes: 15, maxAttempts: 4 };
const row = (over: Partial<WeekRowInput> & { variantId: string; postId: string }): WeekRowInput => ({
  platform: "linkedin", status: "missed", body: "hello", at: DUE, externalUrl: null, scheduledAt: DUE, scheduledTimezone: "UTC", retryAt: null,
  attemptStatus: "failed", attemptError: absent.errorMessage, attemptCode: ABSENT_BY_USER_CODE, attemptCount: 1, ...over,
});

describe("N1: /week", () => {
  it("a looked-for Missed / Paused / Late row says what is known and is not counted in 'Nothing was posted for them'", () => {
    const rows = [
      row({ variantId: "m", postId: "pm", status: "missed" }),
      row({ variantId: "p", postId: "pp", status: "paused" }),
      row({ variantId: "l", postId: "pl", status: "scheduled" }),
      row({ variantId: "m2", postId: "pm2", status: "missed", attemptCode: "rate_limited", attemptError: "LinkedIn is busy." }),
    ];
    const sections = buildWeek(rows, opts);
    for (const r of [...sections.missed, ...sections.paused, ...sections.late]) {
      if (r.key === "m2") continue;
      expect(r.notSeen, r.key).toBe(true);
      expect(r.detail ?? "", r.key).not.toMatch(NOTHING);
    }
    expect(sections.missed.find((r) => r.key === "m2")!.notSeen).toBe(false);
    expect(sections.missed.find((r) => r.key === "m2")!.detail).toContain("Nothing was posted.");
    const lines = weekTopLines(sections);
    // only the ordinary Missed post is "proven"
    expect(lines.needs).toBe("1 post was missed. Nothing was posted for it.");
    // the three looked-for posts are counted on their own line
    expect(lines.looked).toMatch(/^3 posts: you looked and did not see them/);
    expect(lines.looked).not.toMatch(NOTHING);
  });
  it("with no ordinary row at all the proven line is empty", () => {
    const lines = weekTopLines(buildWeek([row({ variantId: "m", postId: "pm" })], opts));
    expect(lines.needs).toBeNull();
    expect(lines.looked).toMatch(/^1 post: you looked/);
  });
  it("the Missed and Paused section lines drop 'Nothing went out' / 'Nothing was posted' when a row in the section was looked for, and keep them otherwise", () => {
    expect(sectionWords("missed", "current", 15, { notSeen: true }).what).not.toMatch(/Nothing (went out|was posted)/);
    expect(sectionWords("missed", "current", 15, { notSeen: true }).what).toContain("NOT posted late");
    expect(sectionWords("missed", "current", 15).what).toContain("Nothing went out.");
    expect(sectionWords("paused", "current", 15, { notSeen: true }).what).not.toMatch(NOTHING);
    expect(sectionWords("paused", "current", 15).what).toContain("Nothing was posted and nothing was lost.");
  });
  it("toWeekRow: both Missed wordings (worker, login) are clean for a looked-for row", () => {
    for (const missedLoginEnded of [false, true]) {
      const r = toWeekRow(row({ variantId: "m", postId: "pm", missedLoginEnded }), opts);
      expect(r.detail).not.toMatch(NOTHING);
      expect(r.detail).toContain(LOOKED);
      expect(toWeekRow(row({ variantId: "m", postId: "pm", missedLoginEnded, attemptCode: null }), opts).detail).toContain("Nothing was posted.");
    }
  });
});

describe("N1: the missed alert", () => {
  const ctx = (over: Partial<AlertContext>): AlertContext => ({
    kind: "missed", platformName: "LinkedIn", accountLabel: "Fake Poster", postBody: "hello world", scheduledAt: DUE, timeZone: "UTC", externalUrl: null, errorMessage: null,
    attemptsMade: 1, profileUrl: null, humanOnly: true, statusUrl: "http://localhost:3000/posts/p1", graceMinutes: 15, ...over,
  });
  it("after a look: not 'NOT posted', the true sentence, and the warning BEFORE the line that says 'Post it now'", () => {
    for (const loginEnded of [false, true]) {
      const m = buildAlertMessage(ctx({ lookedNotSeen: true, loginEnded, loginActive: true }));
      expect(m.title).not.toMatch(/NOT posted/);
      expect(`${m.title} ${m.body}`).not.toMatch(NOTHING);
      expect(m.body).toContain(LOOKED);
      expect(m.body).toContain(doublePostWarning("LinkedIn"));
      expect(m.body.indexOf(doublePostWarning("LinkedIn"))).toBeLessThan(m.body.lastIndexOf(m.link));
    }
  });
  it("an ordinary missed alert is exactly as before", () => {
    const m = buildAlertMessage(ctx({}));
    expect(m.title).toBe("A scheduled LinkedIn post was NOT posted (missed)");
    expect(m.body).not.toContain(LOOKED);
    expect(m.body).toContain("Post it now or pick a new time: http://localhost:3000/posts/p1");
  });
});
