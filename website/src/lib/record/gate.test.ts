import { describe, expect, it } from "vitest";
import { checkRecord, comparableProblems, floorStatus, growProblems, outcomeWalkProblems, RECORD_FLOOR } from "./gate.mjs";
import { latestChecks, needsWriteUp, severityFloor, validateChecks, validateIncidents, validateTags } from "./incidents.mjs";
import { compileBanned, findBanned, stringsIn } from "./banned.mjs";
import bannedFile from "./banned.json";
import { ledgerLine as L, ledgerOf } from "./fixtures";

const banned = compileBanned(bannedFile);
const EV = [{ label: "the fix", href: "https://github.com/dakshsawhneyy/spectravo/commit/abcdef1" }];
const entry = (over: Record<string, unknown> = {}) => ({
  id: "bluesky-rate-limit",
  date: "2026-12-10",
  severity: "Medium",
  class: "I3",
  cause: "platform",
  title: "A post was refused once and sent on the second try",
  whatHappened: "Bluesky refused the first try. The post went out on the second.",
  whatYouWouldHaveSeen: "A short delay and one failed try on the post page.",
  whatChanged: "Nothing: this is how the retry is meant to work.",
  status: "accepted",
  evidence: EV,
  refs: [] as string[],
  ...over,
});
const flagged = () => L({ tries: 2, path: ["refused", "ok"], everFailed: true, resentBy: "me", outcome: "sent" });
const data = (lines: any[], entries: any[] = [], extra: Record<string, unknown> = {}) => ({
  ledger: ledgerOf(lines, extra),
  incidents: { entries },
  tags: { madeWhileTesting: [], removedByMe: [] },
  checks: { checks: [] },
  banned,
});
const run = (d: any, more: any = {}) => checkRecord({ ...d, now: new Date("2026-12-24T12:00:00Z"), ...more });

describe("the empty record (the state of the repository today)", () => {
  it("passes every rule with no lines, no incidents and no looks", () => {
    expect(run(data([]))).toEqual({ errors: [], warnings: [] });
  });
});

describe("R7: every flagged post is written up, no way out (scope 6.3, checklist 19)", () => {
  it("a post with a failed try and no entry fails the build, naming the post and no more", () => {
    const l = flagged();
    const r = run(data([l]));
    expect(r.errors.join("\n")).toContain(`R7: post ${l.ref}`);
  });
  it("naming the post in an entry fixes it; removing the entry brings the error back", () => {
    const l = flagged();
    expect(run(data([l], [entry({ refs: [l.ref] })])).errors).toEqual([]);
    expect(run(data([l], [])).errors.length).toBe(1);
  });
  it("one entry may cover many posts", () => {
    const a = flagged();
    const b = flagged();
    expect(run(data([a, b], [entry({ refs: [a.ref, b.ref] })])).errors).toEqual([]);
  });
  it.each([
    ["everFailed", { everFailed: true }],
    ["everMissed", { everMissed: true }],
    ["everUnsure", { everUnsure: true, unsureEnding: "found_live" }],
    ["everHeld", { everHeld: true }],
    ["lookedNotSeen", { lookedNotSeen: true }],
    ["maybeLive", { maybeLive: true }],
    ["doubleCandidate", { doubleCandidate: "my_look_then_resend" }],
    ["an outcome of not posted", { outcome: "not_posted_platform_said_so" }],
    ["removed by me", { outcome: "removed_by_me" }],
    ["an unknown code on the path", { path: ["review"], tries: 1 }],
  ])("%s makes a post a candidate", (_n, over) => expect(needsWriteUp(L(over as any))).toBe(true));
  it("a plain sent, waiting or cancelled post is not", () => {
    for (const o of ["sent", "sent_confirmed_by_me", "waiting", "cancelled"]) expect(needsWriteUp(L({ outcome: o }))).toBe(o === "sent_confirmed_by_me" ? false : false);
  });
});

