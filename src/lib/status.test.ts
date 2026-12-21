import { describe, expect, it } from "vitest";
import { describeVariant } from "./status";
import { interruptedMessage, notSureDetail, notSureHumanDetail, unexpectedErrorMessage } from "@/lib/platform-name";
import { NETWORK_BROKE, UNREADABLE_SUCCESS, explainTimeout, explainUnsure } from "@/providers/linkedin-errors";

const now = new Date("2026-12-04T10:00:00Z");

describe("status wording", () => {
  it("queued -> publishing -> live (with link)", () => {
    expect(describeVariant({ status: "scheduled", externalUrl: null, attempt: null })).toMatchObject({ state: "queued", inFlight: true });
    expect(describeVariant({ status: "publishing", externalUrl: null, attempt: { status: "started", errorMessage: null } })).toMatchObject({
      state: "publishing",
      inFlight: true,
    });
    const live = describeVariant({ status: "published", externalUrl: "https://bsky.app/profile/a/post/b", attempt: { status: "succeeded", errorMessage: null } });
    expect(live).toMatchObject({ state: "live", link: "https://bsky.app/profile/a/post/b", inFlight: false });
  });

  it("unknown says 'not sure yet' in plain words and keeps checking", () => {
    const s = describeVariant({ status: "publishing", externalUrl: null, attempt: { status: "unknown", errorMessage: "timeout" } });
    expect(s.state).toBe("unknown");
    expect(s.detail).toMatch(/not sure yet/i);
    expect(s.detail).toMatch(/checking/i);
    expect(s.inFlight).toBe(true);
    expect(s.link).toBeNull();
  });

  it("paused says the login ended, names the platform, and promises nothing was lost", () => {
    const s = describeVariant({ status: "paused", externalUrl: null, attempt: null, platform: "linkedin" });
    expect(s).toMatchObject({ state: "paused", label: "Paused", link: null, inFlight: false });
    expect(s.detail).toContain("Paused: your LinkedIn login ended.");
    expect(s.detail).toContain("Nothing was posted and nothing was lost");
  });

  // M5a A3 (design 5c "While paused", test 46): the words, and the exact moment they change.
  describe("paused: when it would now be missed", () => {
    const due = new Date("2026-12-17T16:30:00Z");
    const at = (ms: number) => new Date(due.getTime() + ms);
    const shown = (now: Date, extra: Partial<Parameters<typeof describeVariant>[0]> = {}) =>
      describeVariant({ status: "paused", externalUrl: null, attempt: null, platform: "linkedin", scheduledAt: due, scheduledTimezone: "Asia/Kolkata", graceMinutes: 15, now, ...extra });

    it("before its time: 'Paused', says when it is due, how reconnecting works, and that a late post is Missed, never sent late", () => {
      const s = shown(at(-3_600_000));
      expect(s.label).toBe("Paused");
      expect(s.pastGrace).toBeUndefined();
      expect(s.detail).toContain("Paused: your LinkedIn login ended.");
      expect(s.detail).toContain("It is due Thu, 17 Dec 2026, 22:00 (Asia/Kolkata)");
      expect(s.detail).toContain("Reconnect LinkedIn to resume it.");
      expect(s.detail).toContain("more than 15 minutes past its time by then, it becomes Missed instead: it is never posted late");
    });
    it("late by less than the grace, and by exactly the grace: still 'Paused' (a reconnect would still send it)", () => {
      expect(shown(at(14 * 60_000)).label).toBe("Paused");
      expect(shown(at(15 * 60_000)).label).toBe("Paused"); // exactly 15 min: the claim (>= now - grace) still accepts it
      expect(shown(at(15 * 60_000)).detail).toContain("It was due Thu, 17 Dec 2026, 22:00");
    });
    it("one millisecond past the grace: 'Paused, would now be missed', and it says reconnecting makes it Missed", () => {
      const s = shown(at(15 * 60_000 + 1));
      expect(s).toMatchObject({ state: "paused", label: "Paused, would now be missed", pastGrace: true, inFlight: false });
      expect(s.detail).toContain("more than 15 minutes ago");
      expect(s.detail).toContain("it becomes Missed");
      expect(s.detail).toContain("never posted late");
    });
    it("uses the configured grace, not a fixed 15", () => {
      expect(shown(at(20 * 60_000), { graceMinutes: 30 }).label).toBe("Paused");
      expect(shown(at(31 * 60_000), { graceMinutes: 30 }).label).toBe("Paused, would now be missed");
    });
    it("never promises a retry: no 'try again', 'retry', 'will be sent', in either wording; no platform jargon", () => {
      for (const ms of [-3_600_000, 20 * 60_000]) {
        const d = shown(at(ms)).detail;
        expect(d).not.toMatch(/try again|retry|retrying|we will|will be sent|token|401|oauth/i);
      }
    });
    it("names whichever platform it is (platform-neutral), and never says Bluesky for a LinkedIn tab", () => {
      expect(shown(at(0), { platform: "x" }).detail).toContain("your X login ended");
      expect(shown(at(0)).detail).not.toContain("Bluesky");
    });
    it("a paused post with no time on record still reads sensibly (no 'undefined', no date)", () => {
      const s = describeVariant({ status: "paused", externalUrl: null, attempt: null, platform: "linkedin", now: due });
      expect(s.detail).not.toMatch(/undefined|null|Invalid/);
      expect(s.label).toBe("Paused");
    });
  });

  it("failed shows the plain reason and stops refreshing", () => {
    const s = describeVariant({ status: "failed", externalUrl: null, attempt: { status: "failed", errorMessage: "Bluesky refused this post. Nothing was posted." } });
    expect(s).toMatchObject({ state: "failed", inFlight: false });
    expect(s.detail).toBe("Bluesky refused this post. Nothing was posted.");
  });
});

