import { describe, expect, it } from "vitest";
import { emptyLedger, ledgerToText, validateLedger, LINE_FIELDS } from "./ledger-schema.mjs";
import { mergeExport, refOf, RecordError, readExport } from "./merge.mjs";
import { attempt, makeExport, post, single, uuid, variant, BSKY_LINK, SECRET_SENTENCE } from "./fixtures";

const T1 = "2026-12-20T10:00:00.000Z";
const T2 = "2026-12-24T10:00:00.000Z";
const run = (prev: unknown, doc: unknown, opts = {}) => mergeExport(prev, doc, opts);
const problemsOf = (fn: () => unknown): string[] => {
  try {
    fn();
  } catch (e) {
    if (e instanceof RecordError) return e.problems;
    throw e;
  }
  return [];
};
const lineOf = (ledger: any, id: string) => ledger.lines.find((l: any) => l.ref === refOf(id));

describe("ledger schema: a fixed field list and fixed value shapes (scope 3.5 rule 4)", () => {
  it("the empty ledger is valid and has no asOf: nothing has been recorded", () => {
    expect(validateLedger(emptyLedger())).toEqual([]);
    expect(emptyLedger().lines).toEqual([]);
    expect(emptyLedger().asOf).toBeNull();
  });
  const good = () => run(emptyLedger(), single({ id: uuid(1), link: BSKY_LINK }, T1)).ledger;
  it("a ledger made by the merge is valid, with the fields in the fixed order", () => {
    const l = good();
    expect(validateLedger(l)).toEqual([]);
    expect(Object.keys(l.lines[0])).toEqual([...LINE_FIELDS]);
  });
  it.each([
    ["an unlisted field (a text)", (l: any) => (l.lines[0].text = "hello")],
    ["a missing field", (l: any) => delete l.lines[0].tries],
    ["a free-text outcome", (l: any) => (l.lines[0].outcome = "it went fine")],
    ["a free-text platform", (l: any) => (l.lines[0].platform = "mastodon")],
    ["a long ref (an id)", (l: any) => (l.lines[0].ref = uuid(1))],
    ["a time as the day", (l: any) => (l.lines[0].day = "2026-12-10T09:00:00Z")],
    ["a 31st of February", (l: any) => (l.lines[0].day = "2026-02-31")],
    ["a path word that is not a kind", (l: any) => (l.lines[0].path = ["ok", "boom"])],
    ["tries above the path", (l: any) => (l.lines[0].tries = 5)],
    ["a link with a query", (l: any) => (l.lines[0].link = `${BSKY_LINK}?x=1`)],
    ["a link on a platform that has another host", (l: any) => (l.lines[0].link = "https://x.com/a/status/1")],
    ["a link on an unsent post", (l: any) => ((l.lines[0].outcome = "waiting"), (l.lines[0].link = BSKY_LINK))],
    ["unsure with no ending", (l: any) => ((l.lines[0].everUnsure = true), (l.lines[0].unsureEnding = null))],
    ["an ending without unsure", (l: any) => (l.lines[0].unsureEnding = "found_live")],
    ["a text in a flag", (l: any) => (l.lines[0].everFailed = "yes")],
    ["a top-level extra field", (l: any) => (l.note = "x")],
    ["lines without an asOf (R5)", (l: any) => (l.asOf = null)],
    ["a repeated ref", (l: any) => l.lines.push({ ...l.lines[0] })],
    ["lastSeen before firstSeen", (l: any) => (l.lines[0].lastSeen = "2026-01-01")],
    ["an evidence date that is not a day", (l: any) => (l.missedEvidenceFrom = "yesterday")],
  ])("refuses %s", (_name, mutate) => {
    const l = JSON.parse(JSON.stringify(good()));
    mutate(l);
    expect(validateLedger(l).length).toBeGreaterThan(0);
  });
  it("its messages name the field and never echo the value", () => {
    const l = JSON.parse(JSON.stringify(good()));
    l.lines[0].outcome = SECRET_SENTENCE;
    l.lines[0].extra = SECRET_SENTENCE;
    expect(validateLedger(l).join("\n")).not.toContain("PLANTED");
  });
  it("the file text puts one line per platform post and reads back the same", () => {
    const l = good();
    const text = ledgerToText(l);
    expect(JSON.parse(text)).toEqual(l);
    expect(text.split("\n").filter((x) => x.startsWith('    {"ref"')).length).toBe(1);
    expect(ledgerToText(emptyLedger())).toContain('"lines": []');
    expect(JSON.parse(ledgerToText(emptyLedger()))).toEqual(emptyLedger());
  });
});

