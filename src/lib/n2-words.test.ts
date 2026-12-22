// S-178 N2: the words of a post whose NEWER try failed for good after a person looked for an older attempt. Pure functions, no database.
import { describe, expect, it } from "vitest";
import { describeVariant } from "@/lib/status";
import { failedAfterEarlierLook, scopeToThisAttempt } from "@/lib/check-by-hand-words";
import { buildAlertMessage } from "@/lib/alerts";
import { toWeekRow, weekTopLines, buildWeek, type WeekRowInput } from "@/lib/week-view";

const BARE_NOTHING = /Nothing was posted(?! by this attempt)/i;
const base = { status: "failed", externalUrl: null, platform: "linkedin", attemptCount: 2 } as const;
const msg400 = "LinkedIn does not accept this post (HTTP 400). Nothing was posted. Check the text and try again.";

describe("N2: scoping 'Nothing was posted' to the try", () => {
  it("rewrites every bare sentence and leaves an already-scoped one alone", () => {
    expect(scopeToThisAttempt("A. Nothing was posted. B.")).toBe("A. Nothing was posted by this attempt. B.");
    expect(scopeToThisAttempt("Nothing was posted by this attempt. If the same text was posted it may be live.")).toBe("Nothing was posted by this attempt. If the same text was posted it may be live.");
    expect(scopeToThisAttempt("Nothing was posted. Nothing was posted.")).toBe("Nothing was posted by this attempt. Nothing was posted by this attempt.");
  });
  it("failedAfterEarlierLook says the try's own words, then the look; a missing message never claims proof", () => {
    const t = failedAfterEarlierLook(msg400, "LinkedIn");
    expect(t).not.toMatch(BARE_NOTHING);
    expect(t).toContain("Nothing was posted by this attempt.");
    expect(t).toContain("did not see this post");
    expect(t).toContain("Spectravo cannot check LinkedIn for you");
    expect(failedAfterEarlierLook(null, "LinkedIn")).not.toMatch(/Nothing was posted/i);
  });
});

describe("N2: describeVariant", () => {
  const newestFailed = { status: "failed", errorMessage: msg400, errorCode: "bad_request" };
  it("an older look + a newest failure with another code: the post-level words keep the look and set the flag", () => {
    const s = describeVariant({ ...base, attempt: newestFailed, anyLookNotSeen: true });
    expect(s.lookedNotSeen).toBe(true);
    expect(s.detail).not.toMatch(BARE_NOTHING);
    expect(s.detail).toContain("did not see this post");
    expect(s.detail).toContain("Spectravo tried 2 times.");
  });
  it("CONTROL: no look at all keeps the stored sentence and sets no flag", () => {
    const s = describeVariant({ ...base, attempt: newestFailed });
    expect(s.lookedNotSeen).toBeUndefined();
    expect(s.detail).toContain("Nothing was posted. Check the text");
  });
  it("the newest attempt being the look still reads the look's own sentence", () => {
    const s = describeVariant({ ...base, attempt: { status: "failed", errorMessage: "x", errorCode: "confirmed_absent_by_user" } });
    expect(s.lookedNotSeen).toBe(true);
    expect(s.detail).toContain("You looked on LinkedIn and did not see this post");
  });
});

describe("N2: /week and the alert", () => {
  const opts = { timeZone: "UTC", now: new Date("2026-12-22T12:00:00Z"), graceMinutes: 15, maxAttempts: 4 };
  const row = (extra: Partial<WeekRowInput>): WeekRowInput => ({
    variantId: "v1", postId: "p1", platform: "linkedin", status: "failed", body: "words", at: new Date("2026-12-22T10:00:00Z"), externalUrl: null,
    scheduledAt: null, scheduledTimezone: null, retryAt: null, attemptStatus: "failed", attemptError: msg400, attemptCode: "bad_request", attemptCount: 2, ...extra,
  });
  it("the row keeps the look and the top line does not call it proven", () => {
    const r = toWeekRow(row({ anyLookNotSeen: true }), opts);
    expect(r.notSeen).toBe(true);
    expect(r.detail).not.toMatch(BARE_NOTHING);
    const top = weekTopLines(buildWeek([row({ anyLookNotSeen: true })], opts));
    expect(top.needs).toBeNull();
    expect(top.looked).toMatch(/^1 post: you looked/);
  });
  it("CONTROL: the same row with no look is proven, as before", () => {
    const top = weekTopLines(buildWeek([row({})], opts));
    expect(top.needs).toContain("Nothing was posted for it");
    expect(top.looked).toBeNull();
  });
  it("the failed alert warns above the line that sends it again, only when a look is known", () => {
    const ctx = { kind: "failed", platformName: "LinkedIn", accountLabel: "x", postBody: "words", scheduledAt: null, timeZone: null, externalUrl: null, attemptsMade: 2, humanOnly: true, profileUrl: null, statusUrl: "http://x/posts/1", graceMinutes: 15, hardExpiresAt: null } as const;
    const looked = buildAlertMessage({ ...ctx, errorMessage: failedAfterEarlierLook(msg400, "LinkedIn"), lookedNotSeen: true });
    expect(looked.body).toContain("you will have the same post twice");
    expect(looked.body.indexOf("you will have the same post twice")).toBeLessThan(looked.body.indexOf("Open it to fix or try again"));
    const plain = buildAlertMessage({ ...ctx, errorMessage: msg400 });
    expect(plain.body).not.toContain("same post twice");
  });
});
