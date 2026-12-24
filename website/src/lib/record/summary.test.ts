import { describe, expect, it } from "vitest";
import { BOXES, boxOf, summarize, sumProblems } from "./summary.mjs";
import { labelOf, markLetter, RESENT_TEXT } from "./labels.mjs";
import { asOfText, dayText, ofN, whole } from "./format.mjs";
import { validateLedger } from "./ledger-schema.mjs";
import { ledgerLine as L, ledgerOf } from "./fixtures";

const one = (over: Parameters<typeof L>[0]) => boxOf(L(over));

describe("the six boxes (scope 4.1, rev 2 N3, N6)", () => {
  it.each([
    [{ outcome: "sent" }, "sent"],
    [{ outcome: "sent_confirmed_by_me", everUnsure: true, unsureEnding: "settled_by_me" }, "sent"],
    [{ outcome: "removed_by_me" }, "sent"],
    [{ outcome: "not_posted_platform_said_so", everFailed: true }, "did_not_go_out"],
    [{ outcome: "missed", everMissed: true }, "did_not_go_out"],
    [{ outcome: "not_seen_may_be_live", maybeLive: true }, "not_seen_may_be_live"],
    [{ outcome: "missed", everMissed: true, maybeLive: true }, "not_seen_may_be_live"],
    [{ outcome: "missed", everMissed: true, lookedNotSeen: true }, "not_seen_may_be_live"],
    [{ outcome: "unsure_now", everUnsure: true, unsureEnding: "still_unsure" }, "not_sure_now"],
    [{ outcome: "waiting" }, "waiting"],
    [{ outcome: "cancelled" }, "cancelled"],
    [{ outcome: "cancelled", maybeLive: true }, "cancelled"],
  ])("%j is in box %s", (over, box) => expect(one(over as any)).toBe(box));
  it("no post that may be live is ever in 'Did not go out' (the label would claim nothing was posted)", () => {
    for (const o of ["not_posted_platform_said_so", "not_seen_may_be_live", "missed", "cancelled", "waiting"]) {
      for (const flag of ["lookedNotSeen", "maybeLive"]) {
        const box = one({ outcome: o, [flag]: true } as any);
        if (o === "not_posted_platform_said_so") continue; // a platform refusal has no look flag by construction (classify.mjs)
        expect(box === "did_not_go_out", `${o}+${flag}`).toBe(false);
      }
    }
  });
  it("an outcome the page does not know is an error, not a guess", () => {
    expect(() => boxOf({ outcome: "teleported" })).toThrow();
  });
});