describe("scheduling states (M3)", () => {
  it("scheduled: shows the time in the user's zone AND in UTC; does not refresh while far away", () => {
    const s = describeVariant({
      status: "scheduled",
      externalUrl: null,
      attempt: null,
      scheduledAt: new Date("2026-12-04T16:30:00Z"),
      scheduledTimezone: "Asia/Kolkata",
      now,
    });
    expect(s).toMatchObject({ state: "scheduled", label: "Scheduled", inFlight: false });
    expect(s.detail).toContain("22:00");
    expect(s.detail).toContain("Asia/Kolkata");
    expect(s.detail).toContain("2026-12-04 16:30 UTC");
  });

  it("scheduled and due within 2 minutes: keep refreshing so it flips by itself", () => {
    const s = describeVariant({ status: "scheduled", externalUrl: null, attempt: null, scheduledAt: new Date(now.getTime() + 60_000), scheduledTimezone: "UTC", now });
    expect(s).toMatchObject({ state: "scheduled", inFlight: true });
  });

  it("due and waiting for the worker: queued; a few minutes overdue asks 'is Spectravo running?'", () => {
    const fresh = describeVariant({ status: "scheduled", externalUrl: null, attempt: null, scheduledAt: new Date(now.getTime() - 5000), now });
    expect(fresh).toMatchObject({ state: "queued", detail: "Waiting for the worker to pick it up." });
    const late = describeVariant({ status: "scheduled", externalUrl: null, attempt: null, scheduledAt: new Date(now.getTime() - 8 * 60_000), now });
    expect(late.state).toBe("queued");
    expect(late.late).toBeUndefined();
    expect(late.detail).toMatch(/8 minutes ago/);
    expect(late.detail).toMatch(/Is Spectravo running/);
    expect(late.detail).not.toMatch(/worker/i);
    expect(late.detail).toMatch(/more than 15 minutes late/);
  });

  it("S-157: more than 15 minutes late it will not be posted: says so, no 'worker', and is marked late; exactly 15 is still queued", () => {
    const edge = describeVariant({ status: "scheduled", externalUrl: null, attempt: null, scheduledAt: new Date(now.getTime() - 15 * 60_000), now });
    expect(edge.late).toBeUndefined();
    const late = describeVariant({ status: "scheduled", externalUrl: null, attempt: null, scheduledAt: new Date(now.getTime() - 48 * 60_000), now });
    expect(late).toMatchObject({
      state: "queued",
      late: true,
      inFlight: false,
      detail: "This will not be posted (it is more than 15 minutes late) and will show as Missed. Is Spectravo running?",
    });
    expect(late.detail).not.toMatch(/worker/i);
    // the window is the configured one, not a fixed 15
    const custom = describeVariant({ status: "scheduled", externalUrl: null, attempt: null, scheduledAt: new Date(now.getTime() - 20 * 60_000), graceMinutes: 30, now });
    expect(custom.late).toBeUndefined();
  });

  it("S-157: a login token in a platform's error text never reaches the screen (same scrub as the export), on the failed and the retrying line", () => {
    const jwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJ1c2VyLTEifQ", "c2lnbmF0dXJlLXRlc3Q"].join("."); // joined at run time: a whole token in the source is flagged by the secret scan
    const dirty = `LinkedIn refused this post. Bearer abcdefgh12345678xyz and ${jwt}.`;
    const failed = describeVariant({ status: "failed", externalUrl: null, attempt: { status: "failed", errorMessage: dirty }, now });
    expect(failed.detail).toBe("LinkedIn refused this post. [hidden] and [hidden].");
    const retry = describeVariant({
      status: "scheduled", externalUrl: null, attempt: { status: "failed", errorMessage: dirty }, scheduledAt: new Date(now.getTime() - 60_000), retryAt: new Date(now.getTime() + 5 * 60_000), attemptCount: 1, maxAttempts: 4, now,
    });
    expect(retry.detail).toContain("[hidden] and [hidden]");
    for (const text of [failed.detail, retry.detail]) {
      expect(text).not.toMatch(/Bearer\s+\S{8,}/);
      expect(text).not.toContain("abcdefgh12345678xyz");
      expect(text).not.toContain("eyJ");
    }
    // ordinary sentences are untouched
    expect(describeVariant({ status: "failed", externalUrl: null, attempt: { status: "failed", errorMessage: "Bluesky is limiting how fast we can post right now. Nothing was posted." }, now }).detail).toBe(
      "Bluesky is limiting how fast we can post right now. Nothing was posted.",
    );
  });

  it("retrying: says what went wrong, when it tries again, and which attempt", () => {
    const s = describeVariant({
      status: "scheduled",
      externalUrl: null,
      attempt: { status: "failed", errorMessage: "Bluesky is limiting how fast we can post right now. Nothing was posted." },
      scheduledAt: new Date("2026-12-04T09:59:00Z"),
      retryAt: new Date("2026-12-04T10:05:00Z"),
      scheduledTimezone: "UTC",
      attemptCount: 2,
      maxAttempts: 4,
      now,
    });
    expect(s).toMatchObject({ state: "retrying", label: "Retrying" });
    expect(s.detail).toContain("Attempt 2 did not go out");
    expect(s.detail).toContain("limiting how fast");
    expect(s.detail).toContain("10:05");
    expect(s.detail).toContain("attempt 3 of 4");
  });

  it("cancelled: plainly says nothing was posted, stops refreshing", () => {
    expect(describeVariant({ status: "cancelled", externalUrl: null, attempt: null })).toMatchObject({
      state: "cancelled",
      label: "Cancelled",
      inFlight: false,
      detail: "You cancelled this post. Nothing was posted.",
    });
  });

  it("missed: says it was NOT posted late, why, and what to do", () => {
    const s = describeVariant({
      status: "missed",
      externalUrl: null,
      attempt: null,
      scheduledAt: new Date("2026-12-04T16:30:00Z"),
      scheduledTimezone: "Asia/Kolkata",
      graceMinutes: 15,
    });
    expect(s).toMatchObject({ state: "missed", label: "Missed", inFlight: false });
    expect(s.detail).toContain("22:00");
    expect(s.detail).toMatch(/NOT posted late/);
    expect(s.detail).toMatch(/within 15 minutes/);
    expect(s.detail).toMatch(/Post it now, or pick a new time/);
  });

  it("failed after several tries says how many", () => {
    const s = describeVariant({ status: "failed", externalUrl: null, attempt: { status: "failed", errorMessage: "Bluesky is limiting how fast we can post right now. Nothing was posted." }, attemptCount: 4 });
    expect(s.detail).toMatch(/tried 4 times/);
  });
});