describe("incident entries (scope 6.2): shape, privacy, severity", () => {
  const ledger = ledgerOf([flagged()]);
  const ref = ledger.lines[0].ref;
  const check = (over: Record<string, unknown>) => validateIncidents({ entries: [entry({ refs: [ref], ...over })] }, ledger as any);
  it("a good entry passes", () => expect(check({})).toEqual([]));
  it.each([
    ["an unknown ref", { refs: ["ffffffffffff"] }],
    ["no refs", { refs: [] }],
    ["an unknown field", { note: "x" }],
    ["a cause outside the list", { cause: "bad luck" }],
    ["a class outside the list", { class: "I9" }],
    ["a status outside the list", { status: "ignored" }],
    ["evidence outside the repository", { evidence: [{ label: "x", href: "https://example.com/a" }] }],
    ["no evidence", { evidence: [] }],
    ["an email in the words", { whatHappened: "Mail from someone@example.com arrived." }],
    ["a uuid in the words", { whatHappened: "Post 123e4567-e89b-42d3-a456-426614174000 failed." }],
    ["a web address in the words", { whatHappened: "See https://example.com/x for details." }],
    ["a manual id", { whatHappened: "It had manual:abc as id." }],
    ["a bearer token", { whatHappened: "The header was Bearer abcdefgh12345678." }],
    ["an empty title", { title: "" }],
    ["a day that is not a day", { date: "2026-13-40" }],
  ])("refuses %s", (_n, over) => expect(check(over).length).toBeGreaterThan(0));
  it("does not echo the offending words back", () => expect(check({ whatHappened: "Mail from someone@example.com arrived." }).join()).not.toContain("someone@"));
  it("two entries may not share an id", () => {
    expect(validateIncidents({ entries: [entry({ refs: [ref] }), entry({ refs: [ref] })] }, ledger as any).join()).toMatch(/twice/);
  });
  it("severity is never lower than the facts: a Missed post that may be live is High (box 'Not seen, may be live')", () => {
    const l = L({ outcome: "missed", everMissed: true, maybeLive: true });
    expect(severityFloor(l, {})).toBe("High");
    const led = ledgerOf([l]);
    expect(validateIncidents({ entries: [entry({ refs: [l.ref], severity: "Low" })] }, led as any).join()).toMatch(/lower than the facts/);
    expect(validateIncidents({ entries: [entry({ refs: [l.ref], severity: "High" })] }, led as any)).toEqual([]);
  });
  it("a refused post is at least Medium; a clean recovery may be Low", () => {
    expect(severityFloor(L({ outcome: "not_posted_platform_said_so", everFailed: true }), {})).toBe("Medium");
    expect(severityFloor(L({ outcome: "unsure_now", everUnsure: true, unsureEnding: "still_unsure" }), {})).toBe("High");
    expect(severityFloor(L({ everUnsure: true, unsureEnding: "found_live" }), {})).toBe("Low");
  });
  it("the 'cannot tell' case is Medium unless the entry records it as automatic (N9); the page never lowers it", () => {
    const l = L({ tries: 2, path: ["refused", "ok"], everFailed: true, resentBy: "auto_or_me" });
    expect(severityFloor(l, {})).toBe("Medium");
    expect(severityFloor(l, { recordedAsAutomatic: "the worker log shows the retry at 09:02" })).toBe("Low");
    expect(severityFloor(l, { recordedAsAutomatic: "yes" })).toBe("Medium");
  });
  it("a double post, a false status or a wrong post is High whatever the posts say", () => {
    for (const c of ["I1", "I2", "I5"]) expect(check({ class: c, severity: "Medium" }).join()).toMatch(/lower than the facts/);
  });
  it("outcomeChanges rows must belong to the entry and carry a typed reason", () => {
    expect(check({ outcomeChanges: [{ ref, from: "missed", to: "sent", reason: "Post it now after the miss" }] })).toEqual([]);
    expect(check({ outcomeChanges: [{ ref: "ffffffffffff", from: "missed", to: "sent", reason: "Post it now after the miss" }] }).length).toBeGreaterThan(0);
    expect(check({ outcomeChanges: [{ ref, from: "missed", to: "sent", reason: "ok" }] }).length).toBeGreaterThan(0);
  });
});

describe("banned claims (R8, scope 8)", () => {
  it.each([
    "Spectravo never fails.",
    "Zero downtime so far.",
    "100% of posts were sent",
    "99.5 percent reliable",
    "A rate of 3%",
    "Our uptime is good",
    "Success rate is high",
    "It never double posts.",
    "It never duplicates a post",
    "Verified live on LinkedIn",
    "See the live record",
    "Real-time numbers",
    "Updated automatically",
    "We list every incident.",
    "All incidents are listed here",
    "Every post is reviewed before release",
    "Spectravo looks, and tells you.",
    "Since launch we have sent 40 posts",
    "Rock solid",
    "Trusted by many",
    "Unlike other tools, ours is honest",
    "Better than Buffer",
    "Our users love it",
    "Analytics will come",
    "Works on Threads",
    "Always on time",
    "We guarantee it",
    "It is never sent late.",
  ])("bans: %s", (said) => expect(findBanned(said, banned).length).toBeGreaterThan(0));
  it.each([
    "Every incident we know about is listed below.",
    "It is not sent on its own afterwards.",
    "Last updated 24 Dec 2026 (UTC).",
    "3 of 41 platform posts did not go out.",
    "Not seen, may be live.",
    "Bluesky: none found in 32, looked at by me on 21 Dec.",
    "One person, small numbers.",
    "Sent: LinkedIn said created. It cannot be read back, so I check by eye.",
  ])("allows: %s", (said) => expect(findBanned(said, banned)).toEqual([]));
  it("a hand-written incident that says one fails the build", () => {
    const l = flagged();
    const r = run(data([l], [entry({ refs: [l.ref], whatChanged: "Spectravo never fails now." })]));
    expect(r.errors.join()).toMatch(/R8: incident 1 says "never fail"/);
  });
  it("an empty list would be a vacuous check, so it throws", () => {
    expect(() => compileBanned({ banned: [] } as any)).toThrow(/vacuous/);
  });
  it("stringsIn finds every string at any depth", () => {
    expect(stringsIn({ a: "x", b: [{ c: "y" }, 3], d: null }).sort()).toEqual(["x", "y"]);
  });
});

