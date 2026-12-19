import { describe, expect, it } from "vitest";
import { describeVariant } from "./status";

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

  it("paused says the login stopped, names the platform, and promises nothing was lost", () => {
    const s = describeVariant({ status: "paused", externalUrl: null, attempt: null, platform: "linkedin" });
    expect(s).toMatchObject({ state: "paused", label: "Paused", link: null, inFlight: false });
    expect(s.detail).toContain("login for LinkedIn no longer works");
    expect(s.detail).toContain("Nothing was posted and nothing was lost");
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
