import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { classifyAttempt, ATTEMPT_KINDS } from "./kinds.mjs";
import { classifyVariant } from "./classify.mjs";
import { validateLink, LINK_RULES } from "./links.mjs";
import { POST_LINK_RULES } from "@/lib/external-url";
import { attempt, variant, BSKY_LINK } from "./fixtures";

const NOW = "2026-12-24T10:00:00.000Z";
const NOW_MS = Date.parse(NOW);
const cls = (opts: Parameters<typeof variant>[0]) => classifyVariant(variant(opts), NOW)!;

describe("attempt kinds (scope 4.3)", () => {
  const kind = (status: string, code: string | null = null, startedAt = "2026-12-10T09:00:00.000Z") => classifyAttempt({ number: 1, status, errorCode: code, startedAt }, NOW_MS);
  it.each([
    ["succeeded", null, "ok"],
    ["unknown", "timeout", "unsure"],
    ["unknown", null, "unsure"],
    ["failed", "rate_limited", "refused"],
    ["failed", "bluesky_InvalidRequest", "refused"],
    ["failed", "http_400", "refused"],
    ["failed", "refresh_unavailable_after_401", "refused"],
    ["failed", "auth_refreshed_resent", "refused"],
    ["failed", "too_long", "refused"],
    ["failed", "not_found_after_unknown", "absent_by_lookup"],
    ["failed", "x_not_seen", "absent_by_lookup"],
    ["failed", "confirmed_absent_by_user", "looked_not_seen"],
    ["failed", "unprocessable", "maybe_live"],
    ["failed", "duplicate_of_earlier", "maybe_live"],
    ["failed", "connection_expired", "not_a_try"],
    ["failed", "login_replaced", "not_a_try"],
    ["failed", "login_ended_missed", "evidence_missed"],
    ["failed", "missed_by_sweeper", "evidence_missed"],
  ])("%s + %s is %s", (status, code, want) => expect(kind(status, code)).toBe(want));

  it("an unknown code is `review`, never silently classed (R13)", () => {
    expect(kind("failed", "some_new_code")).toBe("review");
    expect(kind("failed", null)).toBe("review");
    expect(kind("failed", "bluesky_")).toBe("review");
    expect(kind("failed", "http_4000")).toBe("review");
    expect(kind("exploded", null)).toBe("review");
  });
  it("a started attempt is unsure only after the resolver's own limit (an in-flight send must not set a sticky flag)", () => {
    expect(kind("started", null, "2026-12-24T09:59:00.000Z")).toBe("in_flight");
    expect(kind("started", null, "2026-12-24T09:57:00.000Z")).toBe("unsure");
    expect(kind("started", null, "not a date")).toBe("review");
  });
  it("every kind it can return is in the closed list", () => {
    for (const [s, c] of [["succeeded", null], ["failed", "x"], ["started", null], ["unknown", null]] as const) expect(ATTEMPT_KINDS).toContain(kind(s, c));
  });
});

