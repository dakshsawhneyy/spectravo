import { describe, expect, it } from "vitest";
import { FOLLOWERS_LADDER_MIN, POSTS_LADDER_MIN, READER_VERSION } from "./config";
import { OUTCOME_HANDLING, applyAnswer, emptyKindState, emptyState, reserveCall, stopHolds, type Answer, type ConnectionState } from "./read-state";
import { READ_OUTCOMES, type ReadOutcome } from "./types";
import { nextUtcMidnight } from "./utc";

// S-283 R3: the values written per outcome (design 5.3 step 6 and 5.3b; tests 4 and 14 (the table part), 30, 31; Skeptic K21, K22, K24; rev 3.1 J1, J3).
// The expected values below are the rows of 5.3b: event time d10 09:10 UTC, so M(now) = d11 00:00.

const at = (day: number, h: number, m = 0) => new Date(Date.UTC(2026, 11, day, h, m));
const NOW = at(10, 9, 10);

const post = (o: ReadOutcome, now = NOW, extra: Partial<Answer> = {}): Answer => ({ kind: "posts", outcome: o, now, httpStatus: o === "unreachable" ? null : 200, ...extra });
const fol = (o: ReadOutcome, now = NOW, extra: Partial<Answer> = {}): Answer => ({ kind: "followers", outcome: o, now, httpStatus: o === "unreachable" ? null : 200, ...extra });
const apply = (s: ConnectionState, ...answers: Answer[]) => answers.reduce((st, a) => applyAnswer(st, a), s);
const readable = (now = NOW, extra: Partial<Answer> = {}): Answer => post("ok", now, { returned: 3, read: 3, ...extra });
const kindOf = (s: ConnectionState, k: "posts" | "followers") => s[k];