// S-159 F1: for a platform nobody can look up (lookupPolicy "human-only", LinkedIn today) the shared 'unknown' sentences must be TRUE.
// "We're checking / this page updates by itself / until it says Live or Failed" is true for Bluesky (the resolver looks it up) and false for
// LinkedIn (nothing ever looks, nothing ever moves it). Bluesky's wording is pinned byte for byte by platform-name.test.ts (test 47).
describe("S-159 F1: 'Not sure yet' for a human-only platform", () => {
  const FALSE_FOR_LINKEDIN = /checking|updates by itself|refresh by itself|until it says Live or Failed|reload it/i;
  const unknown = (errorMessage: string | null, platform = "linkedin") =>
    describeVariant({ status: "publishing", externalUrl: null, attempt: { status: "unknown", errorMessage }, platform });

  it("shows the sentence the provider stored (open LinkedIn, look at Posts), and the page stops auto-refreshing", () => {
    const stored = explainUnsure(500);
    const s = unknown(stored);
    expect(s).toMatchObject({ state: "unknown", label: "Not sure yet", link: null, inFlight: false });
    expect(s.detail).toBe(stored);
    expect(s.detail).toContain("look at Posts");
    expect(s.detail).not.toMatch(FALSE_FOR_LINKEDIN);
  });

  it("every unknown sentence LinkedIn can store (each status, timeout, cut connection, no id, interrupted, unexpected error) is shown whole and says nothing false", () => {
    const stored = [
      ...[300, 307, 404, 409, 500, 502, 503, 504, 200, 202].map(explainUnsure),
      UNREADABLE_SUCCESS,
      explainTimeout(12),
      NETWORK_BROKE,
      interruptedMessage("linkedin", true),
      unexpectedErrorMessage("linkedin", true),
    ];
    for (const m of stored) {
      const s = unknown(m);
      expect(s.detail, m).toBe(m);
      expect(s.inFlight, m).toBe(false);
      expect(s.detail, m).not.toMatch(FALSE_FOR_LINKEDIN);
      expect(s.detail, m).toContain("look at Posts");
      expect(s.detail, m).toContain("will not send it again by itself");
    }
  });

  it("with no stored sentence it still says the true thing, in the platform's name", () => {
    for (const none of [null, "", "   "]) {
      const s = unknown(none);
      expect(s.detail).toBe(notSureHumanDetail("linkedin"));
      expect(s.detail).toContain("LinkedIn didn't give us a clear answer");
      expect(s.detail).toContain("open LinkedIn, go to your profile and look at Posts");
      expect(s.detail).not.toMatch(FALSE_FOR_LINKEDIN);
      expect(s.inFlight).toBe(false);
    }
  });

  it("Bluesky (and a post with no platform, as before M5) keeps the old sentence and keeps refreshing", () => {
    for (const platform of ["bluesky", undefined]) {
      const s = describeVariant({ status: "publishing", externalUrl: null, attempt: { status: "unknown", errorMessage: "timeout" }, platform });
      expect(s.detail).toBe(notSureDetail("bluesky"));
      expect(s.detail).toMatch(/we're checking/);
      expect(s.detail).toMatch(/updates by itself/);
      expect(s.inFlight).toBe(true);
    }
  });

  it("S-161 F2: the stored sentence goes through scrub() like the failed/retrying texts: a token-shaped piece never reaches the screen", () => {
    const jwt = ["eyJhbG...NiJ9", "eyJzdW...EifQ", "c2lnbmF0dXJlLXRlc3Q"].join("."); // joined at run time: a whole token in the source is flagged by the secret scan
    const plain = ["abcdefgh", "12345678xyz"].join("");
    const dirty = `${explainUnsure(500)} Debug: Bearer ${jwt} and Bearer ${plain}`;
    const s = unknown(dirty);
    expect(s.detail).toContain("look at Posts"); // our own words survive
    expect(s.detail).toContain("Debug: [hidden] and [hidden]");
    expect(s.detail).not.toContain("eyJ");
    expect(s.detail).not.toContain("abcdefgh12345678xyz");
    expect(s.detail).not.toMatch(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/);
    expect(s).toMatchObject({ state: "unknown", inFlight: false });
    // a clean stored sentence is untouched (scrub only blanks token shapes)
    expect(unknown(explainUnsure(500)).detail).toBe(explainUnsure(500));
  });

  it("only an UNKNOWN attempt changes: a LinkedIn post that is still 'started' keeps its sending sentence and keeps refreshing", () => {
    const s = describeVariant({ status: "publishing", externalUrl: null, attempt: { status: "started", errorMessage: null }, platform: "linkedin" });
    expect(s).toMatchObject({ state: "publishing", detail: "Sending it to LinkedIn now.", inFlight: true });
  });
});
