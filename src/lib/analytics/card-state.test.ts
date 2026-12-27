import { describe, expect, it } from "vitest";
import { LATE_AFTER_MS, OUTCOME_STATE, OUTCOMES_THAT_ARE_STATES, STATE_ORDER, cardState, unreadableNextOf, type CardStateInput } from "./card-state";
import { READER_VERSION } from "./config";
import { emptyState, type ConnectionState } from "./read-state";
import { READ_OUTCOMES, type ReadOutcome } from "./types";
import { STATE_WORDS_COVERED, stateLine } from "./lines";

// S-299 R6 (design 6.1 to 6.3, test 6): ONE state per card, worst first; every outcome of the closed list has a place; no outcome is dropped.
const NOW = new Date("2026-12-24T12:00:00Z");
const H = 3_600_000;
const st = (f: (s: ConnectionState) => void = () => undefined): ConnectionState => {
  const s = emptyState();
  s.lastOkAt = new Date(NOW.getTime() - H);
  f(s);
  return s;
};
const input = (o: Partial<CardStateInput> = {}): CardStateInput => ({
  platform: "bluesky", connectionStatus: "active", state: st(), decisive: "ok", rejectedStatus: null, now: NOW, hasAnyNumber: true, capReached: false, notRead: false, ...o,
});
const soon = new Date(NOW.getTime() + 2 * H);

describe("every outcome of the closed list has a place in the table (test 6)", () => {
  it("OUTCOME_STATE covers exactly READ_OUTCOMES, and every state word has a sentence", () => {
    expect(Object.keys(OUTCOME_STATE).sort()).toEqual([...READ_OUTCOMES].sort());
    for (const w of STATE_ORDER) expect(STATE_WORDS_COVERED).toContain(w);
    for (const w of STATE_WORDS_COVERED) expect(STATE_ORDER as readonly string[]).toContain(w === "not_read" ? "ok" : w);
  });

  it("each outcome that is a state, arriving as the posts kind's last answer on an active connection, shows ITS word (or the connection-level word it belongs to)", () => {
    const connLevel = new Set<ReadOutcome>(["login_ended", "login_rejected", "credits_empty", "account_not_found", "account_deactivated", "account_suspended"]);
    for (const o of OUTCOMES_THAT_ARE_STATES) {
      if (connLevel.has(o)) continue; // they come from the connection row or from the decisive profile answer, tested below
      const c = cardState(input({ state: st((s) => { s.posts.lastOutcome = o; s.posts.nextTryAt = soon; }) }));
      expect(c.word, o).toBe(OUTCOME_STATE[o]);
      expect(stateLine(c, { name: "Bluesky", timeZone: "UTC", now: NOW, monthResetAt: new Date("2027-01-01T00:00:00Z") }).line, o).toBeTruthy();
    }
  });

  it("the connection-level words come from the connection row and the stop, not from a kind's last answer", () => {
    expect(cardState(input({ connectionStatus: "expired" })).word).toBe("login_ended");
    expect(cardState(input({ state: st((s) => { s.stopReason = "login_rejected"; }) })).word).toBe("login_rejected");
    const credits = cardState(input({ state: st((s) => { s.stopReason = "credits_empty"; s.stopRetryAt = soon; }) }));
    expect(credits).toMatchObject({ word: "credits_empty", nextTry: soon });
    for (const d of ["account_not_found", "account_deactivated", "account_suspended"] as const) {
      expect(cardState(input({ decisive: d })).word).toBe(d);
    }
  });

  it("`ok` and `reserved` are never a state: a card with only good answers is ok; an in-flight row never makes a line", () => {
    expect(cardState(input({ state: st((s) => { s.posts.lastOutcome = "ok"; s.followers.lastOutcome = "ok"; }) })).word).toBe("ok");
    expect(OUTCOME_STATE.reserved).toBe("none");
    expect(cardState(input({ state: st((s) => { s.posts.lastOutcome = "reserved"; }) })).word).toBe("ok");
  });
});

