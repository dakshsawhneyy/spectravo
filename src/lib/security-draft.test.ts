import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// S-184 item 5: the SECURITY.md draft stays a DRAFT with gaps for Daksh until he decides: no real email, no invented promise, not published at the root.
const root = path.resolve(__dirname, "../..");
const draft = readFileSync(path.join(root, "docs/SECURITY.draft.md"), "utf8");
// S-185 F7: what counts as an invented promise of time. The text may only say WHEN through a visible gap for Daksh (`[DAKSH TO DECIDE: ...]`).
// Common ways to promise a time (each is a fixture below): "within 48 hours", "within 48h", "within a week", "in 3 business days", "7 days", "two weeks",
// "next business day", "same day", "by the end of the week", "24/7", "SLA".
const WORD = "(?:(?:an?\\s+)?(?:few|couple|several)(?:\\s+of)?|an?|one|two|three|four|five|six|seven|eight|nine|ten|twelve|fourteen|thirty|sixty|ninety)";
const WORD_N = "(?:(?:an?\\s+)?(?:few|couple|several)(?:\\s+of)?|one|two|three|four|five|six|seven|eight|nine|ten|twelve|fourteen|thirty|sixty|ninety)"; // a number said in words (not "a"/"an")
const UNIT = "(?:h|hrs?|hours?|days?|weeks?|fortnights?|months?)";
const TIME_PROMISES: RegExp[] = [
  new RegExp(`\\b\\d+\\s*[- ]?${UNIT}\\b`, "i"), // 48h, 48 hours, 7 days, 7-day
  new RegExp(`\\b(?:within|in|under|inside|after)\\s+(?:about\\s+|around\\s+|roughly\\s+)?(?:\\d+|${WORD})\\s*[- ]?(?:${UNIT}|business|working)\\b`, "i"), // within a week, in two days, in 3 business days
  new RegExp(`\\b${WORD}\\s+(?:business|working)\\s+days?\\b`, "i"), // two business days
  new RegExp(`\\b${WORD_N}\\s*[- ]?${UNIT}\\b`, "i"), // two weeks, one day, a few days ("a week of work" alone is not a promise)
  /\b(?:business|working)[- ]days?\b/i,
  /\bworkdays?\b/i,
  /\b(?:next|same)[- ](?:business[- ]|working[- ])?(?:day|week)\b/i, // next business day, same day
  /\bby (?:the )?(?:end|close) of (?:the |next )?(?:day|week|month|business)\b/i,
  /\b24\s*\/\s*7\b/,
  /\bSLA\b/i,
  /\b(?:turnaround|response time|response window)\s+of\b/i,
];
/** The reader's text without the visible gaps. */
const withoutGaps = (t: string) => t.replace(/\[DAKSH TO (?:DECIDE|SET)[^\]]*\]/g, "");
const promisesATime = (t: string) => TIME_PROMISES.some((re) => re.test(withoutGaps(t)));
const body = draft.replace(/<!--[\s\S]*?-->/, ""); // the reader's text, without the note to Daksh

describe("S-185 F7: the no-invented-SLA check knows the common ways to promise a time", () => {
  it("catches each phrasing (the Skeptic's K6 and the usual others)", () => {
    for (const s of [
      "We reply within 48h, and send a fix within a week.", // K6
      "We acknowledge within 48 hours.",
      "within 2 days", "within two days", "within a day", "within one week", "within a month", "within 24h", "in 3 business days", "in a few days",
      "We answer in 7 days.", "7-day response", "a 90 days disclosure window", "two weeks to fix", "14 days", "5 working days",
      "two business days", "on the next business day", "the same day", "by the end of the week", "by end of day", "support 24/7", "our SLA is", "a response time of",
      "usually inside a week",
    ]) {
      expect(promisesATime(s), s).toBe(true);
    }
  });

  it("lets the visible gaps and ordinary sentences through", () => {
    for (const s of [
      "We acknowledge your report within [DAKSH TO DECIDE: number of days].",
      "Send a fix, or a written plan with a date, within [DAKSH TO DECIDE: number of days] [DAKSH TO SET EMAIL]",
      "Output of an automated scanner pasted without a working proof of impact.",
      "Spectravo is built in public, version 1, Node 22, 2FA, AES-256.",
      "A day in the life; a week of work; this month's changes.",
    ]) {
      expect(promisesATime(s), s).toBe(false);
    }
  });
});

describe("S-184 SECURITY.draft.md", () => {
  it("is not published (no SECURITY.md at the root or in .github/) while the gaps are open", () => {
    expect(existsSync(path.join(root, "SECURITY.md"))).toBe(false);
    expect(existsSync(path.join(root, ".github/SECURITY.md"))).toBe(false);
  });

  it("has every part the brief asks for", () => {
    for (const h of ["## Supported versions", "## Reporting a vulnerability", "## What to expect", "## Scope", "**Out of scope**", "## What we do not accept", "## Good-faith research (safe harbour)"]) {
      expect(body, h).toContain(h);
    }
    expect(body).toContain("Report a vulnerability"); // GitHub private vulnerability reporting
  });

  it("leaves the email and the response times as visible gaps for Daksh, and holds no email address and no promised number of days", () => {
    expect(body).toContain("[DAKSH TO SET EMAIL]");
    expect(body.match(/\[DAKSH TO DECIDE/g)!.length).toBeGreaterThanOrEqual(4);
    expect(draft).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/); // no email address anywhere, comment included
    expect(promisesATime(body), "the draft promises a time; only a [DAKSH TO DECIDE ...] gap may say when").toBe(false);
  });

  it("recovery.md is a draft too: it says the proposed command is not built, and package.json has no such script", () => {
    expect(readFileSync(path.join(root, "docs/recovery.md"), "utf8")).toContain("Nothing here is built");
    const scripts = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).scripts as Record<string, string>;
    expect(Object.keys(scripts).filter((k) => /reset/i.test(k))).toEqual([]);
    expect(existsSync(path.join(root, "scripts/reset-password.ts"))).toBe(false);
  });
});
