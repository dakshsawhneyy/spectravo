import { describe, expect, it } from "vitest";
import { READER_VERSION } from "./config";
import {
  BLUESKY_POSTS_PER_TICK,
  decisiveAccountState,
  dueSlotOf,
  gateConnection,
  gateFollowers,
  gatePosts,
  newestPassedSlot,
  planPostReads,
  slotIsClosed,
  type DueRead,
  type LedgerRow,
  type PlanPost,
} from "./read-plan";
import { emptyKindState, type KindState } from "./read-state";

// S-283 R3: what is due and what may be called (design 5.2, 5.3 step 1, 5.3a steps 4 and 5; tests 4, 14, 28 (the gate part), 27(d)-(f); K21, K22; rev 3.1 J2).

const H = 3_600_000;
const D = 24 * H;
const T0 = new Date(Date.UTC(2026, 10, 1, 12, 0)); // a post published on 1 Nov 12:00 UTC
const plus = (ms: number, from = T0) => new Date(from.getTime() + ms);
const mk = (id: string, published: Date, snapshots: PlanPost["snapshots"] = [], address: string | null = `at://did:plc:abcdefghijklmnopqrstuvwx/app.bsky.feed.post/${id}`): PlanPost => ({
  variantId: id,
  publishedAt: published,
  address,
  snapshots,
});
const ok = () => true;

describe("due slots (5.2)", () => {
  it("d1 is due 24 h after the post, d7 after 7 days, d28 after 28 days; nothing before 24 h", () => {
    const p = mk("a", T0);
    expect(dueSlotOf(p, plus(D - 1))).toBeNull();
    expect(dueSlotOf(p, plus(D))).toBe("d1");
    expect(dueSlotOf(p, plus(7 * D - 1))).toBe("d1");
    expect(dueSlotOf(p, plus(7 * D))).toBe("d7");
    expect(dueSlotOf(p, plus(28 * D - 1))).toBe("d7");
    expect(dueSlotOf(p, plus(28 * D))).toBe("d28");
    expect(newestPassedSlot(T0, plus(D - 1))).toBeNull();
  });

  it("LATE-SLOT RULE: a post the job first sees at 40 days with nothing read is read ONCE, as d28; the older slots are skipped by derivation (nothing stored)", () => {
    const p = mk("late", T0);
    expect(dueSlotOf(p, plus(40 * D))).toBe("d28");
    const done = mk("late", T0, [{ slot: "d28", status: "read", readAt: plus(40 * D) }]);
    expect(dueSlotOf(done, plus(40 * D + H))).toBeNull();
    expect(dueSlotOf(done, plus(100 * D))).toBeNull();
  });

  it("d1 read -> nothing until d7 passes; d1 and d7 read -> nothing until d28; d28 read -> never again", () => {
    const read = (slot: "d1" | "d7" | "d28", at: number) => ({ slot, status: "read" as const, readAt: plus(at) });
    expect(dueSlotOf(mk("a", T0, [read("d1", D)]), plus(3 * D))).toBeNull();
    expect(dueSlotOf(mk("a", T0, [read("d1", D)]), plus(7 * D))).toBe("d7");
    expect(dueSlotOf(mk("a", T0, [read("d1", D), read("d7", 7 * D)]), plus(20 * D))).toBeNull();
    expect(dueSlotOf(mk("a", T0, [read("d1", D), read("d7", 7 * D)]), plus(28 * D))).toBe("d28");
    expect(dueSlotOf(mk("a", T0, [read("d1", D), read("d7", 7 * D), read("d28", 28 * D)]), plus(170 * D))).toBeNull();
  });

  it("a read of a LATER slot settles an earlier one (an older slot is never due after a newer read)", () => {
    expect(dueSlotOf(mk("a", T0, [{ slot: "d7", status: "read", readAt: plus(7 * D) }]), plus(7 * D + H))).toBeNull();
  });

  it("posts older than 180 days are ignored (exactly 180 days still counts)", () => {
    expect(dueSlotOf(mk("a", T0), plus(180 * D))).toBe("d28");
    expect(dueSlotOf(mk("a", T0), plus(180 * D + 1))).toBeNull();
  });

  describe("a slot that got not_returned / unreadable (4.2)", () => {
    for (const status of ["not_returned", "unreadable"] as const) {
      it(`${status}: not due again for 24 h, due at 24 h, CLOSED by the second row`, () => {
        const first = { slot: "d1" as const, status, readAt: plus(D + 2 * H) };
        const p1 = mk("a", T0, [first]);
        expect(dueSlotOf(p1, plus(D + 2 * H + 1))).toBeNull();
        expect(dueSlotOf(p1, plus(D + 2 * H + D - 1))).toBeNull();
        expect(dueSlotOf(p1, plus(D + 2 * H + D))).toBe("d1");
        const closed = mk("a", T0, [first, { slot: "d1", status, readAt: plus(2 * D + 2 * H) }]);
        expect(slotIsClosed(closed.snapshots, "d1")).toBe(true);
        expect(dueSlotOf(closed, plus(5 * D))).toBeNull();
        // and a later slot opens when its time comes (the closed slot never blocks the next one)
        expect(dueSlotOf(closed, plus(7 * D))).toBe("d7");
      });
    }
    it("a `read` closes the slot at once, even with failures before it", () => {
      const s = [{ slot: "d1" as const, status: "unreadable" as const, readAt: plus(D) }, { slot: "d1" as const, status: "read" as const, readAt: plus(2 * D) }];
      expect(slotIsClosed(s, "d1")).toBe(true);
    });
    it("a different slot's rows do not close this one", () => {
      expect(slotIsClosed([{ slot: "d1", status: "unreadable", readAt: T0 }, { slot: "d1", status: "unreadable", readAt: T0 }], "d7")).toBe(false);
    });
  });
});