describe("worst first, one line per card (6.3)", () => {
  it("the order in the design", () => {
    expect([...STATE_ORDER]).toEqual(["login_ended", "login_rejected", "credits_empty", "unreadable", "rejected", "account_suspended", "account_deactivated", "account_not_found", "cap_month", "rate_limited", "server_error", "unreachable", "no_token", "late", "no_first_read", "ok"]);
  });

  it("each word beats every word below it (all pairs: both states applied to the SAME card)", () => {
    // every word is a small change to one input; a pair is two changes on one card
    const apply: Record<string, (i: CardStateInput) => void> = {
      login_ended: (i) => { i.connectionStatus = "expired"; },
      login_rejected: (i) => { i.state!.stopReason = "login_rejected"; },
      credits_empty: (i) => { i.state!.stopReason = "credits_empty"; },
      unreadable: (i) => { i.state!.posts.unreadableVersion = READER_VERSION; },
      rejected: (i) => { i.state!.followers.lastOutcome = "rejected"; i.rejectedStatus = 403; },
      account_suspended: (i) => { i.decisive = "account_suspended"; },
      account_deactivated: (i) => { i.decisive = "account_deactivated"; },
      account_not_found: (i) => { i.decisive = "account_not_found"; },
      cap_month: (i) => { i.capReached = true; },
      rate_limited: (i) => { i.state!.posts.lastOutcome = "rate_limited"; },
      server_error: (i) => { i.state!.followers.lastOutcome = "server_error"; },
      unreachable: (i) => { i.state!.posts.lastOutcome = "unreachable"; },
      no_token: (i) => { i.state!.followers.lastOutcome = "no_token"; },
    };
    expect(Object.keys(apply)).toEqual(STATE_ORDER.filter((w) => w !== "late" && w !== "no_first_read" && w !== "ok"));
    const SLOT: Record<string, string> = { login_rejected: "stop", credits_empty: "stop", rejected: "f", server_error: "f", no_token: "f", rate_limited: "p", unreachable: "p", account_suspended: "d", account_deactivated: "d", account_not_found: "d" };
    const words = Object.keys(apply);
    const card = (...ws: string[]) => {
      const i = input();
      for (const w of ws) apply[w](i);
      return cardState(i).word;
    };
    for (let x = 0; x < words.length; x++) {
      expect(card(words[x]), words[x]).toBe(words[x]);
      for (let y = x + 1; y < words.length; y++) {
        if (SLOT[words[x]] && SLOT[words[x]] === SLOT[words[y]]) continue; // one value per place in the state row: two words cannot both be true there
        expect(card(words[x], words[y]), `${words[x]} over ${words[y]}`).toBe(words[x]);
        expect(card(words[y], words[x]), `${words[x]} over ${words[y]} (applied the other way round)`).toBe(words[x]);
      }
    }
  });

  it("the transient words order the same way when they sit on the OTHER kind (rejected > rate_limited > server_error > unreachable > no_token)", () => {
    const order = ["rejected", "rate_limited", "server_error", "unreachable", "no_token"] as const;
    for (let x = 0; x < order.length; x++) {
      for (let y = x + 1; y < order.length; y++) {
        const i = input();
        i.state!.posts.lastOutcome = order[y];
        i.state!.followers.lastOutcome = order[x];
        const j = input();
        j.state!.posts.lastOutcome = order[x];
        j.state!.followers.lastOutcome = order[y];
        expect(cardState(i).word, `${order[x]} over ${order[y]}`).toBe(order[x]);
        expect(cardState(j).word, `${order[x]} over ${order[y]} (swapped kinds)`).toBe(order[x]);
      }
    }
  });

  it("an `unreadable` stop ranks above a month cap: a cap reached through repeated unreadable answers does not hide the cause (F4)", () => {
    const c = cardState(input({ capReached: true, state: st((s) => { s.posts.unreadableVersion = READER_VERSION; }) }));
    expect(c.word).toBe("unreadable");
  });

  it("a stop of an OLD reader version does not hold: no `unreadable` line after the reader was updated (5.3a step 4)", () => {
    const c = cardState(input({ state: st((s) => { s.posts.unreadableVersion = READER_VERSION - 1; }) }));
    expect(c.word).toBe("ok");
  });

  it("the unreadable line names the kind(s): both kinds when both are stopped", () => {
    const both = cardState(input({ state: st((s) => { s.posts.unreadableVersion = READER_VERSION; s.followers.unreadableVersion = READER_VERSION; }) }));
    expect(both).toMatchObject({ word: "unreadable", kinds: ["posts", "followers"] });
    const one = cardState(input({ state: st((s) => { s.followers.unreadableVersion = READER_VERSION; }) }));
    expect(one.kinds).toEqual(["followers"]);
  });
});