describe("test 30: the values table, row by row (5.3b)", () => {
  it("posts: transient failure 1 (unreachable) at 09:10 -> failures 1, next 09:25", () => {
    const s = apply(emptyState(), post("unreachable"));
    expect(s.posts).toMatchObject({ failures: 1, nextTryAt: at(10, 9, 25), lastOutcome: "unreachable", unreadableStreak: 0 });
    expect(s.followers).toEqual(emptyKindState());
  });

  it("posts: the ladder 15, 30, 60, 120, 240, 360, 360 minutes, each failure at the previous next_try_at", () => {
    let s = emptyState();
    let t = NOW;
    const expected: Array<[number, string]> = [
      [1, "10 09:25"],
      [2, "10 09:55"],
      [3, "10 10:55"],
      [4, "10 12:55"],
      [5, "10 16:55"],
      [6, "10 22:55"],
      [7, "11 04:55"],
      [8, "11 10:55"],
    ];
    const words: ReadOutcome[] = ["unreachable", "server_error", "unreachable", "server_error", "rate_limited", "unreachable", "no_token", "server_error"];
    expected.forEach(([failures, when], i) => {
      s = applyAnswer(s, post(words[i], t, { httpStatus: words[i] === "unreachable" ? null : 500 }));
      const [d, hm] = when.split(" ");
      const [h, m] = hm.split(":").map(Number);
      expect(s.posts.failures).toBe(failures);
      expect(s.posts.nextTryAt, `failure ${failures}`).toEqual(at(Number(d), h, m));
      expect(s.posts.lastOutcome).toBe(words[i]);
      t = s.posts.nextTryAt!;
    });
    expect(POSTS_LADDER_MIN).toEqual([15, 30, 60, 120, 240, 360]);
  });

  it("posts: ok after the ladder -> 0, null, `ok`, last_ok_at", () => {
    const s = apply(emptyState(), post("unreachable"), post("server_error", at(10, 9, 25)), readable(at(10, 9, 55)));
    expect(s.posts).toMatchObject({ failures: 0, nextTryAt: null, lastOutcome: "ok" });
    expect(s.lastOkAt).toEqual(at(10, 9, 55));
  });

  it("posts: 429 with a reset time 100 min away -> next 10:50 (later than the 15 min step); 5 min away or none -> 09:25", () => {
    const later = apply(emptyState(), post("rate_limited", NOW, { httpStatus: 429, resetAt: at(10, 10, 50) }));
    expect(later.posts).toMatchObject({ failures: 1, nextTryAt: at(10, 10, 50), lastOutcome: "rate_limited" });
    for (const resetAt of [at(10, 9, 15), null, undefined]) {
      const s = apply(emptyState(), post("rate_limited", NOW, { httpStatus: 429, resetAt }));
      expect(s.posts.nextTryAt, String(resetAt)).toEqual(at(10, 9, 25));
    }
  });

  it("posts: no_token -> the ladder (1, 09:25)", () => {
    expect(apply(emptyState(), post("no_token", NOW, { httpStatus: null })).posts).toMatchObject({ failures: 1, nextTryAt: at(10, 9, 25), lastOutcome: "no_token" });
  });

  it("followers: failure 1 at d20 00:00 -> 1, d20 01:00; failure 2 at 01:00 -> 2, d20 06:00; failure 3 at 06:00 -> 0, d21 00:00 (the day's three calls are spent)", () => {
    const d20 = (h: number, m = 0) => at(20, h, m);
    let s = applyAnswer(emptyState(), fol("server_error", d20(0), { httpStatus: 500, previousCallAt: null }));
    expect(s.followers).toMatchObject({ failures: 1, nextTryAt: d20(1) });
    s = applyAnswer(s, fol("server_error", d20(1), { httpStatus: 500, previousCallAt: d20(0) }));
    expect(s.followers).toMatchObject({ failures: 2, nextTryAt: d20(6) });
    s = applyAnswer(s, fol("rate_limited", d20(6), { httpStatus: 429, previousCallAt: d20(1) }));
    expect(s.followers).toMatchObject({ failures: 0, nextTryAt: at(21, 0), lastOutcome: "rate_limited" });
    expect(FOLLOWERS_LADDER_MIN).toEqual([60, 300]);
  });

  it("followers: a failure at d21 00:00 -> 1, d21 01:00, then ok -> 0, null", () => {
    let s = applyAnswer(emptyState(), fol("server_error", at(21, 0), { httpStatus: 500, previousCallAt: at(20, 6) }));
    expect(s.followers).toMatchObject({ failures: 1, nextTryAt: at(21, 1) });
    s = applyAnswer(s, fol("ok", at(21, 1), { previousCallAt: at(21, 0) }));
    expect(s.followers).toMatchObject({ failures: 0, nextTryAt: null, lastOutcome: "ok" });
  });

  it("[S-279 J1] followers: 20:00 and 21:00 fail, the next call at 02:00 of the NEXT UTC day fails -> the count restarts: 1 (not 3), next 03:00", () => {
    let s = applyAnswer(emptyState(), fol("server_error", at(20, 20), { httpStatus: 500, previousCallAt: null }));
    expect(s.followers).toMatchObject({ failures: 1, nextTryAt: at(20, 21) });
    s = applyAnswer(s, fol("server_error", at(20, 21), { httpStatus: 500, previousCallAt: at(20, 20) }));
    expect(s.followers).toMatchObject({ failures: 2, nextTryAt: at(21, 2) });
    s = applyAnswer(s, fol("server_error", at(21, 2), { httpStatus: 500, previousCallAt: at(20, 21) }));
    expect(s.followers).toMatchObject({ failures: 1, nextTryAt: at(21, 3) });
    s = applyAnswer(s, fol("ok", at(21, 3), { previousCallAt: at(21, 2) }));
    expect(s.followers).toMatchObject({ failures: 0, nextTryAt: null });
  });

  it("[S-279 J1] mutant guard: WITHOUT the restart the same walk would write M(now) on the third failure (the rev 3 text)", () => {
    // the same events with previousCallAt left out (null): the count is carried over midnight, so failure 3 spends the day and writes d22 00:00
    let s = applyAnswer(emptyState(), fol("server_error", at(20, 20), { httpStatus: 500 }));
    s = applyAnswer(s, fol("server_error", at(20, 21), { httpStatus: 500 }));
    s = applyAnswer(s, fol("server_error", at(21, 2), { httpStatus: 500 }));
    expect(s.followers).toMatchObject({ failures: 0, nextTryAt: at(22, 0) });
  });

  it("the restart is for followers only: the posts ladder keeps its count across midnight", () => {
    let s = applyAnswer(emptyState(), post("server_error", at(20, 23, 50), { httpStatus: 500, previousCallAt: at(20, 23, 0) }));
    s = applyAnswer(s, post("server_error", at(21, 0, 5), { httpStatus: 500, previousCallAt: at(20, 23, 50) }));
    expect(s.posts).toMatchObject({ failures: 2, nextTryAt: at(21, 0, 35) });
  });

  it("`rejected` after 1 transient failure -> failures 1 (unchanged), next d11 00:00 (one call a day), for posts and for followers", () => {
    for (const k of ["posts", "followers"] as const) {
      const s = apply(emptyState(), { kind: k, outcome: "unreachable", now: NOW, httpStatus: null }, { kind: k, outcome: "rejected", now: NOW, httpStatus: 403 });
      expect(s[k], k).toMatchObject({ failures: 1, nextTryAt: at(11, 0), lastOutcome: "rejected" });
    }
  });

  it.each(["account_deactivated", "account_not_found", "account_suspended"] as const)("followers: %s -> failures 0, next d11 00:00, and nothing else moves", (o) => {
    const s = apply(emptyState(), fol(o, NOW, { httpStatus: 400 }));
    expect(s.followers).toMatchObject({ failures: 0, nextTryAt: at(11, 0), lastOutcome: o, unreadableStreak: 0, unreadableVersion: null });
    expect(s.posts).toEqual(emptyKindState());
    expect(s.lastOkAt).toBeNull();
  });

  it("posts: whole-call unreadable #1 -> failures 0, next 09:25 (a fixed look, not the ladder), streak 1", () => {
    const s = apply(emptyState(), post("unreadable"));
    expect(s.posts).toMatchObject({ failures: 0, nextTryAt: at(10, 9, 25), lastOutcome: "unreadable", unreadableStreak: 1, unreadableVersion: null, unreadableRetryAt: null });
  });

  it("posts: unreadable #2 at 09:25 arms the stop: streak 2, version, retry_at = d11 09:25, next null", () => {
    const s = apply(emptyState(), post("unreadable"), post("unreadable", at(10, 9, 25)));
    expect(s.posts).toMatchObject({ failures: 0, nextTryAt: null, unreadableStreak: 2, unreadableVersion: READER_VERSION, unreadableRetryAt: at(11, 9, 25) });
    expect(stopHolds(s.posts)).toBe(true);
  });

  const armed = () => apply(emptyState(), post("unreadable"), post("unreadable", at(10, 9, 25)));

  it("posts: the RETRY (24 h later) unreadable again -> streak 3, retry_at null: the stop has no date any more", () => {
    const s = applyAnswer(armed(), post("unreadable", at(11, 9, 25), { callType: "retry" }));
    expect(s.posts).toMatchObject({ unreadableStreak: 3, unreadableVersion: READER_VERSION, unreadableRetryAt: null, nextTryAt: null });
  });

  it("[S-279 J3] posts: a PROBE unreadable BEFORE the retry -> streak 3, version kept, retry_at left exactly as it was", () => {
    const s = applyAnswer(armed(), post("unreadable", at(11, 0, 15), { callType: "probe" }));
    expect(s.posts).toMatchObject({ unreadableStreak: 3, unreadableVersion: READER_VERSION, unreadableRetryAt: at(11, 9, 25) });
  });

  it("[S-279 J3] a probe after the retry was spent changes nothing about the date (still null); a later probe: streak 4, the stop stays", () => {
    let s = applyAnswer(armed(), post("unreadable", at(11, 9, 25), { callType: "retry" }));
    s = applyAnswer(s, post("unreadable", at(12, 0, 15), { callType: "probe" }));
    expect(s.posts).toMatchObject({ unreadableStreak: 4, unreadableRetryAt: null, unreadableVersion: READER_VERSION, lastOutcome: "unreadable" });
  });

  it("posts: an answer that left every asked post out is `ok`: failures 0, next null, last_ok_at NOT moved, streak and stop untouched", () => {
    let s = applyAnswer(armed(), post("unreadable", at(11, 9, 25), { callType: "retry" }));
    s = applyAnswer(s, post("unreadable", at(12, 0, 15), { callType: "probe" }));
    const before = JSON.stringify(s.posts);
    const after = applyAnswer(s, post("ok", at(13, 0, 15), { returned: 0, read: 0, callType: "probe" }));
    expect(after.posts).toMatchObject({ failures: 0, nextTryAt: null, lastOutcome: "ok", unreadableStreak: 4, unreadableVersion: READER_VERSION, unreadableRetryAt: null });
    expect(after.lastOkAt).toBeNull();
    expect(JSON.stringify({ ...after.posts, lastOutcome: s.posts.lastOutcome })).toBe(before);
  });

  it("posts: a readable probe CLEARS the stop: streak 0, version null, retry_at null, last_ok_at set", () => {
    const s = applyAnswer(armed(), readable(at(11, 0, 15), { callType: "probe" }));
    expect(s.posts).toMatchObject({ failures: 0, nextTryAt: null, lastOutcome: "ok", unreadableStreak: 0, unreadableVersion: null, unreadableRetryAt: null });
    expect(s.lastOkAt).toEqual(at(11, 0, 15));
    expect(stopHolds(s.posts)).toBe(false);
  });

  it("only an answer of the SAME kind resets a stop or a streak (S-254 G1): a readable follower answer leaves the posts stop alone, and the reverse", () => {
    const s1 = applyAnswer(armed(), fol("ok", at(11, 0, 5)));
    expect(s1.posts).toEqual(armed().posts);
    expect(s1.followers).toMatchObject({ lastOutcome: "ok", unreadableStreak: 0 });
    const f = apply(emptyState(), fol("unreadable"), fol("unreadable", at(10, 9, 25)));
    expect(f.followers.unreadableVersion).toBe(READER_VERSION);
    const s2 = applyAnswer(f, readable(at(11, 0, 5)));
    expect(s2.followers).toEqual(f.followers);
    expect(s2.posts.lastOutcome).toBe("ok");
  });

  it("a stop armed under another READER_VERSION no longer holds: the next unreadable starts a new chain (streak 1, the 15-minute look)", () => {
    const old: ConnectionState = { ...armed(), posts: { ...armed().posts, unreadableVersion: READER_VERSION - 1 } }; // armed under ANOTHER version than the running code
    expect(stopHolds(old.posts)).toBe(false);
    const s = applyAnswer(old, post("unreadable", at(20, 9, 0)));
    expect(s.posts).toMatchObject({ unreadableStreak: 1, unreadableVersion: null, unreadableRetryAt: null, nextTryAt: at(20, 9, 15) });
  });

  it("login_rejected: failures unchanged, next null, stop_reason + the connection row's updated_at; the chain counters are Part 2's", () => {
    const row = at(5, 12, 0);
    const s = apply(emptyState(), post("unreachable"), { kind: "posts", outcome: "login_rejected", now: NOW, httpStatus: 401, connectionUpdatedAt: row });
    expect(s).toMatchObject({ stopReason: "login_rejected", stopConnectionUpdatedAt: row, stopRetryAt: null });
    expect(s.posts).toMatchObject({ failures: 1, nextTryAt: null, lastOutcome: "login_rejected" });
  });

  describe("credits_empty (X only; the pure rule is here, Part 2 feeds it)", () => {
    const ce = (now: Date): Answer => ({ kind: "posts", outcome: "credits_empty", now, httpStatus: 402 });
    it("402 at 09:10 -> stop_reason, stop_retry_at d10 15:10; the try at 15:10 answers 402 again -> 21:10", () => {
      let s = applyAnswer(emptyState(), ce(NOW));
      expect(s).toMatchObject({ stopReason: "credits_empty", stopRetryAt: at(10, 15, 10) });
      expect(s.posts).toMatchObject({ failures: 0, nextTryAt: null, lastOutcome: "credits_empty" });
      s = applyAnswer(s, ce(at(10, 15, 10)));
      expect(s).toMatchObject({ stopReason: "credits_empty", stopRetryAt: at(10, 21, 10) });
    });
    it("the try at 21:10 TIMES OUT: the ladder moves (1, 21:25) but the stop STAYS and the next try is d11 03:10", () => {
      const s = apply(emptyState(), ce(NOW), ce(at(10, 15, 10)), post("unreachable", at(10, 21, 10)));
      expect(s.posts).toMatchObject({ failures: 1, nextTryAt: at(10, 21, 25), lastOutcome: "unreachable" });
      expect(s).toMatchObject({ stopReason: "credits_empty", stopRetryAt: at(11, 3, 10) });
    });
    it.each([
      ["an ok", () => readable(at(11, 3, 10)), 200],
      ["a 5xx", () => post("server_error", at(11, 3, 10), { httpStatus: 503 }), 503],
      ["a 403", () => post("rejected", at(11, 3, 10), { httpStatus: 403 }), 403],
    ])("%s clears the stop (any HTTP answer that is not 402)", (_n, answer) => {
      const s = apply(emptyState(), ce(NOW), answer());
      expect(s.stopReason).toBeNull();
      expect(s.stopRetryAt).toBeNull();
    });
    it("[S-284 L2] credits_empty holds, then the call ends login_rejected (401): the NEW stop wins, it is not erased by the 'not 402 clears credits_empty' rule", () => {
      const rowChange = at(10, 15, 9);
      const lr = (kind: "posts" | "followers"): Answer => ({ kind, outcome: "login_rejected", now: at(10, 15, 10), httpStatus: 401, connectionUpdatedAt: rowChange });
      for (const kind of ["posts", "followers"] as const) {
        const s = apply(emptyState(), ce(NOW), lr(kind));
        expect(s, kind).toMatchObject({ stopReason: "login_rejected", stopRetryAt: null, stopConnectionUpdatedAt: rowChange });
        expect(s[kind]).toMatchObject({ lastOutcome: "login_rejected", nextTryAt: null });
      }
      // and it clears only the way login_rejected clears (5.3a): nothing in this function lifts it by itself
      const s = apply(emptyState(), ce(NOW), lr("posts"), post("server_error", at(10, 21, 10), { httpStatus: 503 }));
      expect(s.stopReason).toBe("login_rejected");
    });
    it("a timeout and a reset do NOT clear it", () => {
      for (const o of ["unreachable"] as const) {
        const s = apply(emptyState(), ce(NOW), post(o, at(10, 15, 10), { httpStatus: null }));
        expect(s.stopReason).toBe("credits_empty");
        expect(s.stopRetryAt).toEqual(at(10, 21, 10));
      }
    });
  });

  it("`login_ended` and `reserved` are derived / in flight: a call never writes them", () => {
    expect(() => applyAnswer(emptyState(), post("login_ended"))).toThrow(/derived/);
    expect(() => applyAnswer(emptyState(), post("reserved"))).toThrow(/derived/);
  });

  it("does not change the state it is given (a pure function)", () => {
    const s = emptyState();
    const copy = JSON.stringify(s);
    applyAnswer(s, post("unreadable"));
    applyAnswer(s, fol("server_error"));
    expect(JSON.stringify(s)).toBe(copy);
  });
});