describe("planPostReads: order, the address check before batching (4, 6.2)", () => {
  it("newest post first (a cap that runs out drops the OLDEST numbers); ties by id", () => {
    const now = plus(30 * D);
    const posts = [mk("old", plus(-5 * D)), mk("new", plus(10 * D)), mk("mid", plus(2 * D)), mk("tie-b", plus(2 * D)), mk("tie-a", plus(2 * D))];
    const { due } = planPostReads(posts, now, ok);
    expect(due.map((d) => d.variantId)).toEqual(["new", "mid", "tie-a", "tie-b", "old"]);
  });

  it("catch-up order: 40 posts the job meets at once come out newest first, each with ITS newest passed slot", () => {
    const now = plus(60 * D);
    const posts = Array.from({ length: 40 }, (_, i) => mk(`p${String(i).padStart(2, "0")}`, plus(i * D)));
    const { due } = planPostReads(posts, now, ok);
    expect(due.map((d) => d.variantId)).toEqual(posts.map((p) => p.variantId).reverse().filter((id) => dueSlotOf(posts.find((p) => p.variantId === id)!, now)));
    for (const d of due) expect(d.slot).toBe(dueSlotOf(posts.find((p) => p.variantId === d.variantId)!, now));
    expect(due.length).toBe(40);
  });

  it("an address that is missing or fails the platform's rule is 'no link to read': listed apart, never due, and the others are untouched", () => {
    const now = plus(3 * D);
    const posts = [mk("good1", T0), mk("nolink", T0, [], null), mk("bad", T0, [], "not-an-address"), mk("good2", plus(1 * H))];
    const { due, noLink } = planPostReads(posts, now, (a) => a.includes("at://"));
    expect(due.map((d) => d.variantId)).toEqual(["good2", "good1"]);
    expect(noLink.map((p) => p.variantId)).toEqual(["bad", "nolink"]); // same time: by id
  });

  it("a post older than 180 days is in neither list, even without a link", () => {
    const { due, noLink } = planPostReads([mk("ancient", plus(-200 * D), [], null), mk("ancient2", plus(-200 * D))], plus(0), ok);
    expect(due).toEqual([]);
    expect(noLink).toEqual([]);
  });

  it("a post that is not due yet is not listed, and a post with a link but nothing due is not 'no link'", () => {
    const { due, noLink } = planPostReads([mk("young", plus(-H))], plus(0), ok);
    expect(due).toEqual([]);
    expect(noLink).toEqual([]);
  });

  it("`fresh` = no unreadable and no not_returned row in ANY slot (the only kind a probe may ask)", () => {
    const now = plus(30 * D);
    const posts = [
      mk("fresh", T0),
      mk("odd", T0, [{ slot: "d1", status: "unreadable", readAt: plus(D) }]),
      mk("gone", T0, [{ slot: "d1", status: "not_returned", readAt: plus(D) }]),
      mk("read-then-new-slot", T0, [{ slot: "d1", status: "read", readAt: plus(D) }]),
    ];
    const byId = Object.fromEntries(planPostReads(posts, now, ok).due.map((d) => [d.variantId, d.fresh]));
    expect(byId).toEqual({ fresh: true, odd: false, gone: false, "read-then-new-slot": true });
  });
});