describe("late, first read and the time a line names", () => {
  it("`late` only after 26 hours since the last good read, on an otherwise quiet card", () => {
    const at = (ms: number) => cardState(input({ state: st((s) => { s.lastOkAt = new Date(NOW.getTime() - ms); }) }));
    expect(LATE_AFTER_MS).toBe(26 * H); // written out: the design's number, not the constant compared with itself
    expect(at(25 * H).word).toBe("ok");
    expect(at(27 * H).word).toBe("late");
    expect(at(LATE_AFTER_MS).word).toBe("ok");
    expect(at(LATE_AFTER_MS + 1000)).toMatchObject({ word: "late" });
    expect(at(LATE_AFTER_MS + 1000).lastOkAt).toEqual(new Date(NOW.getTime() - LATE_AFTER_MS - 1000));
  });

  it("no number and no good read ever: `no_first_read`, not ok; a card with a number is never `no_first_read`", () => {
    expect(cardState(input({ state: null, hasAnyNumber: false })).word).toBe("no_first_read");
    expect(cardState(input({ state: st((s) => { s.lastOkAt = null; }), hasAnyNumber: false })).word).toBe("no_first_read");
    expect(cardState(input({ state: null, hasAnyNumber: true })).word).toBe("ok");
  });

  it("a time that is already past is never named (the line says 'at its next round' instead)", () => {
    const past = new Date(NOW.getTime() - H);
    expect(cardState(input({ state: st((s) => { s.posts.lastOutcome = "unreachable"; s.posts.nextTryAt = past; }) })).nextTry).toBeNull();
    expect(cardState(input({ state: st((s) => { s.posts.lastOutcome = "unreachable"; s.posts.nextTryAt = soon; }) })).nextTry).toEqual(soon);
  });

  it("a platform this version does not read at all: `not_read`, whatever else is true; the rejected status number rides along only on `rejected`", () => {
    expect(cardState(input({ platform: "x", notRead: true, connectionStatus: "expired" })).word).toBe("not_read");
    expect(cardState(input({ state: st((s) => { s.posts.lastOutcome = "rejected"; }), rejectedStatus: 403 })).httpStatus).toBe(403);
    expect(cardState(input({ state: st((s) => { s.posts.lastOutcome = "server_error"; }), rejectedStatus: 403 })).httpStatus).toBeNull();
  });

  it("a later failed read does not hide an account answer (the decisive answer is from the ledger, not the last outcome)", () => {
    const c = cardState(input({ decisive: "account_deactivated", state: st((s) => { s.followers.lastOutcome = "unreachable"; s.followers.nextTryAt = soon; }) }));
    expect(c.word).toBe("account_deactivated");
  });
});

// ---- [S-305 L1, S-309 L1] which sentence the unreadable-post note gets: read from the state row and `now`, nothing else ----
describe("[S-309 L1] unreadableNextOf: one kind's own stop and the clock decide what the note may promise", () => {
  const H2 = 3_600_000;
  const armed = (retry: Date | null, version: number | null = READER_VERSION, kind: "posts" | "followers" = "posts"): ConnectionState => st((s) => { s[kind].unreadableVersion = version; s[kind].unreadableRetryAt = retry; });
  const future = new Date(NOW.getTime() + 20 * H2);
  it("no state row, or no stop armed: the rule", () => {
    expect(unreadableNextOf(null, NOW)).toEqual({ kind: "rule" });
    expect(unreadableNextOf(st(), NOW)).toEqual({ kind: "rule" });
  });
  it("a stop of THIS reader version, its retry set and still in the future: `retry`, with the time", () => {
    expect(unreadableNextOf(armed(future), NOW)).toEqual({ kind: "retry", at: future });
  });
  it("[S-309 L1] the retry's time has PASSED (the worker only runs it when a post is due): `retry_due`, not 'tomorrow'; the instant itself counts as passed", () => {
    expect(unreadableNextOf(armed(new Date(NOW.getTime() - 1)), NOW)).toEqual({ kind: "retry_due" });
    expect(unreadableNextOf(armed(NOW), NOW)).toEqual({ kind: "retry_due" });
    expect(unreadableNextOf(armed(new Date(NOW.getTime() - 3 * 24 * H2)), NOW)).toEqual({ kind: "retry_due" });
    expect(unreadableNextOf(armed(new Date(NOW.getTime() + 1)), NOW)).toEqual({ kind: "retry", at: new Date(NOW.getTime() + 1) });
  });
  it("the retry spent: `probe`", () => {
    expect(unreadableNextOf(armed(null), NOW)).toEqual({ kind: "probe" });
  });
  it("a stop armed by an OLD reader version no longer holds: the rule, whether or not it has a retry", () => {
    expect(unreadableNextOf(armed(future, READER_VERSION + 1), NOW)).toEqual({ kind: "rule" });
    expect(unreadableNextOf(armed(null, READER_VERSION + 1), NOW)).toEqual({ kind: "rule" });
  });
  it("by default only the POSTS kind counts: a follower stop says nothing about posts; ask for the followers kind and the posts stop says nothing", () => {
    const f = armed(future, READER_VERSION, "followers");
    expect(unreadableNextOf(f, NOW)).toEqual({ kind: "rule" });
    expect(unreadableNextOf(f, NOW, "followers")).toEqual({ kind: "retry", at: future });
    expect(unreadableNextOf(armed(null, READER_VERSION, "followers"), NOW, "followers")).toEqual({ kind: "probe" });
    expect(unreadableNextOf(armed(future), NOW, "followers")).toEqual({ kind: "rule" });
  });
});