describe("the numbers (R1, R6)", () => {
  const lines = [
    L({ platform: "bluesky", day: "2026-12-03" }),
    L({ platform: "bluesky", day: "2026-12-05", outcome: "sent", tries: 2, path: ["refused", "ok"], everFailed: true, resentBy: "me" }),
    L({ platform: "bluesky", outcome: "missed", everMissed: true }),
    L({ platform: "bluesky", outcome: "missed", everMissed: true, maybeLive: true }),
    L({ platform: "linkedin", outcome: "waiting" }),
    L({ platform: "linkedin", outcome: "unsure_now", everUnsure: true, unsureEnding: "still_unsure" }),
    L({ platform: "linkedin", outcome: "removed_by_me" }),
    L({ platform: "linkedin", outcome: "sent_confirmed_by_me", everUnsure: true, unsureEnding: "settled_by_me" }),
    L({ platform: "bluesky", outcome: "cancelled", lookedNotSeen: true }),
  ];
  const s = summarize(ledgerOf(lines));
  it("counts each box, per platform and in total, and they add up", () => {
    expect(s.n).toBe(9);
    expect(s.boxes).toEqual({ sent: 4, did_not_go_out: 1, not_seen_may_be_live: 1, not_sure_now: 1, waiting: 1, cancelled: 1 });
    expect(s.platforms.bluesky.n).toBe(5);
    expect(s.platforms.linkedin.n).toBe(4);
    expect(s.platforms.x).toMatchObject({ n: 0 });
    expect(s.removedByMe).toBe(1);
    expect(s.confirmedByMe).toBe(1);
    expect(s.cancelledWithLook).toBe(1);
    expect(sumProblems(s)).toEqual([]);
  });
  it("the 'along the way' numbers overlap and say what happened", () => {
    expect(s.along).toMatchObject({ hadFailedTry: 1, missed: 2, notSure: 2, resentByMe: 1, maybeLive: 1, lookedNotSeen: 1 });
    expect(s.along.notSureEndings).toMatchObject({ settled_by_me: 1, still_unsure: 1, found_live: 0 });
    expect(s.recordStart).toBe("2026-12-03");
  });
  it("different ledgers give different numbers (R1: nothing on the page is typed)", () => {
    const other = summarize(ledgerOf([L(), L(), L()]));
    expect(other.boxes.sent).toBe(3);
    expect(other.n).toBe(3);
    expect(other.platforms.linkedin.n).toBe(0);
  });
  it("an empty ledger is zeros, with no record start", () => {
    const z = summarize(ledgerOf([]));
    expect(z.n).toBe(0);
    expect(Object.values(z.boxes)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(z.recordStart).toBeNull();
    expect(sumProblems(z)).toEqual([]);
    expect(BOXES.length).toBe(6);
  });
  it("sumProblems finds a box that does not add up", () => {
    const bad = JSON.parse(JSON.stringify(s));
    bad.boxes.sent += 1;
    expect(sumProblems(bad).length).toBeGreaterThan(0);
    const bad2 = JSON.parse(JSON.stringify(s));
    bad2.platforms.x.n = 1;
    expect(sumProblems(bad2).length).toBeGreaterThan(0);
    // each rule on its own: a platform whose own boxes do not add up (the total and the platform total still agree) ...
    const bad3 = JSON.parse(JSON.stringify(s));
    bad3.platforms.bluesky.boxes.sent += 1;
    expect(sumProblems(bad3).join()).toMatch(/bluesky: the six boxes add up/);
    // ... and platforms that do not add up to the total (every set of boxes is right on its own)
    const bad4 = JSON.parse(JSON.stringify(s));
    bad4.platforms.bluesky.boxes.sent += 1;
    bad4.platforms.bluesky.n += 1;
    expect(sumProblems(bad4).join()).toMatch(/the platforms add up to 10, not to 9/);
  });
  it("a valid ledger made of these lines passes the schema (the fixture builder is honest)", () => {
    expect(validateLedger(ledgerOf([L(), L({ outcome: "waiting" })]))).toEqual([]);
  });
});

describe("whole numbers only (R2)", () => {
  it("formats whole numbers and refuses anything else", () => {
    expect(whole(0)).toBe("0");
    expect(ofN(3, 41)).toBe("3 of 41");
    for (const bad of [0.5, -1, NaN, Infinity, "3" as any, null as any]) expect(() => whole(bad)).toThrow();
    expect(() => ofN(5, 3)).toThrow();
  });
  it("writes days as days, not in the reader's time zone", () => {
    expect(dayText("2026-12-03")).toBe("3 Dec 2026");
    expect(asOfText("2026-12-24T23:59:59.000Z")).toBe("24 Dec 2026 (UTC)");
    expect(() => dayText("yesterday")).toThrow();
  });
});

describe("the words of a line (scope 4.3, N5; 12c)", () => {
  const text = (l: any) => JSON.stringify(labelOf(l)).toLowerCase();
  it("P0 sent on try 1, no second line; P3 re-sent by me; P4 cannot tell; P11 after a Missed", () => {
    expect(labelOf(L())).toEqual({ headline: "Sent on try 1", second: null, small: null });
    expect(labelOf(L({ tries: 2, resentBy: "me" })).second).toBe("re-sent by me");
    expect(labelOf(L({ tries: 2, resentBy: "auto_or_me" })).second).toBe("automatic retry, or re-sent by me (the export cannot tell which)");
    expect(labelOf(L({ tries: 1, resentBy: "me_after_missed" }))).toMatchObject({ headline: "Sent on try 1", second: "sent by me after a Missed" });
    expect(Object.keys(RESENT_TEXT).sort()).toEqual(["auto_or_me", "me", "me_after_look", "me_after_missed"]);
  });
  it("never says 'nothing was posted' about a post that may be live", () => {
    for (const over of [
      { outcome: "not_seen_may_be_live", maybeLive: true },
      { outcome: "missed", everMissed: true, maybeLive: true },
      { outcome: "missed", everMissed: true, lookedNotSeen: true },
      { outcome: "cancelled", lookedNotSeen: true },
      { outcome: "cancelled", maybeLive: true },
    ]) expect(text(L(over as any))).not.toContain("nothing was posted");
    expect(text(L({ outcome: "cancelled", maybeLive: true }))).toContain("may be live");
  });
  it("says it only where it is true: a platform refusal, or a Missed post nobody looked for", () => {
    expect(text(L({ outcome: "not_posted_platform_said_so" }))).toContain("nothing was posted");
    expect(text(L({ outcome: "missed", everMissed: true }))).toContain("nothing was posted");
  });
  it("one letter per mark, matching the box", () => {
    expect(markLetter(L())).toBe("S");
    expect(markLetter(L({ tries: 2 }))).toBe("T");
    expect(markLetter(L({ outcome: "missed", everMissed: true }))).toBe("N");
    expect(markLetter(L({ outcome: "missed", everMissed: true, maybeLive: true }))).toBe("L");
    expect(markLetter(L({ outcome: "unsure_now", everUnsure: true, unsureEnding: "still_unsure" }))).toBe("?");
    expect(markLetter(L({ outcome: "waiting" }))).toBe("W");
    expect(markLetter(L({ outcome: "cancelled" }))).toBe("C");
  });
});