describe("R5 and R13", () => {
  it("a ledger with lines and no asOf fails; an asOf in the future fails; an old one only warns", () => {
    const l = L();
    expect(run(data([l], [], { asOf: null })).errors.join()).toMatch(/asOf date \(R5\)/);
    expect(run(data([l], [], { asOf: "2027-06-01T00:00:00.000Z" })).errors.join()).toMatch(/in the future/);
    const old = run(data([l], [], { asOf: "2026-11-01T00:00:00.000Z" }));
    expect(old.errors).toEqual([]);
    expect(old.warnings.join()).toMatch(/days old/);
  });
  it("an attempt code the list does not know fails the build (R13), even if an entry names the post", () => {
    const l = L({ path: ["review", "ok"], tries: 2 });
    const r = run(data([l], [entry({ refs: [l.ref], severity: "High" })]));
    expect(r.errors.join()).toMatch(/R13: post/);
  });
  it("a ledger that breaks the schema stops before anything else is judged", () => {
    expect(run({ ...data([L()]), ledger: { lines: [] } }).errors[0]).toMatch(/^ledger:/);
  });
});

describe("R4 judges an EARLIER version on the R4 fields only (S-309 N1)", () => {
  const a = L({ ref: "aaaaaaaaaaaa" });
  it("a version the current schema refuses but R4 can read is compared, not rejected", () => {
    const old = ledgerOf([{ ...a, outcome: "sent", everUnsure: true, unsureEnding: "still_unsure" }]);
    expect(comparableProblems(old)).toEqual([]);
    expect(growProblems(old, ledgerOf([{ ...a, everUnsure: true, unsureEnding: "found_live" }]))).toEqual([]);
    expect(growProblems(old, ledgerOf([a])).join()).toMatch(/everUnsure was true and is now false/);
    expect(growProblems(old, ledgerOf([]))[0]).toMatch(/gone from the ledger|has 0 lines/);
  });
  it("a field an older version never had counts as not set: no flag, no doubleCandidate, no evidence day", () => {
    const bare = Object.fromEntries(Object.entries(a).filter(([k]) => !["goneFromApp", "lookedNotSeen", "doubleCandidate"].includes(k)));
    const old = { ledgerVersion: 1, asOf: "2026-12-24T10:00:00.000Z", lines: [bare] };
    expect(comparableProblems(old)).toEqual([]);
    expect(growProblems(old, ledgerOf([a]))).toEqual([]);
  });
  it("a version R4 cannot read says so, by field and line number, and never prints a value", () => {
    const bad = ledgerOf([{ ...a, ref: 12345 as never, tries: "many" as never }]);
    const p = growProblems(bad, ledgerOf([a]));
    expect(p).toHaveLength(1);
    expect(p[0]).toMatch(/cannot be compared/);
    expect(p[0]).toMatch(/line 1: ref is missing/);
    expect(p[0]).not.toMatch(/12345|many/);
    for (const x of [null, [], "x", { lines: "no" }]) expect(growProblems(x, ledgerOf([a]))[0], JSON.stringify(x)).toMatch(/cannot be compared/);
  });
});

