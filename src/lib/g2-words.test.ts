// S-168 G2: the Missed-because-the-login-ended sentence (pure functions): "Reconnect" only when the login is not known to work again.
import { describe, expect, it } from "vitest";
import { buildAlertMessage, type AlertContext } from "@/lib/alerts";
import { loginEndedNextStep } from "@/lib/platform-name";
import { describeVariant } from "@/lib/status";

const missed = (extra: { loginActive?: boolean; platform?: string } = {}) =>
  describeVariant({ status: "missed", externalUrl: null, attempt: null, scheduledAt: new Date("2026-12-20T10:00:00Z"), scheduledTimezone: "UTC", graceMinutes: 15, platform: "linkedin", missedLoginEnded: true, ...extra }).detail;

const ctx = (extra: Partial<AlertContext> = {}): AlertContext => ({
  kind: "missed", platformName: "LinkedIn", accountLabel: "Fake Poster", postBody: "hello", scheduledAt: new Date("2026-12-20T10:00:00Z"), timeZone: "UTC", externalUrl: null,
  errorMessage: null, attemptsMade: 1, profileUrl: null, humanOnly: true, statusUrl: "http://localhost:3000/posts/x", graceMinutes: 15, loginEnded: true, ...extra,
});

describe("S-168 G2: loginEndedNextStep", () => {
  it("says Reconnect when the login is not known to work (unknown, or ended)", () => {
    expect(loginEndedNextStep("LinkedIn")).toBe("Reconnect LinkedIn, then post it now or pick a new time");
    expect(loginEndedNextStep("LinkedIn", false)).toBe("Reconnect LinkedIn, then post it now or pick a new time");
  });
  it("says it is connected again when the login works", () => {
    expect(loginEndedNextStep("LinkedIn", true)).toBe("LinkedIn is connected again, so you can post it now or pick a new time");
  });
  it("names the platform it is given and never another one", () => {
    for (const a of [true, false, undefined]) expect(loginEndedNextStep("X", a)).not.toMatch(/Bluesky|LinkedIn/);
  });
});

describe("S-168 G2: the post page (status.ts) and the alert (alerts.ts)", () => {
  it("page: an older caller that does not know the login state keeps the old words, byte for byte", () => {
    expect(missed()).toContain("Nothing was posted. Reconnect LinkedIn, then post it now or pick a new time.");
  });
  it("page: login ended -> Reconnect; login works -> connected again; the cause sentence is the same either way", () => {
    expect(missed({ loginActive: false })).toContain("Reconnect LinkedIn, then post it now or pick a new time.");
    const ok = missed({ loginActive: true });
    expect(ok).toContain("Nothing was posted. LinkedIn is connected again, so you can post it now or pick a new time.");
    expect(ok).not.toContain("Reconnect");
    expect(ok).toContain("your LinkedIn login had ended and was not reconnected within 15 minutes");
  });
  it("page: a Missed post whose cause is the worker never mentions the login, whatever loginActive says", () => {
    const d = describeVariant({ status: "missed", externalUrl: null, attempt: null, scheduledAt: new Date("2026-12-20T10:00:00Z"), scheduledTimezone: "UTC", graceMinutes: 15, platform: "linkedin", loginActive: true });
    expect(d.detail).toContain("the worker was probably not running");
    expect(d.detail).not.toMatch(/connected again|Reconnect/);
  });
  it("alert: same rule, and the link stays at the end", () => {
    expect(buildAlertMessage(ctx()).body).toContain("Reconnect LinkedIn, then post it now or pick a new time: http://localhost:3000/posts/x");
    expect(buildAlertMessage(ctx({ loginActive: true })).body).toContain("LinkedIn is connected again, so you can post it now or pick a new time: http://localhost:3000/posts/x");
    expect(buildAlertMessage(ctx({ loginActive: true })).body).not.toContain("Reconnect");
  });
  it("alert: a Missed alert for the worker's cause is unchanged", () => {
    const b = buildAlertMessage(ctx({ loginEnded: false, loginActive: true })).body;
    expect(b).toContain("Post it now or pick a new time: http://localhost:3000/posts/x");
    expect(b).not.toMatch(/connected again|Reconnect/);
  });
});