describe("one platform post -> its ledger facts (scope probes P0..P13)", () => {
  it("P0: a plain send is sent on try 1, no flag, no second line", () => {
    const c = cls({});
    expect(c).toMatchObject({ platform: "bluesky", day: "2026-12-10", outcome: "sent", tries: 1, path: ["ok"], unsureEnding: null, resentBy: null, doubleCandidate: null });
    expect(Object.values(c.flags).some(Boolean)).toBe(false);
  });
  it("P1: unsure then found, TODAY (the app erases the evidence) is the same as P0 - the record cannot see it (G1)", () => {
    expect(cls({ attempts: [attempt(1, "succeeded", null)] }).flags.everUnsure).toBe(false);
  });
  it("P1 after the marker change: found_after_unknown makes it unsure-at-some-point, ended found live", () => {
    const c = cls({ attempts: [attempt(1, "succeeded", "found_after_unknown")] });
    expect(c.flags.everUnsure).toBe(true);
    expect(c.unsureEnding).toBe("found_live");
  });
  it("P3: refused 400, then re-sent by me: sent on try 2, everFailed, resentBy me", () => {
    const c = cls({ attempts: [attempt(1, "failed", "bluesky_InvalidRequest"), attempt(2, "succeeded")] });
    expect(c).toMatchObject({ outcome: "sent", tries: 2, path: ["refused", "ok"], resentBy: "me", doubleCandidate: null });
    expect(c.flags.everFailed).toBe(true);
  });
  it("P4: 429 then automatic retry has the same shape as P3 but cannot be told from a person's re-send", () => {
    expect(cls({ attempts: [attempt(1, "failed", "rate_limited"), attempt(2, "succeeded")] })).toMatchObject({ tries: 2, resentBy: "auto_or_me" });
  });
  it("P7: Missed and still missed at export: everMissed, outcome missed, no tries", () => {
    const c = cls({ status: "missed", attempts: [], publishedAt: null, platformPostId: null });
    expect(c).toMatchObject({ outcome: "missed", tries: 0 });
    expect(c.flags.everMissed).toBe(true);
  });
  it("P8: unsure, proven absent, automatic retry, sent: everUnsure TRUE (revision 1's rule said false), proven_absent, a double was possible", () => {
    const c = cls({ attempts: [attempt(1, "failed", "not_found_after_unknown"), attempt(2, "succeeded")] });
    expect(c).toMatchObject({ outcome: "sent", unsureEnding: "proven_absent", doubleCandidate: "lookup_absent_then_retry", resentBy: "auto_or_me" });
    expect(c.flags).toMatchObject({ everUnsure: true, everFailed: true, maybeLive: true, lookedNotSeen: false });
  });
  it("P8d: 'It is not there' (confirmed_absent_by_user) is a look: not seen, may be live, settled by me, and a re-send is a double candidate", () => {
    const failed = cls({ status: "failed", publishedAt: null, platformPostId: null, attempts: [attempt(1, "failed", "confirmed_absent_by_user")] });
    expect(failed).toMatchObject({ outcome: "not_seen_may_be_live", unsureEnding: "settled_by_me", doubleCandidate: null });
    expect(failed.flags).toMatchObject({ lookedNotSeen: true, everUnsure: true });
    const resent = cls({ attempts: [attempt(1, "failed", "confirmed_absent_by_user"), attempt(2, "succeeded")] });
    expect(resent).toMatchObject({ doubleCandidate: "my_look_then_resend", resentBy: "me_after_look" });
  });
  it("P9: cancelled and waiting states", () => {
    expect(cls({ status: "cancelled", publishedAt: null, platformPostId: null, attempts: [] }).outcome).toBe("cancelled");
    for (const status of ["scheduled", "paused"]) expect(cls({ status, publishedAt: null, platformPostId: null, attempts: [] }).outcome).toBe("waiting");
  });
  it("publishing + newest attempt unknown is `unsure_now`; publishing with a fresh started attempt is only waiting; a stale started one is unsure", () => {
    const pub = { status: "publishing", publishedAt: null, platformPostId: null };
    expect(cls({ ...pub, attempts: [attempt(1, "unknown", "timeout")] })).toMatchObject({ outcome: "unsure_now", unsureEnding: "still_unsure" });
    const fresh = cls({ ...pub, attempts: [attempt(1, "started", null, { startedAt: "2026-12-24T09:59:30.000Z", finishedAt: null })] });
    expect(fresh.outcome).toBe("waiting");
    expect(fresh.flags.everUnsure).toBe(false);
    const stale = cls({ ...pub, attempts: [attempt(1, "started", null, { startedAt: "2026-12-24T09:50:00.000Z", finishedAt: null })] });
    expect(stale).toMatchObject({ outcome: "unsure_now" });
    expect(stale.flags.everUnsure).toBe(true);
  });
  it("P10/P11/P12: a Missed evidence row is not a try, and a re-send right after it is 'sent by me after a Missed' (rule 0), whatever the try number", () => {
    expect(cls({ attempts: [attempt(1, "failed", "missed_by_sweeper"), attempt(2, "succeeded")] })).toMatchObject({ tries: 1, resentBy: "me_after_missed" });
    const two = cls({ attempts: [attempt(1, "failed", "bluesky_InvalidRequest"), attempt(2, "failed", "missed_by_sweeper"), attempt(3, "succeeded")] });
    expect(two).toMatchObject({ tries: 2, resentBy: "me_after_missed" });
    expect(two.flags.everMissed).toBe(true);
  });
  it("P13: unsure, proven absent, then Missed: missed, with the look flag (it may be live)", () => {
    const c = cls({ status: "missed", publishedAt: null, platformPostId: null, attempts: [attempt(1, "failed", "not_found_after_unknown")] });
    expect(c.outcome).toBe("missed");
    expect(c.flags).toMatchObject({ everMissed: true, maybeLive: true });
  });
  it("a hold (connection_expired) is never a try and never 'the attempt before' (N10, N5)", () => {
    const c = cls({ attempts: [attempt(1, "failed", "rate_limited"), attempt(2, "failed", "connection_expired"), attempt(3, "succeeded")] });
    expect(c).toMatchObject({ tries: 2, path: ["refused", "not_a_try", "ok"], resentBy: "auto_or_me" });
    expect(c.flags.everHeld).toBe(true);
    // a hold and a first-try send: no second line at all
    expect(cls({ attempts: [attempt(1, "failed", "connection_expired"), attempt(2, "succeeded")] })).toMatchObject({ tries: 1, resentBy: null });
  });
  it("a failed post whose only look is a lookup that found nothing, or a LinkedIn 422, is 'not seen, may be live', never 'did not go out' (N3)", () => {
    const failed = { status: "failed", publishedAt: null, platformPostId: null };
    expect(cls({ ...failed, attempts: [attempt(1, "failed", "not_found_after_unknown")] }).outcome).toBe("not_seen_may_be_live");
    expect(cls({ ...failed, platform: "linkedin", attempts: [attempt(1, "failed", "unprocessable")] }).outcome).toBe("not_seen_may_be_live");
    expect(cls({ ...failed, attempts: [attempt(1, "failed", "rate_limited")] }).outcome).toBe("not_posted_platform_said_so");
  });
  it("a look followed only by a hold or a Missed row is not a double candidate: a double needs a later TRY", () => {
    expect(cls({ status: "paused", publishedAt: null, platformPostId: null, attempts: [attempt(1, "failed", "confirmed_absent_by_user"), attempt(2, "failed", "connection_expired")] }).doubleCandidate).toBeNull();
    expect(cls({ status: "missed", publishedAt: null, platformPostId: null, attempts: [attempt(1, "failed", "not_found_after_unknown"), attempt(2, "failed", "login_ended_missed")] }).doubleCandidate).toBeNull();
    expect(cls({ attempts: [attempt(1, "failed", "not_found_after_unknown"), attempt(2, "failed", "connection_expired"), attempt(3, "succeeded")] }).doubleCandidate).toBe("lookup_absent_then_retry");
  });
  it("a hold between a refusal Spectravo never retries and the send is not 'the attempt before': it is still 're-sent by me'", () => {
    expect(cls({ attempts: [attempt(1, "failed", "bluesky_InvalidRequest"), attempt(2, "failed", "connection_expired"), attempt(3, "succeeded")] }).resentBy).toBe("me");
    expect(cls({ attempts: [attempt(1, "failed", "bluesky_InvalidRequest"), attempt(2, "failed", "missed_by_sweeper"), attempt(3, "failed", "connection_expired"), attempt(4, "succeeded")] }).resentBy).toBe("me"); // rule 0 needs the Missed row DIRECTLY before the send (scope 4.3)
  });
  it("a LinkedIn 422 then a re-send is a double candidate and 'me'", () => {
    expect(cls({ platform: "linkedin", attempts: [attempt(1, "failed", "unprocessable"), attempt(2, "succeeded")] })).toMatchObject({ doubleCandidate: "linkedin_422_then_resend", resentBy: "me" });
    expect(cls({ platform: "x", attempts: [attempt(1, "failed", "duplicate_of_earlier"), attempt(2, "succeeded")] }).doubleCandidate).toBe("x_duplicate_then_resend");
  });
  it("'It is live' pressed by a person: sent_confirmed_by_me, counted unsure at some point, settled by me", () => {
    const c = cls({ platformPostId: "manual:abc", attempts: [attempt(1, "succeeded", null)] });
    expect(c).toMatchObject({ outcome: "sent_confirmed_by_me", unsureEnding: "settled_by_me", resentBy: null });
    expect(c.flags.everUnsure).toBe(true);
  });
  it("an unknown error code makes the path carry `review` (R13)", () => {
    expect(cls({ attempts: [attempt(1, "failed", "brand_new_code"), attempt(2, "succeeded")] }).path).toEqual(["review", "ok"]);
  });
  it("a draft is not a platform post; a platform outside v1 is refused loudly; an unknown status is refused loudly", () => {
    expect(classifyVariant(variant({ status: "draft", attempts: [] }), NOW)).toBeNull();
    expect(() => classifyVariant(variant({ platform: "threads" }), NOW)).toThrow(/not one of/);
    expect(() => classifyVariant(variant({ status: "teleported" }), NOW)).toThrow(/does not know/);
  });
  it("the day is the published day for a sent post, the due day for the rest", () => {
    expect(cls({ publishedAt: "2026-12-03T23:59:59.000Z", scheduledAt: "2026-12-04T00:00:00.000Z" }).day).toBe("2026-12-03");
    expect(cls({ status: "missed", publishedAt: null, platformPostId: null, attempts: [], scheduledAt: "2026-12-05T08:00:00.000Z" }).day).toBe("2026-12-05");
  });
  it("it never carries a text, an account name or an error sentence (the whole result has none of the planted words)", () => {
    const c = cls({ attempts: [attempt(1, "failed", "bluesky_InvalidRequest"), attempt(2, "succeeded")] });
    expect(JSON.stringify(c)).not.toContain("PLANTED");
  });
});