describe("R4: the ledger only grows (against git HEAD)", () => {
  const a = L({ ref: "aaaaaaaaaaaa" });
  const b = L({ ref: "bbbbbbbbbbbb", outcome: "missed", everMissed: true });
  const before = ledgerOf([a, b]);
  const grow = (lines: any[], extra: Record<string, unknown> = {}, changes: any[] = []) => growProblems(before, ledgerOf(lines, extra), changes);
  it("the same ledger, or one with a new line, is fine", () => {
    expect(grow([a, b])).toEqual([]);
    expect(grow([a, b, L()])).toEqual([]);
  });
  it("deleting a line fails, and so does swapping a line for a new one (a pure count would miss the swap)", () => {
    expect(grow([a]).join()).toMatch(/gone from the ledger|has 1 lines/);
    const swapped = grow([a, L({ ref: "cccccccccccc" })]);
    expect(swapped.join()).toMatch(/post bbbbbbbbbbbb is in git HEAD and gone/);
  });
  it("turning a sticky flag off fails", () => expect(grow([a, { ...b, everMissed: false, outcome: "waiting" }]).join()).toMatch(/everMissed was true and is now false/));
  it("shrinking an attempt record fails", () => expect(grow([{ ...a, path: [], tries: 0 }, b]).join()).toMatch(/shrank/));
  it("turning missed into sent needs a typed reason in an incident entry", () => {
    const sent = { ...b, outcome: "sent" };
    expect(grow([a, sent]).join()).toMatch(/no typed reason/);
    expect(grow([a, sent], {}, [{ ref: b.ref, from: "missed", to: "sent", reason: "Post it now after the miss" }])).toEqual([]);
  });
  it("sent turning into a failure fails; sent turning into removed_by_me is allowed", () => {
    expect(grow([{ ...a, outcome: "not_posted_platform_said_so" }, b]).join()).toMatch(/no typed reason/);
    expect(grow([{ ...a, outcome: "removed_by_me" }, b])).toEqual([]);
  });
  it("asOf going back, an evidence date moving, a changed platform and a changed firstSeen fail", () => {
    const dated = ledgerOf([a], { missedEvidenceFrom: "2026-12-19" });
    expect(growProblems(dated, ledgerOf([a], { missedEvidenceFrom: "2026-12-20" })).join()).toMatch(/never moved/);
    expect(growProblems(ledgerOf([a]), ledgerOf([a], { asOf: "2026-12-01T00:00:00.000Z" })).join()).toMatch(/back in time/);
    expect(grow([{ ...a, platform: "linkedin" }, b]).join()).toMatch(/changed platform/);
    expect(grow([{ ...a, firstSeen: "2026-12-25" }, b]).join()).toMatch(/firstSeen/);
  });
  it("it is wired into checkRecord when a HEAD copy is given", () => {
    expect(checkRecord({ ...data([a]), headLedger: before, now: new Date("2026-12-24T12:00:00Z") }).errors.join()).toMatch(/R4:/);
  });
});

describe("hand tags and by-hand looks", () => {
  const l = L({ platform: "linkedin", day: "2026-12-05" });
  const ledger = ledgerOf([l, L({ platform: "linkedin", day: "2026-12-06" })]);
  it("tags must name posts that are in the ledger, once", () => {
    expect(validateTags({ madeWhileTesting: [l.ref], removedByMe: [] }, ledger as any)).toEqual([]);
    expect(validateTags({ madeWhileTesting: ["ffffffffffff"], removedByMe: [] }, ledger as any).length).toBe(1);
    expect(validateTags({ madeWhileTesting: [l.ref, l.ref], removedByMe: [] }, ledger as any).length).toBe(1);
    expect(validateTags({ madeWhileTesting: [] }, ledger as any).length).toBe(1);
    expect(validateTags({ madeWhileTesting: [], removedByMe: [l.ref] }, ledger as any).join()).toMatch(/not removed_by_me/);
  });
  const look = (over: Record<string, unknown> = {}) => ({ platform: "linkedin", date: "2026-12-21", method: "by_eye", windowFrom: "2026-12-05", windowTo: "2026-12-20", n: 2, result: "none_found", incident: null, ...over });
  it("a look cannot cover more posts than the ledger has in its window (no number nobody recorded)", () => {
    expect(validateChecks({ checks: [look()] }, ledger as any, { entries: [] })).toEqual([]);
    expect(validateChecks({ checks: [look({ n: 3 })] }, ledger as any, { entries: [] }).join()).toMatch(/more than the 2 posts/);
    expect(validateChecks({ checks: [look({ platform: "bluesky", n: 1 })] }, ledger as any, { entries: [] }).join()).toMatch(/more than the 0 posts/);
  });
  it("only the by-eye method exists today; a find names its incident; a look is dated after its window", () => {
    expect(validateChecks({ checks: [look({ method: "bluesky_list" })] }, ledger as any, { entries: [] }).length).toBeGreaterThan(0);
    expect(validateChecks({ checks: [look({ result: "found", incident: null })] }, ledger as any, { entries: [] }).length).toBeGreaterThan(0);
    expect(validateChecks({ checks: [look({ result: "none_found", incident: "x" })] }, ledger as any, { entries: [] }).length).toBeGreaterThan(0);
    expect(validateChecks({ checks: [look({ date: "2026-12-19" })] }, ledger as any, { entries: [] }).join()).toMatch(/before the window/);
    expect(validateChecks({ checks: [{ ...look(), extra: 1 }] }, ledger as any, { entries: [] }).length).toBeGreaterThan(0);
  });
  it("the newest look per platform is the one shown", () => {
    const f = { checks: [look({ date: "2026-12-21" }), look({ date: "2026-12-22", windowTo: "2026-12-21" })] };
    expect(latestChecks(f as any).linkedin?.date).toBe("2026-12-22");
    expect(latestChecks(f as any).bluesky).toBeNull();
  });
});