describe("gatePosts (5.3 step 1, 5.3a steps 4 and 5)", () => {
  const NOW = new Date(Date.UTC(2026, 11, 10, 9, 10));
  const due = (n: number, fresh = true): DueRead[] =>
    Array.from({ length: n }, (_, i) => ({ variantId: `v${i}`, slot: "d1" as const, address: `at://x/${i}`, publishedAt: plus(-i * H, NOW), fresh }));
  const armed = (retryAt: Date | null = null, version = READER_VERSION): KindState => ({ ...emptyKindState(), unreadableStreak: 2, unreadableVersion: version, unreadableRetryAt: retryAt });
  const call = (at: Date, asked: number | null, returned: number | null, outcome: LedgerRow["outcome"] = "ok"): LedgerRow => ({ requestedAt: at, kind: "posts", outcome, asked, returned });
  const gate = (state: KindState, d: DueRead[], today: LedgerRow[] = [], accountSkip = false) => gatePosts({ state, now: NOW, due: d, todayPostsCalls: today, accountSkip });

  it("no stop: reads what is due, newest first, up to one tick's worth (100)", () => {
    const g = gate(emptyKindState(), due(130));
    expect(g).toMatchObject({ run: true, mode: "normal" });
    expect(g.run && g.reads.length).toBe(BLUESKY_POSTS_PER_TICK);
    expect(g.run && g.reads[0].variantId).toBe("v0");
  });

  it("skips: a kind in backoff, nothing due, and a Bluesky account state", () => {
    expect(gate({ ...emptyKindState(), nextTryAt: new Date(NOW.getTime() + 1) }, due(2))).toEqual({ run: false, why: "backoff" });
    expect(gate({ ...emptyKindState(), nextTryAt: NOW }, due(2))).toMatchObject({ run: true }); // exactly due
    expect(gate(emptyKindState(), [])).toEqual({ run: false, why: "nothing_due" });
    expect(gate(emptyKindState(), due(2), [], true)).toEqual({ run: false, why: "account_state" });
  });

  describe("a posts stop holds", () => {
    it("the ONE retry: when its time has come and something is due it asks whatever is due, newest first (not just one)", () => {
      const g = gate(armed(new Date(NOW.getTime() - 1)), due(5));
      expect(g).toMatchObject({ run: true, mode: "retry" });
      expect(g.run && g.reads).toHaveLength(5);
    });
    it("[F: the retry waits] its time has come but NOTHING is due: no call (the retry is kept)", () => {
      expect(gate(armed(new Date(NOW.getTime() - 1)), [])).toEqual({ run: false, why: "nothing_due" });
    });
    it("a probe asks EXACTLY ONE id: the newest FRESH due post, skipping known-odd posts", () => {
      const d = [{ ...due(1, false)[0], variantId: "odd-newest" }, { ...due(1, true)[0], variantId: "fresh-1" }, { ...due(1, true)[0], variantId: "fresh-2" }];
      const g = gate(armed(new Date(NOW.getTime() + D)), d);
      expect(g).toMatchObject({ run: true, mode: "probe" });
      expect(g.run && g.reads.map((r) => r.variantId)).toEqual(["fresh-1"]);
    });
    it("a probe can come BEFORE the 24 h retry; a due retry takes the call before a probe", () => {
      expect(gate(armed(new Date(NOW.getTime() + 5 * H)), due(2))).toMatchObject({ mode: "probe" });
      expect(gate(armed(new Date(NOW.getTime() - 5 * H)), due(2))).toMatchObject({ mode: "retry" });
    });
    it("no retry left (retry_at null) -> probes only", () => {
      expect(gate(armed(null), due(2))).toMatchObject({ run: true, mode: "probe" });
    });
    it("only odd posts due (no fresh one): no call", () => {
      expect(gate(armed(null), due(3, false))).toEqual({ run: false, why: "stop_no_fresh_post" });
    });
    it("(iii) a posts call already requested since 00:00 UTC today uses up the day's probe; one yesterday does not", () => {
      const midnight = new Date(Date.UTC(2026, 11, 10, 0, 0));
      expect(gate(armed(null), due(2), [call(new Date(midnight.getTime() + 1), 5, 5)])).toEqual({ run: false, why: "stop_no_probe_today" });
      expect(gate(armed(null), due(2), [call(new Date(midnight.getTime() + 1), 1, 1, "unreadable")])).toEqual({ run: false, why: "stop_no_probe_today" });
      expect(gate(armed(null), due(2), [call(new Date(midnight.getTime() - 1), 5, 5)])).toMatchObject({ run: true, mode: "probe" });
      expect(gate(armed(null), due(2), [call(midnight, 1, 1)])).toEqual({ run: false, why: "stop_no_probe_today" }); // 00:00 itself is today
    });
    it("[S-279 J2] a probe whose post was LEFT OUT does not use up the day: the next tick probes again, at most 3 such probes a day", () => {
      const left = (m: number) => call(new Date(Date.UTC(2026, 11, 10, 0, m)), 1, 0);
      expect(gate(armed(null), due(2), [left(1)])).toMatchObject({ run: true, mode: "probe" });
      expect(gate(armed(null), due(2), [left(1), left(2)])).toMatchObject({ run: true, mode: "probe" });
      expect(gate(armed(null), due(2), [left(1), left(2), left(3)])).toEqual({ run: false, why: "stop_no_probe_today" });
      // one real call among them closes the day again
      expect(gate(armed(null), due(2), [left(1), call(new Date(Date.UTC(2026, 11, 10, 0, 5)), 1, 1, "unreadable")])).toEqual({ run: false, why: "stop_no_probe_today" });
      // a followers row never counts
      expect(gate(armed(null), due(2), [{ requestedAt: new Date(Date.UTC(2026, 11, 10, 0, 1)), kind: "followers", outcome: "ok", asked: 1, returned: 1 }])).toMatchObject({ run: true, mode: "probe" });
    });
    it("[S-284 L6] only a 1-id call that came back empty is a LEFT-OUT PROBE: a call of 2 or more ids that all came back empty (the retry, a normal call) uses up the day", () => {
      const t = (m: number) => new Date(Date.UTC(2026, 11, 10, 0, m));
      for (const asked of [2, 3, 25, 100]) {
        expect(gate(armed(null), due(2), [call(t(1), asked, 0)]), `asked ${asked}`).toEqual({ run: false, why: "stop_no_probe_today" });
      }
      // an `ok` call with asked null (no count recorded) is not a probe either
      expect(gate(armed(null), due(2), [call(t(1), null, 0)])).toEqual({ run: false, why: "stop_no_probe_today" });
      // the same call of ONE id is a left-out probe and leaves room for the next probe (the J2 rule, unchanged)
      expect(gate(armed(null), due(2), [call(t(1), 1, 0)])).toMatchObject({ run: true, mode: "probe" });
      // a left-out probe AND an empty call of 2 ids: the 2-id call uses up the day
      expect(gate(armed(null), due(2), [call(t(1), 1, 0), call(t(2), 2, 0)])).toEqual({ run: false, why: "stop_no_probe_today" });
    });
    it("(iv) a probe waits for the kind's own next_try_at (a transient failure of a probe goes on the ladder)", () => {
      expect(gate({ ...armed(null), nextTryAt: new Date(NOW.getTime() + 1) }, due(2))).toEqual({ run: false, why: "backoff" });
    });
    it("a stop armed under ANOTHER reader version does not hold: reading goes on as normal", () => {
      expect(gate(armed(null, READER_VERSION - 1), due(2))).toMatchObject({ run: true, mode: "normal" });
    });
  });
});

