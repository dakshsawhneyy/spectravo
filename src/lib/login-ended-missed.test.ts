// M5a A3, S-165 F1: a paused post that ends Missed must show its TRUE cause on all three screens (post page, /week, the urgent alert).
// Before this fix every Missed post said "the worker was probably not running", also when the LinkedIn login had ended (S-164 F1). No database.
import { describe, expect, it } from "vitest";
import { describeVariant } from "@/lib/status";
import { toWeekRow, type WeekRowInput } from "@/lib/week-view";
import { buildAlertMessage, type AlertContext } from "@/lib/alerts";
import { loginEndedMissedMessage } from "@/lib/platform-name";
import { LOGIN_ENDED_MISSED_CODE, LOGIN_ENDED_MISSED_SQL } from "@/lib/missed-cause";

const due = new Date("2026-12-17T16:30:00Z");
const missed = (extra: Record<string, unknown> = {}) =>
  describeVariant({ status: "missed", externalUrl: null, attempt: null, platform: "linkedin", scheduledAt: due, scheduledTimezone: "Asia/Kolkata", graceMinutes: 15, ...extra });

/** Words that blame the server / the worker / Spectravo's own process. They are false when the real cause is the login. */
const WRONG_CAUSE = /worker|not running|probably|is spectravo running/i;
/** Words a person should never read: plumbing, secrets. */
const JARGON = /token|secret|oauth|401|bearer|refresh|credential/i;