describe("test 30: the generated check over the closed outcome list (4.1)", () => {
  it("every outcome has a handling; a handled outcome writes `last_outcome` and the date its row says; the others are named derived", () => {
    expect(Object.keys(OUTCOME_HANDLING).sort()).toEqual([...READ_OUTCOMES].sort());
    for (const o of READ_OUTCOMES) {
      const h = OUTCOME_HANDLING[o];
      if (h === "derived") {
        expect(["login_ended", "reserved"]).toContain(o);
        continue;
      }
      const s = applyAnswer(emptyState(), post(o, NOW, { httpStatus: o === "credits_empty" ? 402 : 400, returned: 1, read: 1 }));
      expect(s.posts.lastOutcome, o).toBe(o);
      if (h === "ladder") expect(s.posts.nextTryAt, o).not.toBeNull();
      if (h === "next_midnight") expect(s.posts.nextTryAt, o).toEqual(nextUtcMidnight(NOW));
      if (h === "ok") expect(s.posts.nextTryAt, o).toBeNull();
      if (h === "stop") expect(s.stopReason, o).not.toBeNull();
    }
  });
});

describe("tests 14 and 30: three simulated days per path (a call counter, with the states of 5.3b)", () => {
  /** a day of 96 ticks: the kind is asked whenever `nextTryAt` has passed and (followers) it has no snapshot today; every answer is `outcome` */
  function days(kind: "posts" | "followers", outcome: ReadOutcome, nDays: number, status = 403) {
    let s = emptyState();
    let calls = 0;
    const perDay: number[] = [];
    let prev: Date | null = null;
    for (let d = 0; d < nDays; d++) {
      let today = 0;
      for (let q = 0; q < 96; q++) {
        const now = new Date(Date.UTC(2026, 11, 10 + d, 0, q * 15));
        const ks = s[kind];
        if (ks.nextTryAt && ks.nextTryAt.getTime() > now.getTime()) continue;
        calls += 1;
        today += 1;
        s = applyAnswer(s, { kind, outcome, now, httpStatus: status, previousCallAt: prev });
        prev = now;
      }
      perDay.push(today);
    }
    return { calls, perDay, s };
  }

  it("X posts answer 403 for 3 days: 1 posts call a day", () => {
    const r = days("posts", "rejected", 3, 403);
    expect(r.perDay).toEqual([1, 1, 1]);
    expect(r.s.posts.failures).toBe(0);
  });
  it("followers answer 403 for 3 days: 1 call a day", () => {
    expect(days("followers", "rejected", 3, 403).perDay).toEqual([1, 1, 1]);
  });
  it("a Bluesky account state (deactivated / suspended / not found) for 3 days: 1 profile read a day", () => {
    for (const o of ["account_deactivated", "account_suspended", "account_not_found"] as const) expect(days("followers", o, 3, 400).perDay, o).toEqual([1, 1, 1]);
  });
  it("a follower outage all day: at most 3 calls a day (00:00, 01:00, 06:00)", () => {
    const r = days("followers", "server_error", 3, 503);
    expect(r.perDay).toEqual([3, 3, 3]);
  });
});