describe("links (R15)", () => {
  it("keeps only a sent post's link, in the shape of a post address", () => {
    expect(cls({ link: BSKY_LINK }).link).toBe(BSKY_LINK);
    expect(cls({ link: "https://evil.example/profile/x/post/y" }).link).toBeNull();
    expect(cls({ link: `${BSKY_LINK}?utm=1` }).link).toBeNull();
    expect(cls({ status: "failed", publishedAt: null, platformPostId: null, attempts: [attempt(1, "failed", "rate_limited")], link: BSKY_LINK }).link).toBeNull();
  });
  it.each([
    ["bluesky", "https://bsky.app/profile/did:plc:abc123/post/3kxyz", true],
    ["bluesky", "https://bsky.app.evil.example/profile/a/post/b", false],
    ["bluesky", "https://user:pw@bsky.app/profile/a/post/b", false],
    ["bluesky", "https://bsky.app:8443/profile/a/post/b", false],
    ["bluesky", "http://bsky.app/profile/a/post/b", false],
    ["bluesky", "https://bsky.app/profile/a", false],
    ["bluesky", "javascript:alert(1)", false],
    ["linkedin", "https://www.linkedin.com/feed/update/urn:li:share:123/", true],
    ["linkedin", "https://www.linkedin.com/in/someone", false],
    ["x", "https://x.com/someone/status/1234567890", true],
    ["x", "https://x.com/someone", false],
    ["threads", "https://www.threads.net/@a/post/b", false],
  ])("%s %s -> %s", (p, url, ok) => expect(validateLink(p, url).ok).toBe(ok));
  it("the LinkedIn and X rows are the app's own (src/lib/external-url.ts), so they cannot drift", () => {
    for (const p of ["linkedin", "x"] as const) {
      expect(LINK_RULES[p].hosts).toEqual([...POST_LINK_RULES[p].hosts]);
      expect(LINK_RULES[p].paths.map(String)).toEqual(POST_LINK_RULES[p].paths.map(String));
    }
  });
});