describe("gateFollowers (5.2): once per UTC day, not while in backoff", () => {
  const NOW = new Date(Date.UTC(2026, 11, 10, 0, 5));
  it("runs when today has no snapshot, never when it has one, never in backoff", () => {
    expect(gateFollowers({ state: emptyKindState(), now: NOW, hasSnapshotToday: false })).toMatchObject({ run: true });
    expect(gateFollowers({ state: emptyKindState(), now: NOW, hasSnapshotToday: true })).toEqual({ run: false, why: "have_today" });
    expect(gateFollowers({ state: { ...emptyKindState(), nextTryAt: new Date(NOW.getTime() + 1) }, now: NOW, hasSnapshotToday: false })).toEqual({ run: false, why: "backoff" });
    expect(gateFollowers({ state: { ...emptyKindState(), nextTryAt: NOW }, now: NOW, hasSnapshotToday: false })).toMatchObject({ run: true });
  });
  it("a posts stop never blocks the follower read, and a follower backoff never blocks posts (S-254 G1)", () => {
    const postsStop: KindState = { ...emptyKindState(), unreadableVersion: READER_VERSION, unreadableStreak: 3 };
    expect(gateFollowers({ state: emptyKindState(), now: NOW, hasSnapshotToday: false })).toMatchObject({ run: true });
    expect(gatePosts({ state: emptyKindState(), now: NOW, due: [{ variantId: "a", slot: "d1", address: "x", publishedAt: NOW, fresh: true }], todayPostsCalls: [], accountSkip: false })).toMatchObject({ run: true });
    expect(postsStop.unreadableVersion).toBe(READER_VERSION);
  });

  // [S-284 F1] the follower kind has the same stop as posts (5.3a steps 3, 4 and 6, "per connection and kind"), but NO daily probe: a profile read is
  // already one call a day, so after the one retry nothing of that kind is called until READER_VERSION changes.
  describe("[S-284 F1] a follower stop holds", () => {
    const armed = (retryAt: Date | null, version = READER_VERSION): KindState => ({ ...emptyKindState(), unreadableStreak: 2, unreadableVersion: version, unreadableRetryAt: retryAt });
    const gate = (state: KindState) => gateFollowers({ state, now: NOW, hasSnapshotToday: false });
    it("the one retry: when its time has come the call is made, and it says it is THE retry (so the worker spends it)", () => {
      expect(gate(armed(new Date(NOW.getTime() - 1)))).toEqual({ run: true, mode: "retry", reads: [] });
      expect(gate(armed(NOW))).toEqual({ run: true, mode: "retry", reads: [] }); // exactly due
    });
    it("its time has not come: no call, however many ticks pass (the 96 profile reads a day of the S-284 walk)", () => {
      expect(gate(armed(new Date(NOW.getTime() + 1)))).toEqual({ run: false, why: "stop_retry_not_due" });
      expect(gate(armed(new Date(NOW.getTime() + D)))).toEqual({ run: false, why: "stop_retry_not_due" });
    });
    it("no retry left (retry_at null): no call at all, and no probe for this kind", () => {
      expect(gate(armed(null))).toEqual({ run: false, why: "stop_no_retry" });
    });
    it("a stop armed under ANOTHER reader version does not hold: the daily read goes on as normal", () => {
      expect(gate(armed(null, READER_VERSION - 1))).toEqual({ run: true, mode: "normal", reads: [] });
    });
    it("the kind's own backoff still comes first, and a snapshot of today still ends the day", () => {
      expect(gateFollowers({ state: { ...armed(new Date(NOW.getTime() - 1)), nextTryAt: new Date(NOW.getTime() + 1) }, now: NOW, hasSnapshotToday: false })).toEqual({ run: false, why: "backoff" });
      expect(gateFollowers({ state: armed(new Date(NOW.getTime() - 1)), now: NOW, hasSnapshotToday: true })).toEqual({ run: false, why: "have_today" });
    });
  });
});

