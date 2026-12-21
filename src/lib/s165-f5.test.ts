// S-165 F5 (info items of S-164 that were trivial): 2. the "login ended" alert tells the truth about the grace; 3. the composer chip for a paused tab.
import { describe, expect, it } from "vitest";
import { buildAlertMessage, type AlertContext } from "@/lib/alerts";
import { STATUS_WORDS } from "@/lib/composer-v3";

const ctx = (over: Partial<AlertContext> = {}): AlertContext => ({
  kind: "connection_expired", platformName: "LinkedIn", accountLabel: "Fake Poster", postBody: "", scheduledAt: null, timeZone: null, externalUrl: null, errorMessage: null,
  attemptsMade: 0, profileUrl: null, statusUrl: "http://localhost:3000/connect/linkedin", graceMinutes: 15, humanOnly: true, ...over,
});

describe("S-165 F5.2: the 'login ended' alert says what a late reconnect does", () => {
  it("with paused posts: a post more than the grace past its time by then becomes Missed, never posted late (the grace comes from the setting)", () => {
    for (const n of [1, 2, 7]) {
      const body = buildAlertMessage(ctx({ pausedCount: n })).body;
      expect(body).toContain("Reconnect to resume");
      expect(body).toContain("more than 15 minutes past its time by then becomes Missed");
      expect(body).toContain("never posted late");
    }
    expect(buildAlertMessage(ctx({ pausedCount: 2, graceMinutes: 45 })).body).toContain("more than 45 minutes past its time");
  });
  it("with no paused post (or no count asked): no sentence about Missed", () => {
    expect(buildAlertMessage(ctx({ pausedCount: 0 })).body).not.toMatch(/Missed|never posted late/);
    expect(buildAlertMessage(ctx({ pausedCount: undefined })).body).not.toMatch(/never posted late/);
  });
  it("no jargon, no '@' before the display name", () => {
    const body = buildAlertMessage(ctx({ pausedCount: 3 })).body;
    expect(body).not.toMatch(/token|401|oauth|secret|@/i);
  });
});

describe("S-165 F5.3: the composer chip for a paused tab", () => {
  it("says 'Paused', not the raw word 'paused'", () => {
    expect(STATUS_WORDS.paused).toBe("Paused");
  });
});