describe("the closed list covers every code the app can write on an attempt (R13)", () => {
  // The files that write `publish_attempts.error_code`. A code literal here that the record does not know would become `review` and fail the build,
  // so this test finds it first. (check-by-hand.ts is not scanned: its `code:` words are the answer codes of a click, not attempt codes; the attempt code it writes is ABSENT_BY_USER_CODE in absent-by-user.ts.) Codes that are only ever written with status `unknown` (any code is unsure then) are listed with the reason.
  const UNKNOWN_STATUS_ONLY = new Set(["timeout", "network_error", "unreadable_success", "record_exists", "interrupted", "internal_error"]);
  // Answers of the connect form (validate()), never written on an attempt: src/providers/linkedin.ts validate() returns it, publish_attempts never gets it.
  const CONNECT_FORM_ONLY = new Set(["needs_login"]);
  const files = ["src/worker/jobs/publish.ts", "src/worker/jobs/resolve-unknown.ts", "src/lib/absent-by-user.ts", "src/lib/connection-resume.ts", "src/lib/missed-cause.ts", "src/lib/retry-policy.ts", "src/providers/bluesky.ts", "src/providers/linkedin.ts"];
  const root = path.resolve(import.meta.dirname, "../../../..");
  const found = new Map<string, string>();
  for (const f of files) {
    const text = fs.readFileSync(path.join(root, f), "utf8");
    for (const m of text.matchAll(/\bcode:\s*"([a-z][a-z_0-9]*)"/g)) found.set(m[1], f);
    for (const m of text.matchAll(/error_code\s*=\s*'([a-z][a-z_0-9]*)'/g)) found.set(m[1], f);
    for (const m of text.matchAll(/_CODE\s*=\s*"([a-z][a-z_0-9]*)"/g)) found.set(m[1], f);
  }
  it("finds the codes it should (a scan that finds nothing proves nothing)", () => {
    for (const must of ["rate_limited", "connection_expired", "not_found_after_unknown", "confirmed_absent_by_user", "unprocessable", "login_ended_missed"]) expect([...found.keys()]).toContain(must);
  });
  it("every code is classed, or is only ever written on an unknown attempt", () => {
    const review = [...found.keys()].filter((c) => !UNKNOWN_STATUS_ONLY.has(c) && !CONNECT_FORM_ONLY.has(c) && classifyAttempt({ number: 1, status: "failed", errorCode: c }, NOW_MS) === "review");
    expect(review).toEqual([]);
  });
});