describe("planted text never reaches the ledger (scope 3.5 rule 4, checklist 13)", () => {
  it("a post text, a platform text, a copy, a suggestion, an error sentence, an account name and an id leave nothing behind", () => {
    const doc = makeExport(
      [
        post([
          variant({ id: uuid(11), attempts: [attempt(1, "failed", "bluesky_InvalidRequest"), attempt(2, "succeeded")], link: BSKY_LINK }),
          variant({ id: uuid(12), platform: "linkedin", status: "failed", publishedAt: null, platformPostId: null, attempts: [attempt(1, "failed", "unprocessable")] }),
          variant({ id: uuid(13), platformPostId: "manual:11111111-2222-4333-8444-555555555555", attempts: [attempt(1, "succeeded")] }),
        ]),
      ],
      T2,
    );
    const text = ledgerToText(run(emptyLedger(), doc).ledger);
    for (const bad of ["PLANTED", "did:plc:fixture", "manual:", uuid(11), uuid(12), "11111111-2222", "error sentence", "main text", "copied snapshot", "suggestion", "Asia/Kolkata", "active"]) {
      expect(text, `the ledger holds "${bad}"`).not.toContain(bad);
    }
  });
});

describe("merging an export (scope 3.2, R4)", () => {
  it("a first run adds every counted post, skips a draft, sets asOf, and a second run of the same file changes nothing", () => {
    const doc = makeExport([post([variant({ id: uuid(1) }), variant({ id: uuid(2), status: "draft", attempts: [], platform: "bluesky" }), variant({ id: uuid(3), platform: "linkedin" })])], T2);
    const first = run(emptyLedger(), doc);
    expect(first.stats).toMatchObject({ added: 2, changed: 0 });
    expect(first.ledger.asOf).toBe(T2);
    expect(first.ledger.lines.map((l: any) => l.platform).sort()).toEqual(["bluesky", "linkedin"]);
    const again = run(first.ledger, doc);
    expect(again.stats).toMatchObject({ added: 0, changed: 0, unchanged: 2 });
    expect(ledgerToText(again.ledger)).toBe(ledgerToText(first.ledger));
  });
  it("is stable under a different order of posts in the export", () => {
    const a = variant({ id: uuid(1) });
    const b = variant({ id: uuid(2), scheduledAt: "2026-12-11T09:00:00.000Z", publishedAt: "2026-12-11T09:00:05.000Z" });
    const x = ledgerToText(run(emptyLedger(), makeExport([post([a]), post([b])], T2)).ledger);
    const y = ledgerToText(run(emptyLedger(), makeExport([post([b]), post([a])], T2)).ledger);
    expect(x).toBe(y);
  });
  it("flags are sticky: a post that failed once stays marked after it recovers and its attempts are no longer in the export", () => {
    const failedFirst = single({ id: uuid(1), status: "scheduled", publishedAt: null, platformPostId: null, retryAt: "2026-12-20T10:05:00.000Z", attempts: [attempt(1, "failed", "rate_limited")] }, T1);
    const l1 = run(emptyLedger(), failedFirst).ledger;
    expect(lineOf(l1, uuid(1))).toMatchObject({ outcome: "waiting", everFailed: true, tries: 1 });
    const retried = single({ id: uuid(1), attempts: [attempt(1, "failed", "rate_limited"), attempt(2, "succeeded")] }, T2);
    expect(lineOf(run(l1, retried).ledger, uuid(1))).toMatchObject({ outcome: "sent", everFailed: true, tries: 2, path: ["refused", "ok"], resentBy: "auto_or_me" });
    const rowsLost = single({ id: uuid(1), attempts: [] }, T2); // the export no longer has the attempt rows: the flag and the record stay
    expect(lineOf(run(l1, rowsLost).ledger, uuid(1))).toMatchObject({ outcome: "sent", everFailed: true, tries: 1, path: ["refused"] });
  });
  it("an attempt record never shrinks (tries and path keep the larger one)", () => {
    const l1 = run(emptyLedger(), single({ id: uuid(1), attempts: [attempt(1, "failed", "rate_limited"), attempt(2, "succeeded")] }, T1)).ledger;
    const l2 = run(l1, single({ id: uuid(1), attempts: [attempt(1, "succeeded")] }, T2)).ledger;
    expect(lineOf(l2, uuid(1))).toMatchObject({ tries: 2, path: ["refused", "ok"] });
  });
  it("a line is never removed: a post missing from a later export stays, marked goneFromApp, and comes back unmarked", () => {
    const l1 = run(emptyLedger(), makeExport([post([variant({ id: uuid(1) }), variant({ id: uuid(2) })])], T1)).ledger;
    const l2 = run(l1, makeExport([post([variant({ id: uuid(1) })])], T2));
    expect(l2.ledger.lines.length).toBe(2);
    expect(lineOf(l2.ledger, uuid(2))).toMatchObject({ goneFromApp: true, lastSeen: "2026-12-20" });
    expect(l2.stats.gone).toBe(1);
    const l3 = run(l2.ledger, makeExport([post([variant({ id: uuid(1) }), variant({ id: uuid(2) })])], "2026-12-25T10:00:00.000Z"));
    expect(lineOf(l3.ledger, uuid(2)).goneFromApp).toBe(false);
  });
  it("an export older than the ledger is refused (a rollback), the same time is fine", () => {
    const l1 = run(emptyLedger(), single({ id: uuid(1) }, T2)).ledger;
    expect(problemsOf(() => run(l1, single({ id: uuid(1) }, T1))).join()).toMatch(/older than the ledger/);
    expect(problemsOf(() => run(l1, single({ id: uuid(1) }, T2)))).toEqual([]);
  });
  it("a bad outcome never turns into sent without a typed reason in an incident entry", () => {
    const missed = single({ id: uuid(1), status: "missed", publishedAt: null, platformPostId: null, attempts: [] }, T1);
    const l1 = run(emptyLedger(), missed).ledger;
    const sent = single({ id: uuid(1), attempts: [attempt(1, "succeeded")] }, T2);
    expect(problemsOf(() => run(l1, sent)).join()).toMatch(/outcome would change from missed to sent/);
    const ref = refOf(uuid(1));
    expect(problemsOf(() => run(l1, sent, { outcomeChanges: [{ ref, from: "missed", to: "sent", reason: "short" }] })).length).toBe(1);
    expect(problemsOf(() => run(l1, sent, { outcomeChanges: [{ ref, from: "missed", to: "failed", reason: "I pressed Post it now after the miss" }] })).length).toBe(1);
    expect(problemsOf(() => run(l1, sent, { outcomeChanges: [{ ref: "000000000000", from: "missed", to: "sent", reason: "I pressed Post it now after the miss" }] })).length).toBe(1);
    const ok = run(l1, sent, { outcomeChanges: [{ ref, from: "missed", to: "sent", reason: "I pressed Post it now after the miss" }] });
    expect(lineOf(ok.ledger, uuid(1))).toMatchObject({ outcome: "sent", everMissed: true });
  });
  it("a sent post never turns into a failure", () => {
    const l1 = run(emptyLedger(), single({ id: uuid(1) }, T1)).ledger;
    const failed = single({ id: uuid(1), status: "failed", publishedAt: null, platformPostId: null, attempts: [attempt(1, "failed", "rate_limited")] }, T2);
    expect(problemsOf(() => run(l1, failed)).join()).toMatch(/from sent to not_posted_platform_said_so/);
  });
  it("the removed-by-me list turns a sent post into removed_by_me, drops its link, and refuses a post that was not sent or is not there", () => {
    const l1 = run(emptyLedger(), makeExport([post([variant({ id: uuid(1), link: BSKY_LINK }), variant({ id: uuid(2), status: "failed", publishedAt: null, platformPostId: null, attempts: [attempt(1, "failed", "rate_limited")] })])], T1)).ledger;
    expect(lineOf(l1, uuid(1)).link).toBe(BSKY_LINK);
    const doc = makeExport([post([variant({ id: uuid(1), link: BSKY_LINK }), variant({ id: uuid(2), status: "failed", publishedAt: null, platformPostId: null, attempts: [attempt(1, "failed", "rate_limited")] })])], T2);
    const l2 = run(l1, doc, { removedRefs: [refOf(uuid(1))] });
    expect(lineOf(l2.ledger, uuid(1))).toMatchObject({ outcome: "removed_by_me", link: null });
    expect(l2.stats.removedByMe).toBe(1);
    expect(problemsOf(() => run(l1, doc, { removedRefs: [refOf(uuid(2))] })).join()).toMatch(/not a sent post/);
    expect(problemsOf(() => run(l1, doc, { removedRefs: ["abcdefabcdef"] })).join()).toMatch(/not in the ledger/);
    // once removed it stays removed, and the link does not come back
    expect(lineOf(run(l2.ledger, doc).ledger, uuid(1))).toMatchObject({ outcome: "removed_by_me", link: null });
  });
  it("the two evidence dates are set once, never moved, never in the future of the export", () => {
    const l1 = run(emptyLedger(), single({ id: uuid(1) }, T1), { missedEvidenceFrom: "2026-12-19" }).ledger;
    expect(l1.missedEvidenceFrom).toBe("2026-12-19");
    expect(problemsOf(() => run(l1, single({ id: uuid(1) }, T2), { missedEvidenceFrom: "2026-12-20" })).join()).toMatch(/never moved/);
    expect(problemsOf(() => run(l1, single({ id: uuid(1) }, T2), { unsureEvidenceFrom: "2027-01-01" })).join()).toMatch(/after the export/);
    expect(problemsOf(() => run(l1, single({ id: uuid(1) }, T2), { unsureEvidenceFrom: "last week" })).join()).toMatch(/must be a day/);
    expect(run(l1, single({ id: uuid(1) }, T2), { missedEvidenceFrom: "2026-12-19" }).ledger.missedEvidenceFrom).toBe("2026-12-19");
  });
  it("keeps a known unsure ending when a later export can only say 'not recorded'", () => {
    const first = single({ id: uuid(1), attempts: [attempt(1, "failed", "not_found_after_unknown"), attempt(2, "succeeded")] }, T1);
    const l1 = run(emptyLedger(), first).ledger;
    expect(lineOf(l1, uuid(1)).unsureEnding).toBe("proven_absent");
    const later = single({ id: uuid(1), attempts: [attempt(1, "succeeded")] }, T2);
    const l2 = run(l1, later).ledger;
    expect(lineOf(l2, uuid(1))).toMatchObject({ everUnsure: true, unsureEnding: "proven_absent", doubleCandidate: "lookup_absent_then_retry" });
  });
  it("refuses, naming no text, an export that lists a post twice, a platform outside v1, a changed platform, or is not an export", () => {
    expect(problemsOf(() => run(emptyLedger(), makeExport([post([variant({ id: uuid(1) }), variant({ id: uuid(1) })])], T2))).join()).toMatch(/twice/);
    expect(problemsOf(() => run(emptyLedger(), single({ platform: "threads" }, T2))).join()).toMatch(/not one of/);
    const l1 = run(emptyLedger(), single({ id: uuid(1) }, T1)).ledger;
    expect(problemsOf(() => run(l1, single({ id: uuid(1), platform: "linkedin" }, T2))).join()).toMatch(/cannot move platform/);
    for (const doc of [null, [], {}, { ...single({}), format: "other" }, { ...single({}), version: 2 }, { ...single({}), exportedAt: "yesterday" }, { ...single({}), posts: "x" }]) {
      expect(() => readExport(doc)).toThrow(RecordError);
    }
    const msg = problemsOf(() => run(emptyLedger(), single({ platform: SECRET_SENTENCE }, T2))).join();
    expect(msg).toContain("not one of");
  });
  it("nothing is returned when any problem exists (the file on disk is only replaced by a complete, valid ledger)", () => {
    const l1 = run(emptyLedger(), single({ id: uuid(1) }, T1)).ledger;
    const doc = makeExport([post([variant({ id: uuid(2) }), variant({ id: uuid(3), platform: "threads" })])], T2);
    expect(() => run(l1, doc)).toThrow(RecordError);
  });
  it("refs are a hash of the id, 12 hex characters, and the same id always gives the same ref", () => {
    expect(refOf(uuid(1))).toMatch(/^[0-9a-f]{12}$/);
    expect(refOf(uuid(1))).toBe(refOf(uuid(1)));
    expect(refOf(uuid(1))).not.toBe(refOf(uuid(2)));
    expect(refOf(uuid(1))).not.toContain(uuid(1).slice(0, 6));
  });
});
