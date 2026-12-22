// M5a A5: the words and small rules that need no database (status.ts, week-view.ts, schedule-messages.ts, composer-v3.ts, human-only.ts).
import { describe, expect, it } from "vitest";
import { describeVariant } from "@/lib/status";
import { buildWeek, lookedLine, sectionWords, toWeekRow, unsureLine, weekTopLines, type WeekRowInput } from "@/lib/week-view";
import { SCHEDULE_MESSAGES, SCHEDULE_OK_CODES, bannerTabOf, messageFor } from "@/lib/schedule-messages";
import { statusWord } from "@/lib/composer-v3";
import { frozenSqlExcept, FROZEN_SQL } from "@/lib/move-to-scheduled";
import { humanCheckAfterMsOf } from "@/lib/human-only";
import { LINKEDIN_HUMAN_CHECK_AFTER_MS } from "@/providers/linkedin-config";
import { CHECK_MESSAGES } from "@/lib/check-by-hand-words";

const NOW = new Date("2026-12-22T10:00:00Z");
const OPTS = { timeZone: "UTC", now: NOW, graceMinutes: 15, maxAttempts: 4 };
const row = (over: Partial<WeekRowInput>): WeekRowInput => ({
  variantId: "v", postId: "p", platform: "linkedin", status: "publishing", body: "hello", at: NOW, externalUrl: null, scheduledAt: NOW, scheduledTimezone: "UTC", retryAt: null,
  attemptStatus: "unknown", attemptError: "LinkedIn did not confirm this post. It may or may not be live.", attemptCount: 1, ...over,
});

describe("status.ts: 'confirmed by you'", () => {
  it("a post a person marked live says so in its label and sentence, keeps its link, and is not in flight", () => {
    const s = describeVariant({ status: "published", externalUrl: "https://www.linkedin.com/posts/abc", attempt: { status: "succeeded", errorMessage: null }, platform: "linkedin", confirmedByUser: true });
    expect(s).toEqual({ state: "live", label: "Live, confirmed by you", detail: "Your post is live on LinkedIn. This is confirmed by you: Spectravo could not check it with LinkedIn.", link: "https://www.linkedin.com/posts/abc", inFlight: false });
  });
  it("a normal success is exactly as before (Bluesky and LinkedIn)", () => {
    expect(describeVariant({ status: "published", externalUrl: "https://bsky.app/x", attempt: null })).toEqual({ state: "live", label: "Live", detail: "Your post is live on Bluesky.", link: "https://bsky.app/x", inFlight: false });
    expect(describeVariant({ status: "published", externalUrl: null, attempt: null, platform: "linkedin", confirmedByUser: false }).label).toBe("Live");
  });
  it("only a LinkedIn-style stuck 'unknown' asks for a check; Bluesky's unknown does not", () => {
    expect(describeVariant({ status: "publishing", externalUrl: null, attempt: { status: "unknown", errorMessage: "x" }, platform: "linkedin" }).humanCheck).toBe(true);
    expect(describeVariant({ status: "publishing", externalUrl: null, attempt: { status: "unknown", errorMessage: "x" }, platform: "bluesky" }).humanCheck).toBeUndefined();
    expect(describeVariant({ status: "publishing", externalUrl: null, attempt: { status: "started", errorMessage: null }, platform: "linkedin" }).humanCheck).toBeUndefined();
  });
});

describe("/week", () => {
  it("a stuck row asks to be checked and points to the post; a Bluesky unknown row and a plain row do not", () => {
    const r = toWeekRow(row({}), OPTS);
    expect(r).toMatchObject({ needsCheck: true, state: "unknown", openHref: "/posts/p" });
    expect(r.detail).toMatch(/Open the post and tell Spectravo what you found\.$/);
    expect(toWeekRow(row({ platform: "bluesky" }), OPTS).needsCheck).toBe(false);
    expect(toWeekRow(row({ status: "scheduled", attemptStatus: null }), OPTS).needsCheck).toBe(false);
  });
  it("the page and /week use the SAME sentence for the state (the post page shows shown.detail, /week adds one line)", () => {
    const shown = describeVariant({ status: "publishing", externalUrl: null, attempt: { status: "unknown", errorMessage: "LinkedIn did not confirm this post. It may or may not be live." }, platform: "linkedin" });
    expect(toWeekRow(row({}), OPTS).detail).toBe(`${shown.detail} Open the post and tell Spectravo what you found.`);
    expect(toWeekRow(row({}), OPTS).label).toBe(shown.label);
  });
  it("a post marked live by the person reads 'Live, confirmed by you' on /week too", () => {
    const r = toWeekRow(row({ status: "published", attemptStatus: "succeeded", externalUrl: "https://www.linkedin.com/posts/abc", confirmedByYou: true }), OPTS);
    expect(r).toMatchObject({ state: "live", label: "Live, confirmed by you", platformLink: { href: "https://www.linkedin.com/posts/abc", text: "See it on LinkedIn" } });
  });
  it("the top line for unconfirmed posts does not claim that nothing was posted", () => {
    expect(unsureLine(0)).toBeNull();
    expect(unsureLine(1)).toBe("1 post was not confirmed by its platform. It may or may not be live. Open it and tell Spectravo what you found.");
    expect(unsureLine(3)).toContain("3 posts were not confirmed by their platform");
    expect(`${unsureLine(1)} ${unsureLine(2)}`).not.toMatch(/Nothing was posted/);
  });
});