describe("R11: the floor", () => {
  const many = (n: number, firstDay: string) => ledgerOf(Array.from({ length: n }, (_, i) => L({ day: i === 0 ? firstDay : "2026-12-20" })), { asOf: "2026-12-24T10:00:00.000Z" });
  it("is met only with enough sent posts AND enough days", () => {
    expect(RECORD_FLOOR).toEqual({ sent: 30, days: 14 });
    expect(floorStatus(many(30, "2026-12-10") as any)).toMatchObject({ sent: 30, days: 14, met: true });
    expect(floorStatus(many(29, "2026-12-10") as any).met).toBe(false);
    expect(floorStatus(many(30, "2026-12-11") as any).met).toBe(false);
    expect(floorStatus(ledgerOf([]) as any)).toMatchObject({ sent: 0, days: 0, met: false });
  });
  it("counts only sent posts, not waiting ones", () => {
    const l = ledgerOf(Array.from({ length: 40 }, (_, i) => L({ day: i === 0 ? "2026-11-01" : "2026-12-20", outcome: i < 10 ? "sent" : "waiting" })), { asOf: "2026-12-24T10:00:00.000Z" });
    expect(floorStatus(l as any)).toMatchObject({ sent: 10, met: false });
  });
});

describe("S-307 F4: near-wordings of a banned claim are banned too (the S-302 probe list)", () => {
  it.each([
    "No double posts so far.",
    "Zero double posts.",
    "Not a single double post.",
    "No duplicates.",
    "A duplicate-free record",
    "It won't double post.",
    "It does not double post.",
    "It doesn't duplicate anything.",
    "Since we launched, 40 posts went out",
    "Reliably sent",
    "Trustworthy numbers",
    "A flawless run",
    "A perfect record",
    "Error-free",
    "Bulletproof scheduling",
    "Zero failures",
    "No failures in 46 posts",
    "Every post went out",
    "All 46 posts went out",
    "Each post went out on time",
    "A complete record of every post",
    "Nothing hidden here",
    "We promise it works",
    "It just works",
    "On time every time",
  ])("bans: %s", (said) => expect(findBanned(said, banned).length, said).toBeGreaterThan(0));
  it.each([
    "It is not a promise about your installation, and it does not compare Spectravo with any other tool.",
    "None found in 5, looked at by me on 21 Dec 2026 (posts from 1 Dec 2026 to 20 Dec 2026). That does not mean it cannot happen.",
    "A double post was possible (a look or a re-send came after a post that might be live): 0",
    "A double post was found: see the incident bluesky-double.",
    "Each platform post is in exactly one box.",
    "No incident entries yet.",
    "No posts recorded yet, so there are no marks.",
    "4 refused, 2 missed",
    "What is left out: post text, drafts, account names.",
    "It was due and Spectravo did not send it in time. Nothing was posted.",
    "The export cannot tell which. Retried by itself or re-sent by me.",
    "Sent on try 2, re-sent by me",
  ])("allows: %s", (said) => expect(findBanned(said, banned), said).toEqual([]));
});