describe("reserveCall: the retry is spent by the CALL (5.3a step 4)", () => {
  const armed = apply(emptyState(), post("unreadable"), post("unreadable", at(10, 9, 25)));
  it("a retry call clears retry_at at reserve time, whatever the answer is; a normal call and a probe do not", () => {
    expect(reserveCall(armed, "posts", "retry").posts.unreadableRetryAt).toBeNull();
    expect(reserveCall(armed, "posts", "retry").posts.unreadableVersion).toBe(READER_VERSION);
    expect(reserveCall(armed, "posts", "probe")).toBe(armed);
    expect(reserveCall(armed, "posts", "normal")).toBe(armed);
    expect(kindOf(reserveCall(armed, "followers", "retry"), "followers")).toEqual(emptyKindState());
  });

  // [S-292 N2] the worker contract (S-291 report 4a) says the FOLLOWER retry is spent at reservation too. Mutant N5 (`reserveCall` leaves the follower
  // retry alone) survived the full suite: nothing armed the follower kind and then reserved. Here it is armed, reserved, and the answer is a timeout.
  describe("[S-292 N2] the FOLLOWER retry is spent at reservation", () => {
    const armedF = apply(emptyState(), fol("unreadable"), fol("unreadable", at(10, 9, 25)));
    it("armed followers state: the stop and its retry date are there", () => {
      expect(armedF.followers).toMatchObject({ unreadableVersion: READER_VERSION, unreadableRetryAt: at(11, 9, 25) });
    });
    it("reserveCall(.., followers, retry) clears the FOLLOWER retry date at once, keeps the stop, and leaves the posts kind alone", () => {
      const r = reserveCall(armedF, "followers", "retry");
      expect(r.followers.unreadableRetryAt).toBeNull();
      expect(r.followers.unreadableVersion).toBe(READER_VERSION);
      expect(r.posts).toEqual(armedF.posts);
    });
    it("[S-292 N1] a transient answer (timeout, 5xx, 429) or a next-midnight answer (403, an account state) on THE follower retry RE-ARMS it for 24 h later", () => {
      for (const o of ["unreachable", "server_error", "rate_limited", "no_token", "rejected", "account_not_found"] as ReadOutcome[]) {
        const reserved = reserveCall(armedF, "followers", "retry");
        const s = applyAnswer(reserved, fol(o, at(11, 9, 25), { callType: "retry", httpStatus: o === "unreachable" ? null : 429 }));
        expect(s.followers.unreadableRetryAt, o).toEqual(at(12, 9, 25));
        expect(s.followers.unreadableVersion, o).toBe(READER_VERSION);
      }
    });
    it("[S-292 N1] only on the RETRY: a normal follower call (no stop) never writes a retry date, and the POSTS kind does not re-arm (its daily probe is its way back)", () => {
      expect(applyAnswer(emptyState(), fol("unreachable")).followers.unreadableRetryAt).toBeNull();
      const postsArmed = apply(emptyState(), post("unreadable"), post("unreadable", at(10, 9, 25)));
      const retried = applyAnswer(reserveCall(postsArmed, "posts", "retry"), post("unreachable", at(11, 9, 25), { callType: "retry" }));
      expect(retried.posts.unreadableRetryAt).toBeNull();
    });
    it("[S-292 N1] an UNREADABLE answer on the retry still spends it for good (the same answer would come again), and an ok clears the stop", () => {
      const reserved = reserveCall(armedF, "followers", "retry");
      expect(applyAnswer(reserved, fol("unreadable", at(11, 9, 25), { callType: "retry" })).followers.unreadableRetryAt).toBeNull();
      const ok = applyAnswer(reserved, fol("ok", at(11, 9, 25), { callType: "retry" }));
      expect(ok.followers).toMatchObject({ unreadableVersion: null, unreadableRetryAt: null, unreadableStreak: 0 });
    });
    it("a crash between the reservation and the answer leaves NO retry: the reserved state is what the next tick reads", () => {
      expect(reserveCall(armedF, "followers", "retry").followers.unreadableRetryAt).toBeNull();
      // a probe or a normal call never spends it, for this kind too
      expect(reserveCall(armedF, "followers", "normal")).toBe(armedF);
    });
    it("the state right after the reservation (before any answer) holds the stop with NO retry date", () => {
      const reserved = reserveCall(armedF, "followers", "retry");
      // no answer was applied: this is the state a restarted worker reads
      expect(stopHolds(reserved.followers)).toBe(true);
      expect(reserved.followers.unreadableRetryAt).toBeNull();
    });
  });
});