describe("gateConnection (5.3 step 1): the three stops that hold both kinds", () => {
  const now = new Date(Date.UTC(2026, 11, 10, 9, 0));
  const row = new Date(Date.UTC(2026, 11, 5, 12, 0));
  const base = { stopReason: null, stopRetryAt: null, stopConnectionUpdatedAt: null } as const;
  it("a connection that is not active is login_ended (mirrors the row; nothing is stored)", () => {
    for (const status of ["expired", "revoked"]) expect(gateConnection({ state: base, connection: { status, updatedAt: row }, now })).toEqual({ run: false, why: "login_ended" });
    expect(gateConnection({ state: base, connection: { status: "active", updatedAt: row }, now })).toEqual({ run: true });
  });
  it("login_rejected clears only when the connection row CHANGES, never because it is active", () => {
    const state = { stopReason: "login_rejected", stopRetryAt: null, stopConnectionUpdatedAt: row } as const;
    expect(gateConnection({ state, connection: { status: "active", updatedAt: row }, now })).toEqual({ run: false, why: "login_rejected" });
    expect(gateConnection({ state, connection: { status: "active", updatedAt: new Date(row.getTime() + 1) }, now })).toEqual({ run: true });
  });
  it("credits_empty holds until its 6-hourly try is due", () => {
    const state = { stopReason: "credits_empty", stopRetryAt: new Date(now.getTime() + 1), stopConnectionUpdatedAt: null } as const;
    expect(gateConnection({ state, connection: { status: "active", updatedAt: row }, now })).toEqual({ run: false, why: "credits_empty" });
    expect(gateConnection({ state: { ...state, stopRetryAt: now }, connection: { status: "active", updatedAt: row }, now })).toEqual({ run: true });
  });
});