const BS = String.fromCharCode(92);
describe("S-307 F6: an evidence link cannot leave Spectravo's repository by a '..' (S-302 F6)", () => {
  const REPO = "https://github.com/dakshsawhneyy/spectravo/";
  const l = flagged();
  const withHref = (href: string) => validateIncidents({ entries: [entry({ refs: [l.ref], evidence: [{ label: "the fix", href }] })] }, ledgerOf([l]) as never);
  it.each([
    `${REPO}../../someone-else/repo`,
    `${REPO}%2e%2e/%2e%2e/someone-else/repo`,
    `${REPO}.%2e/..%2fsomeone-else/repo`,
    `${REPO}%2E%2E/%2E%2E/someone-else/repo`,
    `${REPO}commit/..%5c..%5csomeone-else`,
    `${REPO}..${BS}..${BS}someone-else`,
    "https://github.com/dakshsawhneyy/spectravo-evil/commit/abcdef1",
    "http://github.com/dakshsawhneyy/spectravo/commit/abcdef1",
    "https://github.com@evil.example/dakshsawhneyy/spectravo/commit/abcdef1",
  ])("refuses %s", (href) => expect(withHref(href).join(), href).toMatch(/evidence link must have a label and an address inside Spectravo's own repository/));
  it.each([`${REPO}commit/abcdef1`, `${REPO}blob/main/docs/export.md`, `${REPO}blob/main/website/src/data/record-ledger.json#L12`, `${REPO}tree/main/website/scripts`])("keeps %s", (href) => expect(withHref(href)).toEqual([]));
});

describe("S-307 F5: R4 survivors Z3 and Z8, and the page cannot contradict itself (F2)", () => {
  const a = L({ ref: "aaaaaaaaaaaa", tries: 2, path: ["maybe_live", "ok"], everFailed: true, maybeLive: true, doubleCandidate: "linkedin_422_then_resend", resentBy: "me" });
  const before = ledgerOf([a]);
  it("Z3: a double-post candidate cleared (set to null) is caught on its own (flags and path left as they were)", () => {
    expect(growProblems(before, ledgerOf([{ ...a, doubleCandidate: null }])).join()).toMatch(/post aaaaaaaaaaaa: doubleCandidate was set and was changed/);
    expect(growProblems(before, ledgerOf([{ ...a, doubleCandidate: "my_look_then_resend" }])).join()).toMatch(/doubleCandidate was set and was changed/);
    expect(growProblems(before, ledgerOf([a]))).toEqual([]);
  });
  it("Z8: a post removed by me cannot come back as sent (it is the only way out of 'removed' that would hide a deleted post)", () => {
    const removed = { ...a, outcome: "removed_by_me", link: null };
    const b = ledgerOf([removed]);
    expect(growProblems(b, ledgerOf([{ ...removed, outcome: "sent" }])).join()).toMatch(/post aaaaaaaaaaaa: a removed post came back/);
    expect(growProblems(b, ledgerOf([removed]))).toEqual([]);
  });
  it("F2: a hand-edited ledger that keeps 'still not sure' on a post that is no longer unsure is refused (the page would say 'Not sure right now: 0' and '1 still not sure')", () => {
    const l = L({ outcome: "sent", everUnsure: true, unsureEnding: "still_unsure" });
    const r = run(data([l], [entry({ refs: [l.ref], severity: "High" })]));
    expect(r.errors.join("\n")).toMatch(/still_unsure only goes with the outcome unsure_now/);
  });
});

describe("S-313 N4: the outcome rule is judged along the whole walk (the unit tests; the committed-history ones are in scripts/record-history.test.ts)", () => {
  const ref = "bbbbbbbbbbbb";
  const at = (outcome: string, extra: Record<string, unknown> = {}) => ledgerOf([L({ ref, outcome, ...extra })]);
  const failed = { everFailed: true, tries: 1, path: ["refused"] };
  const walk = (outcomes: string[], changes: any[] = []) => outcomeWalkProblems(outcomes.map((o, i) => ({ label: `v${i}`, ledger: at(o, failed) })), changes);
  const row = (from: string, to: string, reason = "I pressed Post it now and it went out") => ({ ref, from, to, reason });

  it("refused -> cancelled -> sent is one finding, naming the failure, the in-between outcome and the two versions", () => {
    const p = walk(["not_posted_platform_said_so", "cancelled", "sent"]);
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ from: "v1", to: "v2" });
    expect(p[0].text).toBe(`R4: post ${ref}: outcome went from not_posted_platform_said_so to sent, through cancelled, with no typed reason in an incident entry`);
  });
  it("every kind of failure counts (not seen, missed), and sent_confirmed_by_me is a success too", () => {
    for (const bad of ["not_posted_platform_said_so", "not_seen_may_be_live", "missed"]) for (const good of ["sent", "sent_confirmed_by_me"]) expect(walk([bad, "cancelled", good]), `${bad} ${good}`).toHaveLength(1);
  });
  it("an outcome no list knows in between does not hide it", () => expect(walk(["missed", "zzz", "sent"])).toHaveLength(1));
  it("a failure that came in the MIDDLE counts too: waiting -> missed -> cancelled -> sent", () => expect(walk(["waiting", "missed", "cancelled", "sent"])).toHaveLength(1));
  it("the direct step is left to growProblems (no double report); so is a way out through removed_by_me", () => {
    expect(walk(["missed", "sent"])).toEqual([]);
    expect(walk(["missed", "removed_by_me", "sent"])).toEqual([]);
    expect(walk(["missed", "sent", "sent"])).toEqual([]); // reported once, at the step, not again at every later version
  });
  it("the typed row must run from a failure the post had to the outcome it reached", () => {
    expect(walk(["missed", "cancelled", "sent"], [row("missed", "sent")])).toEqual([]);
    expect(walk(["missed", "cancelled", "sent"], [row("cancelled", "sent")])).toHaveLength(1);
    expect(walk(["missed", "cancelled", "sent"], [row("missed", "sent_confirmed_by_me")])).toHaveLength(1);
    expect(walk(["missed", "cancelled", "sent"], [row("missed", "sent", "short")])).toHaveLength(1);
    expect(walk(["missed", "cancelled", "sent"], [{ ...row("missed", "sent"), ref: "cccccccccccc" }])).toHaveLength(1);
  });
  it("a post that never failed is not touched", () => {
    const clean = ["waiting", "cancelled", "sent"].map((o, i) => ({ label: `v${i}`, ledger: at(o) }));
    expect(outcomeWalkProblems(clean)).toEqual([]);
  });
  it("a version R4 cannot read is skipped here (growProblems reports it), and an older shape is read on the R4 fields only", () => {
    const unreadable = { label: "v1", ledger: { lines: "no" } };
    const v = (o: string, i: number, extra = {}) => ({ label: `v${i}`, ledger: at(o, { ...failed, ...extra }) });
    expect(outcomeWalkProblems([v("missed", 0), unreadable, v("sent", 2)])).toEqual([]);
    const wrongTries = { label: "v1", ledger: at("cancelled", { ...failed, tries: "many" as never }) };
    expect(outcomeWalkProblems([v("missed", 0), wrongTries, v("sent", 2)])).toEqual([]);
    expect(outcomeWalkProblems([v("missed", 0, { everUnsure: true, unsureEnding: "still_unsure" }), v("cancelled", 1), v("sent", 2)])).toHaveLength(1);
  });
  it("it is wired into checkRecord: the history fails with the version labels, and a typed row in the incident file lets it pass", () => {
    const step = (label: string, o: string) => ({ label, ledger: at(o, failed) });
    const history = [step("commit 1", "not_posted_platform_said_so"), step("commit 2", "cancelled")];
    const lines = [L({ ref, outcome: "sent", ...failed })];
    const refused = run(data(lines, [entry({ refs: [ref] })]), { history });
    expect(refused.errors.join("\n")).toMatch(/R4: post bbbbbbbbbbbb: outcome went from not_posted_platform_said_so to sent, through cancelled, with no typed reason in an incident entry \[commit 2 -> the file on disk\]/);
    const written = run(data(lines, [entry({ refs: [ref], outcomeChanges: [row("not_posted_platform_said_so", "sent")] })]), { history });
    expect(written.errors.filter((e: string) => e.startsWith("R4"))).toEqual([]);
  });
});

