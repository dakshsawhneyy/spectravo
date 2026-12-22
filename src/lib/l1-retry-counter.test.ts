// S-174 L1 (Skeptic S-170): after G1's uncounted retry the page said "Attempt 4 did not go out ... (attempt 4 of 4)" and then attempt 5 went out.
// The retry sentence now counts from `attempts_at_schedule` (the number the worker's own budget uses): with base 0 (the normal case) the words are exactly the
// old ones; with a base it names the real next attempt and which try of the budget it is. No database: the rule is in status.ts / week-view.ts.
import { describe, expect, it } from "vitest";
import { describeVariant } from "@/lib/status";
import { toWeekRow, type WeekRowInput } from "@/lib/week-view";
import { retryDelayMs, MAX_ATTEMPTS } from "@/lib/retry-policy";

const NOW = new Date("2026-12-22T10:00:00Z");
const RETRY_AT = new Date("2026-12-22T10:05:00Z");
const retry = (made: number, base: number | undefined, platform = "linkedin") =>
  describeVariant({
    status: "scheduled", externalUrl: null, attempt: { status: "failed", errorMessage: "LinkedIn is busy. Nothing was posted." }, scheduledAt: NOW, scheduledTimezone: "UTC",
    retryAt: RETRY_AT, attemptCount: made, attemptsAtSchedule: base, maxAttempts: 4, now: NOW, platform,
  }).detail;

describe("L1: the retry sentence counts the way the worker's budget counts", () => {
  it("base 0 (or not given): exactly the old words, for LinkedIn and for Bluesky", () => {
    for (const base of [0, undefined]) {
      expect(retry(1, base)).toBe("Attempt 1 did not go out: LinkedIn is busy. Nothing was posted. Spectravo will try again at Tue, 22 Dec 2026, 10:05 (attempt 2 of 4).");
      expect(retry(3, base)).toContain("(attempt 4 of 4)");
    }
    expect(retry(2, 0, "bluesky")).toContain("(attempt 3 of 4)");
  });
  it("after G1's uncounted retry (4 attempts made, base 1) the 5th attempt is named as the 5th, and as try 4 of 4: never 'attempt 4 of 4'", () => {
    const d = retry(4, 1);
    expect(d).toContain("Attempt 4 did not go out");
    expect(d).toContain("(attempt 5, which is try 4 of the 4 Spectravo allows)");
    expect(d).not.toContain("attempt 4 of 4");
  });
  it("after 'Send again' / 'Post it now' (the budget starts again at the attempts so far)", () => {
    expect(retry(5, 4)).toContain("(attempt 6, which is try 2 of the 4 Spectravo allows)");
    expect(retry(1, 1)).toContain("(attempt 2, which is try 1 of the 4 Spectravo allows)");
  });
  it("for every state the worker can reach, the sentence is true: the attempt named is made + 1 and the try is (made + 1 - base) of 4, never a repeat of a made attempt", () => {
    for (let made = 1; made <= 9; made++) {
      for (let base = 0; base < made; base++) {
        // the worker retries only while the counted tries are under the budget (settleFailed: used = made - base < MAX_ATTEMPTS)
        if (retryDelayMs(made - base, MAX_ATTEMPTS) === null) continue;
        const d = retry(made, base);
        const named = base === 0 ? /\(attempt (\d+) of 4\)/.exec(d) : /\(attempt (\d+), which is try (\d+) of the 4/.exec(d);
        expect(named, `${made}/${base}: ${d}`).not.toBeNull();
        expect(Number(named![1]), `${made}/${base}`).toBe(made + 1);
        if (base > 0) expect(Number(named![2]), `${made}/${base}`).toBe(made + 1 - base);
        expect(Number(named![1])).toBeGreaterThan(made);
      }
    }
  });
  it("/week says the same words as the post page", () => {
    const row: WeekRowInput = {
      variantId: "v", postId: "p", platform: "linkedin", status: "scheduled", body: "hello", at: RETRY_AT, externalUrl: null, scheduledAt: NOW, scheduledTimezone: "UTC", retryAt: RETRY_AT,
      attemptStatus: "failed", attemptError: "LinkedIn is busy. Nothing was posted.", attemptCount: 4, attemptsAtSchedule: 1,
    };
    const w = toWeekRow(row, { timeZone: "UTC", now: NOW, graceMinutes: 15, maxAttempts: 4 });
    expect(w.state).toBe("retrying");
    expect(w.detail).toContain("(attempt 5, which is try 4 of the 4 Spectravo allows)");
    expect(w.detail).not.toContain("attempt 4 of 4");
    expect(toWeekRow({ ...row, attemptCount: 1, attemptsAtSchedule: 0 }, { timeZone: "UTC", now: NOW, graceMinutes: 15, maxAttempts: 4 }).detail).toContain("(attempt 2 of 4)");
  });
});