describe("the ?m= banner", () => {
  it("every check-by-hand code has words, names the platform it is about, and says 'the platform' when none is known", () => {
    for (const code of Object.keys(CHECK_MESSAGES)) {
      expect(messageFor(SCHEDULE_MESSAGES, code, "linkedin"), code).not.toContain("{platform}");
      expect(messageFor(SCHEDULE_MESSAGES, code), code).not.toContain("{platform}");
    }
    expect(messageFor(SCHEDULE_MESSAGES, "check_reconnect", "linkedin")).toBe("Reconnect LinkedIn first. Nothing was sent.");
    expect(messageFor(SCHEDULE_MESSAGES, "check_reconnect")).toBe("Reconnect the platform first. Nothing was sent.");
    expect(SCHEDULE_OK_CODES.has("checked_live")).toBe(true);
    expect(SCHEDULE_OK_CODES.has("check_too_early")).toBe(false);
    // the codes that existed before are unchanged
    expect(messageFor(SCHEDULE_MESSAGES, "already_scheduled")).toBe("Already scheduled. Nothing was changed.");
  });
  it("bannerTabOf: with no platform in the link it is the old reading; with one it names that tab", () => {
    const tabs = [
      { status: "publishing", platform: "bluesky", connected: true, attemptStatus: "started" },
      { status: "publishing", platform: "linkedin", connected: true, attemptStatus: "unknown" },
    ];
    expect(bannerTabOf(tabs)).toEqual({ platform: "bluesky", stuckUnknown: false });
    expect(bannerTabOf(tabs, "linkedin")).toEqual({ platform: "linkedin", stuckUnknown: true });
    expect(bannerTabOf(tabs, "bluesky")).toEqual({ platform: "bluesky", stuckUnknown: false });
    expect(bannerTabOf(tabs, "threads")).toEqual({ platform: "bluesky", stuckUnknown: false }); // a platform with no such tab changes nothing
    expect(bannerTabOf([tabs[1]], "linkedin")).toEqual({ platform: "linkedin", stuckUnknown: true });
  });
});

describe("small rules", () => {
  it("the composer word: only a publishing tab that is unsure changes", () => {
    expect(statusWord({ status: "publishing", unsure: true })).toBe("Not sure yet");
    expect(statusWord({ status: "publishing" })).toBe("Sending now");
    expect(statusWord({ status: "scheduled", unsure: true })).toBe("Already scheduled");
  });
  it("the waiting time is the provider's (LinkedIn 5 min); Bluesky keeps its hour; a provider that says nothing gets the hour", () => {
    expect(LINKEDIN_HUMAN_CHECK_AFTER_MS).toBe(300_000);
    expect(humanCheckAfterMsOf("linkedin")).toBe(300_000);
    expect(humanCheckAfterMsOf("bluesky")).toBe(3_600_000);
    expect(humanCheckAfterMsOf("nobody-built-this")).toBe(3_600_000);
  });
  it("frozenSqlExcept is the freeze rule of FROZEN_SQL with one attempt left out (same statuses, same codes)", () => {
    const strip = (s: string) => s.replace(/\s+/g, " ");
    const base = strip(FROZEN_SQL).replace("publish_attempts a", "publish_attempts fx").replaceAll("a.", "fx.");
    const except = strip(frozenSqlExcept("$3::uuid")).replace(" and fx.id <> $3::uuid", "");
    expect(except).toBe(base);
    expect(frozenSqlExcept("cur.id")).toContain("fx.id <> cur.id");
  });
});