// S-318 N5: the failure memory also reads every version that reached main through a merged branch (not only the first-parent line). A version with `side: true` is
// such a version: it is never compared with a neighbour (a branch's own commits are not a rollback), it only adds to what the post is known to have gone through.
describe("S-318 N5: a failure recorded only on a merged branch still counts (the unit tests; the real merge shapes are in scripts/record-history.test.ts)", () => {
  const ref = "bbbbbbbbbbbb";
  const REFUSED = "not_posted_platform_said_so";
  const at = (outcome: string, r = ref) => ledgerOf([L({ ref: r, outcome })]);
  const main = (outcome: string, label = `main ${outcome}`) => ({ label, ledger: at(outcome) });
  const side = (outcome: string, label = `side ${outcome}`) => ({ label, ledger: at(outcome), side: true });
  const row = (from: string, to: string, reason = "I pressed Post it now and it went out") => ({ ref, from, to, reason });

  it("N5a: refused -> cancelled on a side branch, then cancelled -> sent on the main line, is one finding (the main line alone never saw the refusal)", () => {
    const p = outcomeWalkProblems([side(REFUSED), side("cancelled"), main("cancelled"), main("sent")]);
    expect(p).toHaveLength(1);
    expect(p[0].text).toBe(`R4: post ${ref}: outcome went from ${REFUSED} to sent, through cancelled, with no typed reason in an incident entry`);
    expect(p[0]).toMatchObject({ from: "main cancelled", to: "main sent" });
  });
  it("N5b: the main line's first version of the post is already the good one (a side branch did the failing): one finding, naming the merged branch", () => {
    const p = outcomeWalkProblems([side(REFUSED), side("sent"), main("sent")]);
    expect(p).toHaveLength(1);
    expect(p[0].text).toBe(`R4: post ${ref}: outcome went from ${REFUSED} to sent, through a merged branch, with no typed reason in an incident entry`);
  });
  it("N5c: a failure that arrives from a merged branch while the main line already says sent needs the written reason too", () => {
    const p = outcomeWalkProblems([main("sent"), side(REFUSED), main("sent", "main sent again")]);
    expect(p).toHaveLength(1);
    expect(p[0].text).toMatch(/outcome went from not_posted_platform_said_so to sent, through a merged branch/);
    expect(p[0]).toMatchObject({ from: "main sent", to: "main sent again" });
  });
  it("N5d: it is said once: later good versions and later merged versions do not repeat it", () => {
    const p = outcomeWalkProblems([side(REFUSED), side("cancelled"), main("cancelled"), main("sent"), main("sent"), side("sent"), main("sent")]);
    expect(p).toHaveLength(1);
  });
  it("N5e: the written-reason route works for a failure that came from a side branch, and only for the right pair", () => {
    const chain = [side(REFUSED), side("cancelled"), main("cancelled"), main("sent")];
    expect(outcomeWalkProblems(chain, [row(REFUSED, "sent")])).toEqual([]);
    expect(outcomeWalkProblems(chain, [row("cancelled", "sent")])).toHaveLength(1);
    expect(outcomeWalkProblems(chain, [row(REFUSED, "sent", "short")])).toHaveLength(1);
    expect(outcomeWalkProblems([side(REFUSED), side("sent"), main("sent")], [row(REFUSED, "sent")])).toEqual([]);
  });
  it("N5f: side versions alone report nothing, even refused -> sent inside the branch (the branch is judged where it joins the main line)", () => {
    expect(outcomeWalkProblems([main("waiting"), side(REFUSED), side("sent")])).toEqual([]);
  });
  it("N5g: a side branch that never failed adds no memory: waiting -> cancelled on the branch, then sent, is no false alarm", () => {
    expect(outcomeWalkProblems([side("waiting"), side("cancelled"), main("cancelled"), main("sent")])).toEqual([]);
  });
  it("N5h: a failure that is still the main line's last word needs no reason", () => {
    expect(outcomeWalkProblems([side("waiting"), side(REFUSED), main(REFUSED)])).toEqual([]);
  });
  it("N5i: a side version R4 cannot read is skipped, and it does not hide the failures of the others", () => {
    const unreadable = { label: "side ?", ledger: { lines: "no" }, side: true };
    expect(outcomeWalkProblems([unreadable, main("cancelled"), main("sent")])).toEqual([]);
    expect(outcomeWalkProblems([side(REFUSED), unreadable, main("cancelled"), main("sent")])).toHaveLength(1);
  });
  it("N5j: a side failure of ANOTHER post does not touch this one", () => {
    const other = { label: "side other", ledger: at(REFUSED, "cccccccccccc"), side: true };
    expect(outcomeWalkProblems([other, main("cancelled"), main("sent")])).toEqual([]);
  });
  it("it is wired into checkRecord: a history with side versions is walked, the label names the main-line versions, and a typed row lets it pass", () => {
    const history = [side(REFUSED, "commit 1"), side("cancelled", "commit 2"), main("cancelled", "merge 3")];
    const lines = [L({ ref, outcome: "sent", everFailed: true, tries: 1, path: ["refused"] })];
    const refused = run(data(lines, [entry({ refs: [ref] })]), { history });
    expect(refused.errors.filter((e: string) => e.startsWith("R4"))).toEqual([`R4: post ${ref}: outcome went from ${REFUSED} to sent, through cancelled, with no typed reason in an incident entry [merge 3 -> the file on disk]`]);
    const written = run(data(lines, [entry({ refs: [ref], outcomeChanges: [row(REFUSED, "sent")] })]), { history });
    expect(written.errors.filter((e: string) => e.startsWith("R4"))).toEqual([]);
  });
  it("a side version is never a neighbour: a smaller or older side ledger is not a rollback", () => {
    const history = [main("cancelled", "merge 1"), { label: "side 2", ledger: ledgerOf([], { asOf: "2026-01-01T00:00:00.000Z" }), side: true }];
    const lines = [L({ ref, outcome: "cancelled", everFailed: true, tries: 1, path: ["refused"] })];
    expect(run(data(lines, [entry({ refs: [ref] })]), { history }).errors.filter((e: string) => e.startsWith("R4"))).toEqual([]);
  });
});