describe("decisiveAccountState (2.1a, S-273 H4): the latest DECISIVE profile answer, newest first", () => {
  const rows = (...o: string[]) => o.map((outcome) => ({ outcome })) as Array<{ outcome: never }>;
  it("an account state holds until a later decisive answer says otherwise", () => {
    expect(decisiveAccountState(rows("account_deactivated"))).toBe("account_deactivated");
    expect(decisiveAccountState(rows("ok", "account_deactivated"))).toBeNull();
    expect(decisiveAccountState(rows("account_suspended", "ok"))).toBe("account_suspended");
    expect(decisiveAccountState(rows("account_not_found"))).toBe("account_not_found");
  });
  it("a timeout, a 5xx, a 429, a rejected answer or an unreadable one is not decisive and does not lift the skip", () => {
    for (const o of ["unreachable", "server_error", "rate_limited", "rejected", "unreadable"]) {
      expect(decisiveAccountState(rows(o, o, "account_deactivated")), o).toBe("account_deactivated");
      expect(decisiveAccountState(rows(o, "ok", "account_deactivated")), o).toBeNull();
    }
  });
  it("no profile answer yet: no skip", () => {
    expect(decisiveAccountState([])).toBeNull();
    expect(decisiveAccountState(rows("server_error"))).toBeNull();
  });
});