describe("S-165 F1: the Missed sentence names the real cause when the post was paused for its login", () => {
  it("post page: login ended, not reconnected within the grace; never the worker", () => {
    const s = missed({ missedLoginEnded: true });
    expect(s).toMatchObject({ state: "missed", label: "Missed", inFlight: false });
    expect(s.detail).toContain("your LinkedIn login had ended");
    expect(s.detail).toContain("not reconnected within 15 minutes");
    expect(s.detail).toContain("NOT posted late");
    expect(s.detail).toContain("Nothing was posted");
    expect(s.detail).toContain("Thu, 17 Dec 2026, 22:00 (Asia/Kolkata)");
    expect(s.detail).not.toMatch(WRONG_CAUSE);
    expect(s.detail).not.toMatch(JARGON);
    expect(s.detail).not.toContain("@");
  });
  it("post page: the grace comes from the setting, and the platform name from the post (platform-neutral)", () => {
    expect(missed({ missedLoginEnded: true, graceMinutes: 45 }).detail).toContain("within 45 minutes");
    const x = missed({ missedLoginEnded: true, platform: "x" });
    expect(x.detail).toContain("your X login had ended");
    expect(x.detail).not.toContain("LinkedIn");
  });
  it("post page: a Missed post WITHOUT the cause (the worker really was down, or Bluesky) keeps the old sentence byte for byte", () => {
    for (const platform of ["bluesky", "linkedin", undefined]) {
      const s = missed({ platform });
      expect(s.detail).toContain("(the worker was probably not running)");
      expect(s.detail).not.toContain("login");
    }
  });
  it("post page: the cause flag only matters for a Missed post", () => {
    for (const status of ["failed", "scheduled", "paused", "published"]) {
      expect(describeVariant({ status, externalUrl: null, attempt: null, platform: "linkedin", scheduledAt: due, now: due, missedLoginEnded: true }).detail, status).not.toContain("had ended and was not reconnected");
    }
  });

  const row = (over: Partial<WeekRowInput> = {}): WeekRowInput => ({
    variantId: "v1", postId: "p1", platform: "linkedin", status: "missed", body: "A post", at: due, externalUrl: null, scheduledAt: due, scheduledTimezone: "Asia/Kolkata",
    retryAt: null, attemptStatus: null, attemptError: null, attemptCount: 0, ...over,
  });
  const OPTS = { timeZone: "Asia/Kolkata", now: new Date("2026-12-18T08:00:00Z"), graceMinutes: 15, maxAttempts: 4 };
  it("/week: the same cause, in the same words", () => {
    const r = toWeekRow(row({ missedLoginEnded: true }), OPTS);
    expect(r).toMatchObject({ state: "missed", label: "Missed" });
    expect(r.detail).toContain("LinkedIn login had ended");
    expect(r.detail).toContain("not reconnected within 15 minutes");
    expect(r.detail).toContain("not posted late");
    expect(r.detail).toContain("Nothing was posted");
    expect(r.detail).not.toMatch(WRONG_CAUSE);
    expect(r.detail).not.toMatch(JARGON);
  });
  it("/week: no cause recorded -> the old sentence, unchanged (Bluesky and a real worker outage)", () => {
    for (const platform of ["bluesky", "linkedin"] as const) {
      expect(toWeekRow(row({ platform }), OPTS).detail).toBe("Spectravo could not send it within 15 minutes of that time (it was probably not running), so it was not posted late. Nothing was posted.");
    }
  });

  const ctx = (over: Partial<AlertContext> = {}): AlertContext => ({
    kind: "missed", platformName: "LinkedIn", accountLabel: "Fake Poster", postBody: "Day 7 of building Spectravo", scheduledAt: due, timeZone: "Asia/Kolkata", externalUrl: null,
    errorMessage: null, attemptsMade: 1, profileUrl: null, statusUrl: "http://localhost:3000/posts/abc", graceMinutes: 15, humanOnly: true, ...over,
  });
  it("urgent alert: the login is named as the cause; no worker; no '@' before a display name", () => {
    const m = buildAlertMessage(ctx({ loginEnded: true }));
    expect(m.title).toMatch(/NOT posted/);
    expect(m.urgent).toBe(true);
    expect(m.body).toContain("(to Fake Poster)");
    expect(m.body).not.toContain("@");
    expect(m.body).toContain("your LinkedIn login had ended");
    expect(m.body).toContain("not reconnected within 15 minutes");
    expect(m.body).toContain("NOT posted late");
    expect(m.body).toContain("22:00");
    expect(m.body).toContain("Reconnect LinkedIn");
    expect(m.body).toMatch(/post it now or pick a new time/i);
    expect(m.body).toContain("http://localhost:3000/posts/abc");
    expect(m.body).not.toMatch(WRONG_CAUSE);
    expect(m.body).not.toMatch(JARGON);
  });
  it("urgent alert: a LinkedIn post missed because the worker was down keeps that cause, but a display name never gets an '@'", () => {
    const m = buildAlertMessage(ctx({}));
    expect(m.body).toContain("(the worker was probably not running)");
    expect(m.body).toContain("(to Fake Poster)");
    expect(m.body).not.toContain("@");
  });
  it("urgent alert: Bluesky (a handle) is byte for byte what it was: '@handle' and the worker sentence", () => {
    const m = buildAlertMessage(ctx({ platformName: "Bluesky", accountLabel: "daksh.bsky.social", humanOnly: false }));
    expect(m.body).toContain("(to @daksh.bsky.social)");
    expect(m.body).toContain("(the worker was probably not running)");
  });
  it("a failed LinkedIn post also loses the '@' before the display name; Bluesky keeps it", () => {
    expect(buildAlertMessage(ctx({ kind: "failed", errorMessage: "LinkedIn refused this post. Nothing was posted." })).body).toContain("(to Fake Poster)");
    expect(buildAlertMessage(ctx({ kind: "failed", platformName: "Bluesky", accountLabel: "a.bsky.social", humanOnly: false, errorMessage: "x" })).body).toContain("(to @a.bsky.social)");
  });
});

describe("S-165 F1: the one stored sentence and the marker", () => {
  it("the stored sentence is plain, platform-neutral and names the grace", () => {
    const m = loginEndedMissedMessage("linkedin", 15);
    expect(m).toContain("LinkedIn login had ended");
    expect(m).toContain("15 minutes");
    expect(m).toContain("Nothing was posted");
    expect(m).not.toMatch(WRONG_CAUSE);
    expect(m).not.toMatch(JARGON);
    expect(loginEndedMissedMessage("x", 30)).toContain("X login had ended");
  });
  it("the marker code is one fixed word, and the read-side SQL only trusts the NEWEST attempt of THIS schedule", () => {
    expect(LOGIN_ENDED_MISSED_CODE).toBe("login_ended_missed");
    expect(LOGIN_ENDED_MISSED_SQL).toContain(`'${LOGIN_ENDED_MISSED_CODE}'`);
    expect(LOGIN_ENDED_MISSED_SQL).toContain("attempts_at_schedule"); // a post the person re-scheduled and that was missed again for another reason is not this cause
    expect(LOGIN_ENDED_MISSED_SQL).toContain("max(attempt_number)"); // the newest attempt only
  });
});