// S-318 (the Skeptic's I2 in S-315): which failure opens the written-reason route. Today ANY failure the post had does; W16 (only the latest) and W17 (only the first)
// both survived every test, because no test had a chain with two different failures. These pin the choice.
describe("S-318 I2: with two different failures in the chain, a typed row from either of them opens the route, and only they do", () => {
  const ref = "bbbbbbbbbbbb";
  const chain = (outcomes: string[], changes: any[] = []) => outcomeWalkProblems(outcomes.map((o, i) => ({ label: `v${i}`, ledger: ledgerOf([L({ ref, outcome: o })]) })), changes);
  const row = (from: string, to = "sent") => ({ ref, from, to, reason: "I pressed Post it now and it went out" });
  const two = ["not_posted_platform_said_so", "cancelled", "missed", "cancelled", "sent"];

  it("refused -> cancelled -> missed -> cancelled -> sent with no row is one finding", () => expect(chain(two)).toHaveLength(1));
  it("a row from the FIRST failure opens it (a rule that listened only to the latest failure would refuse this)", () => expect(chain(two, [row("not_posted_platform_said_so")])).toEqual([]));
  it("a row from the LATEST failure opens it (a rule that listened only to the first failure would refuse this)", () => expect(chain(two, [row("missed")])).toEqual([]));
  it("a row from the in-between outcome, or to another good outcome, does not", () => {
    expect(chain(two, [row("cancelled")])).toHaveLength(1);
    expect(chain(two, [row("missed", "sent_confirmed_by_me")])).toHaveLength(1);
  });
  it("the same with a different pair of failures and a different in-between at the end", () => {
    const outcomes = ["missed", "cancelled", "not_seen_may_be_live", "waiting", "sent"];
    expect(chain(outcomes)).toHaveLength(1);
    expect(chain(outcomes, [row("not_seen_may_be_live")])).toEqual([]);
    expect(chain(outcomes, [row("missed")])).toEqual([]);
  });
});