// S-174 F1: a Failed tab that a PERSON settled with "It is not there" is not proof that nothing was posted. No screen may say so.
describe("F1: 'It is not there' is what the person saw, not proof (status.ts, week-view.ts)", () => {
  const OLD_STORED = "You looked on LinkedIn and the post was not there. Nothing was posted.";
  const TRUE = "You looked on LinkedIn and did not see this post. It can still show up later, and Spectravo cannot check LinkedIn for you.";
  const looked = (over: Partial<WeekRowInput> = {}) => row({ variantId: "v-looked", postId: "p-looked", status: "failed", attemptStatus: "failed", attemptCode: "confirmed_absent_by_user", attemptError: TRUE, ...over });
  const plain = (over: Partial<WeekRowInput> = {}) => row({ variantId: "v-plain", postId: "p-plain", status: "failed", attemptStatus: "failed", attemptCode: "rate_limited", attemptError: "LinkedIn is busy. Nothing was posted.", ...over });

  it("the post page's sentence comes from the attempt's CODE, so even a row stored with the old words says the true thing", () => {
    for (const stored of [TRUE, OLD_STORED, null]) {
      const s = describeVariant({ status: "failed", externalUrl: null, attempt: { status: "failed", errorMessage: stored, errorCode: "confirmed_absent_by_user" }, platform: "linkedin" });
      expect(s).toMatchObject({ state: "failed", label: "Failed", detail: TRUE, lookedNotSeen: true });
    }
    // after more tries the count is still added, the truth stays
    expect(describeVariant({ status: "failed", externalUrl: null, attempt: { status: "failed", errorMessage: null, errorCode: "confirmed_absent_by_user" }, attemptCount: 2, platform: "linkedin" }).detail).toBe(`${TRUE} Spectravo tried 2 times.`);
  });
  it("any other failure is exactly as before: its own sentence, and no flag", () => {
    const s = describeVariant({ status: "failed", externalUrl: null, attempt: { status: "failed", errorMessage: "LinkedIn is busy. Nothing was posted.", errorCode: "rate_limited" }, platform: "linkedin" });
    expect(s.detail).toBe("LinkedIn is busy. Nothing was posted.");
    expect(s.lookedNotSeen).toBeUndefined();
    expect(describeVariant({ status: "failed", externalUrl: null, attempt: { status: "failed", errorMessage: "Bluesky refused this post. Nothing was posted." }, platform: "bluesky" })).toEqual({
      state: "failed", label: "Failed", detail: "Bluesky refused this post. Nothing was posted.", link: null, inFlight: false,
    });
  });
  it("the /week row says the same words and is marked notSeen; its section line and the top lines never claim 'Nothing was posted' for it", () => {
    const r = toWeekRow(looked({ attemptError: OLD_STORED }), OPTS);
    expect(r).toMatchObject({ state: "failed", notSeen: true, detail: TRUE });
    expect(r.detail).not.toMatch(/Nothing was posted/);
    expect(toWeekRow(plain(), OPTS).notSeen).toBe(false);
    expect(sectionWords("failed", "current", 15).what).toContain("Nothing was posted"); // a section of proven failures keeps its words
    const w = sectionWords("failed", "current", 15, { notSeen: true });
    expect(w.what).not.toMatch(/Nothing was posted/);
    expect(w.what).toContain("can still show up later");
  });
  it("the top lines: a looked-for post is its own line and is NOT counted by 'N posts failed. Nothing was posted for them'", () => {
    const sections = (rows: WeekRowInput[]) => buildWeek(rows, OPTS);
    const only = weekTopLines(sections([looked()]));
    expect(only.needs).toBeNull();
    expect(only.looked).toBe("1 post: you looked and did not see it. It can still show up later, and Spectravo cannot check for you. Wait 10 minutes and look again before you send it again.");
    const mixed = weekTopLines(sections([looked(), looked({ variantId: "v2", postId: "p2" }), plain()]));
    expect(mixed.needs).toBe("1 post failed. Nothing was posted for it.");
    expect(mixed.looked).toContain("2 posts: you looked and did not see them. They can still show up later");
    for (const text of [only.looked, mixed.looked]) expect(text).not.toMatch(/Nothing was posted/);
    expect(weekTopLines(sections([plain()])).looked).toBeNull();
    expect(lookedLine(0)).toBeNull();
  });
});