describe("S-307: the unsure ending is decided by the NEWEST row that carries unsure evidence (S-302 F7), and a retry code the app writes itself is automatic (Z7)", () => {
  it("lookup absent, then the re-send collides and the resolver finds it: the newest evidence is 'found live', not the older 'proven absent' (S-252 K2 chain)", () => {
    const c = cls({ attempts: [attempt(1, "failed", "not_found_after_unknown"), attempt(2, "succeeded", "found_after_unknown")] });
    expect(c).toMatchObject({ outcome: "sent", unsureEnding: "found_live", doubleCandidate: "lookup_absent_then_retry" });
  });
  it("found live first, then a later lookup that found nothing: the newest is 'proven absent'", () => {
    expect(cls({ attempts: [attempt(1, "succeeded", "found_after_unknown"), attempt(2, "failed", "not_found_after_unknown")], status: "failed", publishedAt: null, platformPostId: null }).unsureEnding).toBe("proven_absent");
  });
  it("my look and then a lookup that found nothing: the newest is the lookup", () => {
    expect(cls({ attempts: [attempt(1, "failed", "confirmed_absent_by_user"), attempt(2, "failed", "not_found_after_unknown")], status: "failed", publishedAt: null, platformPostId: null }).unsureEnding).toBe("proven_absent");
  });
  it("the older rule still holds when there is one piece of evidence", () => {
    expect(cls({ attempts: [attempt(1, "failed", "confirmed_absent_by_user")], status: "failed", publishedAt: null, platformPostId: null }).unsureEnding).toBe("settled_by_me");
    expect(cls({ attempts: [attempt(1, "failed", "not_found_after_unknown"), attempt(2, "succeeded")] }).unsureEnding).toBe("proven_absent");
  });
  it("Z7: auth_refreshed_resent is a retry the app makes by itself: a send after it is 'automatic retry, or re-sent by me', never plain 're-sent by me'", () => {
    expect(cls({ attempts: [attempt(1, "failed", "auth_refreshed_resent"), attempt(2, "succeeded")] })).toMatchObject({ outcome: "sent", resentBy: "auto_or_me" });
    expect(cls({ attempts: [attempt(1, "failed", "bluesky_InvalidRequest"), attempt(2, "succeeded")] })).toMatchObject({ resentBy: "me" });
  });
});
