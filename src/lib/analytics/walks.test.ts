import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeBluesky, type PublicAnswer } from "@/test-support/fake-bluesky";
import { Sim } from "@/test-support/analytics-sim";
import { utcDay } from "./utc";

// S-283 R3 + R2 together: the planner, the state function and the REAL Bluesky reader over real HTTP to FakeBluesky, walked day by day with a clock
// the test controls (design tests 4, 14, 27 (Bluesky half), 28, 31; Skeptic K21, K22, K24 and the walks S1 to S7 of S-279).
// Nothing here touches a real host: BLUESKY_APPVIEW_URL points at the fake before the first tick.

const DID = "did:plc:abcdefghijklmnopqrstuvwx";
const day = (d: number, h = 0, m = 0) => new Date(Date.UTC(2026, 11, d, h, m)); // d = 1 is 1 Dec 2026
const H = 3_600_000;
const COUNTS = { likeCount: 4, replyCount: 1, repostCount: 2, quoteCount: 0 };

describe("walks: the loop over 30 days, a tick every 15 minutes", () => {
  const fake = new FakeBluesky();
  let saved: string | undefined;
  let clock = day(1);

  beforeAll(async () => {
    await fake.start();
    saved = process.env.BLUESKY_APPVIEW_URL;
    process.env.BLUESKY_APPVIEW_URL = fake.url;
  });
  afterAll(async () => {
    if (saved === undefined) delete process.env.BLUESKY_APPVIEW_URL;
    else process.env.BLUESKY_APPVIEW_URL = saved;
    await fake.stop();
  });
  beforeEach(() => {
    fake.requests.length = 0;
    fake.publicPosts.clear();
    fake.publicProfiles.clear();
    fake.publicAccountStates.clear();
    fake.publicScript.length = 0;
    fake.publicHook = null;
    fake.publicProfiles.set(DID, { followersCount: 100 });
  });

  /** publish a post that the host knows (normal), is odd (no counts at all) or has deleted */
  const publish = (sim: Sim, rkey: string, at: Date, kind: "normal" | "odd" | "deleted" = "normal") => {
    const u = sim.addPost(rkey, at);
    if (kind === "normal") fake.publicPosts.set(u, { ...COUNTS });
    if (kind === "odd") fake.publicPosts.set(u, { extra: { note: "no counts here" } });
    return u;
  };
  const runDays = (sim: Sim, from: Date, to: Date, before?: (now: Date) => void) =>
    sim.run(from, to, 15, (now) => {
      clock = now;
      before?.(now);
    });
  const perDay = (sim: Sim, kind: "posts" | "followers") => {
    const m = new Map<string, number>();
    for (const c of sim.callsOf(kind)) m.set(utcDay(c.at), (m.get(utcDay(c.at)) ?? 0) + 1);
    return m;
  };
  const answerWhen = (route: "getPosts" | "getProfile", active: (now: Date) => boolean, answer: PublicAnswer) => {
    const prev = fake.publicHook;
    fake.publicHook = (r, url) => (r === route && active(clock) ? answer : prev?.(r, url));
  };

  it("S4, a NEW account connected at 13:07: followers at the first tick and then every day, each post read on time (d1, d7, d28), no stop", async () => {
    const sim = new Sim(DID);
    publish(sim, "first", day(1, 14, 0));
    await runDays(sim, day(1, 13, 15), day(31));
    expect(sim.callsOf("followers").map((c) => c.at.getTime())).toEqual(Array.from({ length: 30 }, (_, i) => (i === 0 ? day(1, 13, 15) : day(i + 1, 0, 0)).getTime()));
    expect(sim.callsOf("followers").every((c) => c.outcome === "ok")).toBe(true);
    expect([...sim.snapshotDays].sort()).toEqual(Array.from({ length: 30 }, (_, i) => utcDay(day(i + 1))));
    // three reads: 24 h, 7 days, 28 days after publishing (at the next tick)
    expect(sim.callsOf("posts").map((c) => c.at.getTime())).toEqual([day(2, 14, 0).getTime(), day(8, 14, 0).getTime(), day(29, 14, 0).getTime()]);
    expect(sim.rowsOf("first").map((r) => [r.slot, r.status])).toEqual([["d1", "read"], ["d7", "read"], ["d28", "read"]]);
    expect(sim.state.posts).toMatchObject({ failures: 0, unreadableStreak: 0, unreadableVersion: null });
  });

  it("catch-up order: posts the job first meets long after they went out are asked NEWEST FIRST, each read once (as d28), the older slots never read", async () => {
    const sim = new Sim(DID);
    const ids = [-40, -39, -38, -37, -36].map((n, i) => publish(sim, `old${i}`, day(1 + n)));
    await runDays(sim, day(1), day(3));
    expect(sim.asked).toHaveLength(1);
    expect(sim.asked[0].addresses).toEqual([...ids].reverse());
    for (let i = 0; i < 5; i++) expect(sim.rowsOf(`old${i}`).map((r) => [r.slot, r.status])).toEqual([["d28", "read"]]);
    expect(sim.callsOf("posts")).toHaveLength(1);
  });

  describe("a deactivated Bluesky account (S1)", () => {
    it("days 2-9: ONE profile read a day, ZERO post reads, no not_returned row, no slot closed; at day 10 it is back and every due slot is read", async () => {
      const sim = new Sim(DID);
      for (let d = 1; d <= 12; d++) publish(sim, `p${d}`, day(d, 12, 0));
      fake.publicHook = () => undefined;
      await runDays(sim, day(1), day(14), (now) => {
        if (now.getTime() === day(2).getTime()) fake.publicAccountStates.set(DID, "deactivated");
        if (now.getTime() === day(10).getTime()) fake.publicAccountStates.delete(DID);
        // the host leaves a deactivated author's posts out [U]
        if (fake.publicAccountStates.has(DID)) fake.publicHook = (route) => (route === "getPosts" ? { status: 200, body: { posts: [] } } : undefined);
        else fake.publicHook = null;
      });
      const inWindow = (c: { at: Date }) => c.at >= day(2) && c.at < day(10);
      expect(sim.callsOf("followers").filter(inWindow).map((c) => [utcDay(c.at), c.outcome])).toEqual(Array.from({ length: 8 }, (_, i) => [utcDay(day(2 + i)), "account_deactivated"]));
      expect(sim.callsOf("posts").filter(inWindow)).toEqual([]);
      const rows = sim.posts.flatMap((p) => p.snapshots);
      expect(rows.filter((r) => r.status === "not_returned" || r.status === "unreadable")).toEqual([]);
      // after it came back, the posts that fell due meanwhile are read (their newest passed slot), nothing was closed
      expect(sim.posts.filter((p) => p.publishedAt < day(12)).every((p) => p.snapshots.some((s) => s.status === "read"))).toBe(true);
      expect(sim.snapshotDays.has(utcDay(day(5)))).toBe(false); // a gap on the follower line, not a bridge
    });

    it("[S-273 H4] a 5xx on the 00:00 profile read of days 4 and 5 does NOT lift the skip: still zero post reads, still no not_returned", async () => {
      const sim = new Sim(DID);
      for (let d = 1; d <= 8; d++) publish(sim, `p${d}`, day(d, 12, 0));
      fake.publicAccountStates.set(DID, "deactivated");
      fake.publicHook = (route) => (route === "getPosts" ? { status: 200, body: { posts: [] } } : undefined);
      let fail = 0;
      await runDays(sim, day(2), day(9), (now) => {
        if (now.getTime() === day(4).getTime() || now.getTime() === day(5).getTime()) {
          fake.publicScript.push({ status: 503, body: {}, route: "getProfile" });
          fail += 1;
        }
      });
      expect(fail).toBe(2);
      expect(sim.callsOf("followers").filter((c) => c.outcome === "server_error")).toHaveLength(2);
      expect(sim.callsOf("posts")).toEqual([]);
      expect(sim.posts.flatMap((p) => p.snapshots)).toEqual([]);
    });

    it("[S-273 H4] a 200 between two failures lifts the skip (the first decisive answer wins)", async () => {
      const sim = new Sim(DID);
      publish(sim, "a", day(1, 12));
      fake.publicAccountStates.set(DID, "takedown");
      fake.publicHook = (route) => (route === "getPosts" && fake.publicAccountStates.has(DID) ? { status: 200, body: { posts: [] } } : undefined);
      await runDays(sim, day(1), day(5), (now) => {
        if (now.getTime() === day(3).getTime()) fake.publicAccountStates.delete(DID); // back on day 3
      });
      expect(sim.callsOf("posts").map((c) => utcDay(c.at))).toEqual([utcDay(day(3))]);
      expect(sim.rowsOf("a").map((r) => r.status)).toEqual(["read"]);
    });

    it("deactivated AFTER that day's profile read: at most ONE not_returned for the slot that fell due that afternoon, none after the next profile read", async () => {
      const sim = new Sim(DID);
      publish(sim, "p1", day(2, 14, 0)); // due on day 3 at 14:00
      publish(sim, "p2", day(3, 14, 0)); // due on day 4 at 14:00
      await runDays(sim, day(1), day(8), (now) => {
        if (now.getTime() === day(3, 10).getTime()) {
          fake.publicAccountStates.set(DID, "deactivated");
          fake.publicHook = (route) => (route === "getPosts" ? { status: 200, body: { posts: [] } } : undefined);
        }
      });
      expect(sim.rowsOf("p1").map((r) => r.status)).toEqual(["not_returned"]);
      expect(sim.rowsOf("p2")).toEqual([]);
      expect(sim.callsOf("posts")).toHaveLength(1);
    });
  });

  describe("a failure that repeats: one call a day, never a loop (tests 14 and 30)", () => {
    it("X-style 403 on the post reads for 3 days (a post is due the whole time): ONE posts call per UTC day", async () => {
      const sim = new Sim(DID);
      for (let d = 1; d <= 5; d++) publish(sim, `p${d}`, day(d, 3, 0));
      answerWhen("getPosts", (now) => now >= day(3) && now < day(6), { status: 403, body: { error: "Forbidden" } });
      await runDays(sim, day(1), day(8));
      const rejected = sim.callsOf("posts").filter((c) => c.outcome === "rejected");
      expect(rejected.map((c) => utcDay(c.at))).toEqual([utcDay(day(3)), utcDay(day(4)), utcDay(day(5))]);
      expect(rejected.every((c) => c.httpStatus === 403)).toBe(true);
      expect(sim.state.posts.failures).toBe(0);
    });

    it("a 403 on the profile read for 3 days: ONE profile read a day (not the 90 of rev 2)", async () => {
      const sim = new Sim(DID);
      answerWhen("getProfile", (now) => now >= day(2) && now < day(5), { status: 403, body: {} });
      await runDays(sim, day(1), day(7));
      const per = perDay(sim, "followers");
      expect([2, 3, 4].map((d) => per.get(utcDay(day(d))))).toEqual([1, 1, 1]);
      expect(sim.callsOf("followers").filter((c) => c.outcome === "rejected")).toHaveLength(3);
    });

    it("a transient 5xx on posts follows the ladder 15, 30, 60, 120, 240, 360 minutes", async () => {
      const sim = new Sim(DID);
      publish(sim, "a", day(1, 0, 0));
      answerWhen("getPosts", (now) => now >= day(2) && now < day(2, 12), { status: 503, body: {} });
      await runDays(sim, day(1), day(4));
      const calls = sim.callsOf("posts");
      const gaps = calls.slice(1).map((c, i) => (c.at.getTime() - calls[i].at.getTime()) / 60_000);
      expect(gaps.slice(0, 5)).toEqual([15, 30, 60, 120, 240]);
      expect(calls[0].outcome).toBe("server_error");
      expect(calls.at(-1)!.outcome).toBe("ok");
      expect(sim.state.posts).toMatchObject({ failures: 0, nextTryAt: null });
    });

    it("a 429 with a reset time later than the ladder step waits for it", async () => {
      const sim = new Sim(DID);
      publish(sim, "a", day(1, 0, 0));
      const resetAt = day(2, 2, 0);
      answerWhen("getPosts", (now) => now < resetAt, { status: 429, body: {}, headers: { "ratelimit-reset": String(resetAt.getTime() / 1000) } });
      await runDays(sim, day(1), day(2, 6));
      const calls = sim.callsOf("posts");
      expect(calls[0]).toMatchObject({ outcome: "rate_limited", httpStatus: 429 });
      expect(calls[1].at.getTime()).toBe(resetAt.getTime());
      expect(calls[1].outcome).toBe("ok");
    });
  });

  describe("an account whose profile cannot be read (the follower stop, 5.3a per KIND; [S-284 F1], the Skeptic's walk A1/A2)", () => {
    const profileNoCount = () => fake.publicProfiles.set(DID, { followersCount: undefined }); // 200 without followersCount
    const profileForeignDid = () => fake.publicProfiles.set(DID, { followersCount: 5, extra: { did: "did:plc:zzzzzzzzzzzzzzzzzzzzzzzz" } });

    for (const [name, setup] of [["a 200 without followersCount", profileNoCount], ["a 200 about another account's DID", profileForeignDid]] as const) {
      it(`${name}, 30 days, a new post every day: 2 whole calls in the first 24 h, 3 in all (it was 96 a day, 2880 in 30 days); the posts line is untouched`, async () => {
        const sim = new Sim(DID);
        for (let d = 1; d <= 28; d++) publish(sim, `p${d}`, day(d, 6, 0));
        setup();
        await runDays(sim, day(1), day(31));
        const f = sim.callsOf("followers");
        expect(f.every((c) => c.outcome === "unreadable")).toBe(true);
        expect(f.map((c) => [c.at.getTime(), c.mode])).toEqual([
          [day(1, 0, 0).getTime(), "normal"],
          [day(1, 0, 15).getTime(), "normal"], // the fixed look 15 minutes after the first
          [day(2, 0, 15).getTime(), "retry"], // the ONE retry, 24 h after the stop was armed
        ]);
        expect(f.filter((c) => c.at.getTime() - f[0].at.getTime() < 24 * H)).toHaveLength(2);
        expect(sim.state.followers).toMatchObject({ unreadableVersion: 1, unreadableRetryAt: null, nextTryAt: null });
        expect(sim.snapshotDays.size).toBe(0);
        // the stop of one kind never blocks the other: every post is read once as d1, on time
        expect(sim.callsOf("posts").every((c) => c.outcome === "ok" && c.mode === "normal")).toBe(true);
        for (let d = 1; d <= 28; d++) expect(sim.rowsOf(`p${d}`).map((r) => [r.slot, r.status]), `p${d}`).toContainEqual(["d1", "read"]);
        expect(sim.state.posts).toMatchObject({ unreadableStreak: 0, unreadableVersion: null });
      });
    }

    it("the profile is fixed on day 5 (after the retry): the stop holds until the reader changes, so there is still no call (design 5.3a step 4: no probe for this kind)", async () => {
      const sim = new Sim(DID);
      profileNoCount();
      await runDays(sim, day(1), day(5));
      expect(sim.callsOf("followers")).toHaveLength(3);
      fake.publicProfiles.set(DID, { followersCount: 100 });
      await runDays(sim, day(5), day(12));
      expect(sim.callsOf("followers")).toHaveLength(3);
      expect(sim.snapshotDays.size).toBe(0);
      // a new READER_VERSION lifts it: the next tick of the next UTC day reads again
      sim.state.followers.unreadableVersion = 0;
      await runDays(sim, day(12), day(13));
      expect(sim.callsOf("followers").at(-1)).toMatchObject({ mode: "normal", outcome: "ok" });
      expect(sim.state.followers).toMatchObject({ unreadableVersion: null, unreadableStreak: 0 });
    });

    // [S-292 N1] The Skeptic's walks F1-T, F1-T429 and F1-AGAIN: the profile is fine again 15 minutes after THE one retry, and 0 of 30 days got a follower
    // count (the retry was spent at reservation, so one transient failure on it ended follower reading until READER_VERSION changes). The Orchestrator's
    // recommendation (Skeptic's option b, FLAGGED for Daksh to overrule): a transient answer on THE retry re-arms it for 24 h later. One call a day at most.
    describe("[S-292 N1] a transient failure on THE follower retry does not end follower reading", () => {
      const brokenThenFixed = (fixedAt: Date, answer: PublicAnswer, failing: (now: Date) => boolean) => {
        profileNoCount(); // the profile cannot be read: two whole calls arm the stop at 00:00 and 00:15 on day 1
        const prev = fake.publicHook;
        fake.publicHook = (r, url) => {
          if (r === "getProfile" && failing(clock)) return answer;
          if (r === "getProfile" && clock >= fixedAt) fake.publicProfiles.set(DID, { followersCount: 100 });
          return prev?.(r, url);
        };
      };

      it("F1-T: the retry (day 2, 00:15) times out and the profile is fine from then on: the NEXT day's retry reads it, the stop is cleared, one call a day after", async () => {
        const sim = new Sim(DID);
        brokenThenFixed(day(2, 0, 30), "drop", (now) => now.getTime() === day(2, 0, 15).getTime());
        await runDays(sim, day(1), day(31));
        const f = sim.callsOf("followers");
        expect(f.slice(0, 4).map((c) => [c.at.getTime(), c.mode, c.outcome])).toEqual([
          [day(1, 0, 0).getTime(), "normal", "unreadable"],
          [day(1, 0, 15).getTime(), "normal", "unreadable"],
          [day(2, 0, 15).getTime(), "retry", "unreachable"], // the retry, spent, timed out
          [day(3, 0, 15).getTime(), "retry", "ok"], // re-armed for 24 h later (not for good)
        ]);
        expect(sim.state.followers).toMatchObject({ unreadableVersion: null, unreadableRetryAt: null, unreadableStreak: 0, lastOutcome: "ok" });
        // from day 3 the line goes on, one snapshot a day: 28 of 30 days (days 1 and 2 are lost to the outage, that is stated, not hidden)
        expect(sim.snapshotDays.size).toBe(28);
        expect(sim.snapshotDays.has(utcDay(day(3)))).toBe(true);
        expect(sim.snapshotDays.has(utcDay(day(30)))).toBe(true);
      });

      it("F1-T429: the same with a 429 on the retry", async () => {
        const sim = new Sim(DID);
        brokenThenFixed(day(2, 0, 30), { status: 429, body: {} }, (now) => now.getTime() === day(2, 0, 15).getTime());
        await runDays(sim, day(1), day(31));
        expect(sim.callsOf("followers")[2]).toMatchObject({ mode: "retry", outcome: "rate_limited", httpStatus: 429 });
        expect(sim.snapshotDays.size).toBe(28);
      });

      it("F1-T5xx and a deterministic 4xx (a next-midnight answer) on the retry re-arm it too", async () => {
        for (const answer of [{ status: 503, body: {} }, { status: 403, body: {} }] as PublicAnswer[]) {
          const sim = new Sim(DID);
          brokenThenFixed(day(2, 0, 30), answer, (now) => now.getTime() === day(2, 0, 15).getTime());
          await runDays(sim, day(1), day(6));
          expect(sim.snapshotDays.has(utcDay(day(3))), JSON.stringify(answer)).toBe(true);
        }
      });

      it("F1-AGAIN, the RESIDUAL (named, not changed): a glitch that is an UNREADABLE answer on days 4-6 (not a timeout) still ends follower reading until READER_VERSION changes: 3 days, then nothing", async () => {
        const sim = new Sim(DID);
        fake.publicProfiles.set(DID, { followersCount: 100 });
        const noCount = (now: Date) => now >= day(4) && now < day(7);
        fake.publicHook = (r) => {
          if (r === "getProfile") fake.publicProfiles.set(DID, noCount(clock) ? { followersCount: undefined } : { followersCount: 100 });
          return undefined;
        };
        await runDays(sim, day(1), day(15));
        for (const d of [1, 2, 3]) expect(sim.snapshotDays.has(utcDay(day(d))), `day ${d}`).toBe(true);
        // the stop armed on day 4; its retry on day 5 00:15 was still inside the glitch, and an UNREADABLE answer spends the retry for good (the same
        // request would be answered the same way): a new READER_VERSION is the way out, which is the design (5.3a step 4). N1 is about a TRANSIENT failure.
        expect([8, 9, 10, 14].some((d) => sim.snapshotDays.has(utcDay(day(d))))).toBe(false);
        expect(sim.state.followers.unreadableVersion).toBe(1);
        expect(sim.state.followers.unreadableRetryAt).toBeNull();
        expect(sim.callsOf("followers").filter((c) => c.mode === "retry")).toHaveLength(1);
      });

      it("a retry that fails transiently NEVER makes a second call the same day, whatever the outage (the retry is spent at reservation, the date is 24 h away)", async () => {
        const sim = new Sim(DID);
        brokenThenFixed(day(40), { status: 503, body: {} }, (now) => now >= day(2, 0, 15));
        await runDays(sim, day(1), day(8));
        const retries = sim.callsOf("followers").filter((c) => c.mode === "retry");
        expect(retries.map((c) => c.at.getTime())).toEqual([day(2, 0, 15), day(3, 0, 15), day(4, 0, 15), day(5, 0, 15), day(6, 0, 15), day(7, 0, 15)].map((d) => d.getTime()));
        // posts of the same day are not blocked, and no day has more than the retry plus the ladder's own calls
        for (const n of perDay(sim, "followers").values()) expect(n).toBeLessThanOrEqual(3);
      });
    });

    it("the retry is readable (the profile is fixed on day 1 after the stop): the stop and the streak are cleared and the line goes on every day", async () => {
      const sim = new Sim(DID);
      profileNoCount();
      await runDays(sim, day(1), day(1, 1, 0)); // two whole calls: the stop is armed
      expect(sim.state.followers.unreadableVersion).toBe(1);
      fake.publicProfiles.set(DID, { followersCount: 100 });
      await runDays(sim, day(1, 1, 0), day(5));
      const f = sim.callsOf("followers");
      expect(f.map((c) => [c.mode, c.outcome]).slice(2)).toEqual([["retry", "ok"], ["normal", "ok"], ["normal", "ok"]]);
      expect(sim.state.followers).toMatchObject({ unreadableVersion: null, unreadableRetryAt: null, unreadableStreak: 0 });
    });
  });

  describe("a SYSTEMIC 400 on every getPosts call ([S-284 L1], the Skeptic's walk B1: Bluesky renames or requires a parameter)", () => {
    const COUNTS_ = COUNTS;
    const setup = (n: number) => {
      const sim = new Sim(DID);
      for (let i = 0; i < n; i++) publish(sim, `q${i}`, new Date(day(1).getTime() - (2 * 24 + i) * H));
      for (const p of sim.posts) fake.publicPosts.set(p.address!, { ...COUNTS_ });
      return sim;
    };
    const unreadableRows = (sim: Sim) => sim.posts.flatMap((p) => p.snapshots).filter((s) => s.status === "unreadable").length;

    it("30 due posts, 3 days: the state moves (unreadable, the stop is armed), the call count is bounded, and at most ONE post a day (the probe's) gets a row; it was 125 calls and 60 rows (all 30 d1 slots closed for good)", async () => {
      const sim = setup(30);
      fake.publicHook = (route) => (route === "getPosts" ? { status: 400, body: { error: "InvalidRequest", message: "Error: Params must have the property \"uris\"" } } : undefined);
      await runDays(sim, day(1), day(4));
      expect(sim.state.posts).toMatchObject({ lastOutcome: "unreadable", unreadableVersion: 1 });
      expect(sim.posts.filter((p) => p.snapshots.filter((s) => s.status === "unreadable").length >= 2)).toHaveLength(0); // no slot closed
      expect(unreadableRows(sim)).toBeLessThanOrEqual(3); // the daily probe's own post, one a day
      const calls = sim.callsOf("posts");
      expect(calls.length).toBeLessThanOrEqual(25); // ran: 23 (14 normal, 7 retry, 2 probes)
      // the first two ticks (00:00, 00:15) are whole calls that arm the stop; after that only the retry and the probes
      expect(sim.calls.filter((c) => c.kind === "posts" && c.mode === "normal").length).toBeLessThanOrEqual(14);
    });

    it("the host answers again after 3 days: every one of the 30 d1 slots is read (29 of 30 before; the d1 numbers were lost)", async () => {
      const sim = setup(30);
      fake.publicHook = (route) => (route === "getPosts" ? { status: 400, body: { error: "InvalidRequest", message: "bad" } } : undefined);
      await runDays(sim, day(1), day(4));
      fake.publicHook = null;
      await runDays(sim, day(4), day(6));
      const withRead = sim.posts.filter((p) => p.snapshots.some((s) => s.slot === "d1" && s.status === "read"));
      expect(withRead).toHaveLength(30);
      expect(sim.state.posts).toMatchObject({ unreadableVersion: null, unreadableStreak: 0, lastOutcome: "ok" });
    });
  });

  describe("the follower spacing (test 31) and the day change [S-273 H3, S-279 J1]", () => {
    const outage = (sim: Sim, from: Date, to: Date) => answerWhen("getProfile", (now) => now >= from && now < to, { status: 429, body: {} });

    it("an outage from 00:00 to 05:45 keeps the day: calls at 00:00, 01:00 and 06:00, the third reads", async () => {
      const sim = new Sim(DID);
      outage(sim, day(3), day(3, 5, 45));
      await runDays(sim, day(2), day(5));
      const d3 = sim.callsOf("followers").filter((c) => utcDay(c.at) === utcDay(day(3)));
      expect(d3.map((c) => [c.at.getUTCHours(), c.outcome])).toEqual([[0, "rate_limited"], [1, "rate_limited"], [6, "ok"]]);
      expect(sim.snapshotDays.has(utcDay(day(3)))).toBe(true);
    });

    it("an outage to 06:30 loses that day (3 calls, a gap on the line), NEVER a 4th call that UTC day, and the next day recovers", async () => {
      const sim = new Sim(DID);
      outage(sim, day(3), day(3, 6, 30));
      await runDays(sim, day(2), day(5));
      const d3 = sim.callsOf("followers").filter((c) => utcDay(c.at) === utcDay(day(3)));
      expect(d3.map((c) => c.at.getUTCHours())).toEqual([0, 1, 6]);
      expect(d3.every((c) => c.outcome === "rate_limited")).toBe(true);
      expect(sim.snapshotDays.has(utcDay(day(3)))).toBe(false);
      expect(sim.snapshotDays.has(utcDay(day(4)))).toBe(true);
    });

    it("[J1] a 5xx from 20:00 to 02:30 on a new account: calls 20:00, 21:00, 02:00, then 03:00 reads: the next day's snapshot is KEPT, at most 2 calls a day", async () => {
      const sim = new Sim(DID);
      answerWhen("getProfile", (now) => now < day(4, 2, 30), { status: 503, body: {} });
      await runDays(sim, day(3, 20, 0), day(6));
      expect(sim.callsOf("followers").slice(0, 4).map((c) => [utcDay(c.at), c.at.getUTCHours(), c.outcome])).toEqual([
        [utcDay(day(3)), 20, "server_error"],
        [utcDay(day(3)), 21, "server_error"],
        [utcDay(day(4)), 2, "server_error"],
        [utcDay(day(4)), 3, "ok"],
      ]);
      expect(sim.snapshotDays.has(utcDay(day(4)))).toBe(true);
      for (const [, n] of perDay(sim, "followers")) expect(n).toBeLessThanOrEqual(2);
    });

    it("[J1] the same from 22:00 to 04:30", async () => {
      const sim = new Sim(DID);
      answerWhen("getProfile", (now) => now < day(4, 4, 30), { status: 503, body: {} });
      await runDays(sim, day(3, 22, 0), day(6));
      expect(sim.callsOf("followers").slice(0, 4).map((c) => [utcDay(c.at), c.at.getUTCHours(), c.outcome])).toEqual([
        [utcDay(day(3)), 22, "server_error"],
        [utcDay(day(3)), 23, "server_error"],
        [utcDay(day(4)), 4, "server_error"],
        [utcDay(day(4)), 5, "ok"],
      ]);
      expect(sim.snapshotDays.has(utcDay(day(4)))).toBe(true);
    });
  });

  describe("an account whose posts cannot be read (the reader stop, 5.3a; tests 27 and 28)", () => {
    const renamed = () => {
      // every post answers with other field names: nothing the reader understands
      fake.publicHook = (route, url) =>
        route === "getPosts" ? { status: 200, body: { posts: url.searchParams.getAll("uris").map((u) => ({ uri: u, likes: 1, replies: 1, reposts: 1, quotes: 1 })) } } : undefined;
    };

    it("UNREADABLE account with 3 posts at the same minute: at most 3 whole calls in 30 days, no probe (no fresh post), the follower line complete", async () => {
      const sim = new Sim(DID);
      for (const k of ["a", "b", "c"]) publish(sim, k, day(1, 0, 0));
      renamed();
      await runDays(sim, day(1), day(31));
      const posts = sim.callsOf("posts");
      expect(posts.length).toBeLessThanOrEqual(3);
      expect(posts.every((c) => c.mode !== "probe")).toBe(true);
      expect(posts.every((c) => c.outcome === "unreadable")).toBe(true);
      expect(sim.snapshotDays.size).toBe(30);
      // in the first 24 hours after the first call: 2 whole calls at most
      const first = posts[0].at.getTime();
      expect(posts.filter((c) => c.at.getTime() - first < 24 * H).length).toBeLessThanOrEqual(2);
      expect(sim.state.posts.unreadableVersion).not.toBeNull();
    });

    it("the worst case, a renamed field and a NEW post every day: 3 whole calls and at most ONE 1-id probe a day; every follower snapshot written", async () => {
      const sim = new Sim(DID);
      for (let d = 1; d <= 29; d++) publish(sim, `p${d}`, day(d, 6, 0));
      renamed();
      await runDays(sim, day(1), day(31));
      const posts = sim.callsOf("posts");
      expect(posts.filter((c) => c.mode !== "probe").length).toBeLessThanOrEqual(3);
      const probes = posts.filter((c) => c.mode === "probe");
      expect(probes.length).toBeGreaterThan(15);
      for (const p of probes) expect(p.asked).toBe(1);
      for (const [, n] of perDay(sim, "posts")) expect(n).toBeLessThanOrEqual(2); // the day an armed retry also falls due
      const probesPerDay = new Map<string, number>();
      for (const p of probes) probesPerDay.set(utcDay(p.at), (probesPerDay.get(utcDay(p.at)) ?? 0) + 1);
      for (const [, n] of probesPerDay) expect(n).toBe(1);
      expect(sim.snapshotDays.size).toBe(30);
    });

    it("[S3/S5 the Skeptic's shape] two odd posts due in DIFFERENT ticks, then a normal post a day: the stop arms after two whole calls and NO normal post is lost; the worst wait after a d1 slot fell due is 12 h", async () => {
      const sim = new Sim(DID);
      publish(sim, "odd1", day(1, 0, 0), "odd");
      publish(sim, "odd2", day(1, 1, 0), "odd");
      for (let d = 2; d <= 26; d++) publish(sim, `n${d}`, day(d, 12, 0));
      await runDays(sim, day(1), day(31));
      // the stop was armed by the two odd posts
      expect(sim.callsOf("posts").filter((c) => c.outcome === "unreadable").length).toBeGreaterThanOrEqual(2);
      // every normal post has its d1 read, and the wait after it fell due is short
      let worst = 0;
      for (let d = 2; d <= 26; d++) {
        const rows = sim.rowsOf(`n${d}`);
        expect(rows.some((r) => r.slot === "d1" && r.status === "read"), `post n${d}`).toBe(true);
        const readAt = rows.find((r) => r.slot === "d1" && r.status === "read")!.readAt;
        worst = Math.max(worst, readAt.getTime() - day(d + 1, 12, 0).getTime());
      }
      expect(worst).toBeLessThanOrEqual(12 * H + 15 * 60_000); // measured: exactly 12 h (the Skeptic walked 12.25 h on the text)
      expect(sim.snapshotDays.size).toBe(30);
    });

    it("three odd posts due in different ticks, then normal posts: the same, no normal post lost", async () => {
      const sim = new Sim(DID);
      publish(sim, "o1", day(1, 0, 0), "odd");
      publish(sim, "o2", day(1, 3, 0), "odd");
      publish(sim, "o3", day(1, 6, 0), "odd");
      for (let d = 2; d <= 26; d++) publish(sim, `n${d}`, day(d, 12, 0));
      await runDays(sim, day(1), day(31));
      for (let d = 2; d <= 26; d++) expect(sim.rowsOf(`n${d}`).some((r) => r.slot === "d1" && r.status === "read"), `post n${d}`).toBe(true);
    });

    it("three DELETED posts due in different ticks, then normal posts: no stop at all (an answer that leaves every post out is ok), every normal slot read, no slot of a deleted post closed early", async () => {
      const sim = new Sim(DID);
      publish(sim, "g1", day(1, 0, 0), "deleted");
      publish(sim, "g2", day(1, 3, 0), "deleted");
      publish(sim, "g3", day(1, 6, 0), "deleted");
      for (let d = 2; d <= 26; d++) publish(sim, `n${d}`, day(d, 12, 0));
      await runDays(sim, day(1), day(31));
      expect(sim.state.posts.unreadableVersion).toBeNull();
      expect(sim.callsOf("posts").every((c) => c.outcome === "ok")).toBe(true);
      for (let d = 2; d <= 26; d++) expect(sim.rowsOf(`n${d}`).some((r) => r.slot === "d1" && r.status === "read"), `post n${d}`).toBe(true);
      // a deleted post is asked, left out, asked once more after 24 h, and the slot is closed by the second not_returned (never a third time in that slot)
      expect(sim.rowsOf("g1").filter((r) => r.slot === "d1").map((r) => r.status)).toEqual(["not_returned", "not_returned"]);
    });

    it("[S-279 J2] the newest fresh post at the probe was DELETED and a normal post is due before it: the normal post is read the SAME day (it was 36 h late in rev 3)", async () => {
      const sim = new Sim(DID);
      publish(sim, "odd1", day(1, 0, 0), "odd");
      publish(sim, "odd2", day(1, 1, 0), "odd");
      publish(sim, "N1", day(2, 12, 0)); // due on day 3 at 12:00
      publish(sim, "D1", day(2, 13, 0), "deleted"); // due on day 3 at 13:00, NEWER than N1
      await runDays(sim, day(1), day(8));
      const n1 = sim.rowsOf("N1").find((r) => r.status === "read");
      expect(n1, "N1 must be read").toBeDefined();
      // the probe of day 4 00:00 asks D1 (left out), the next tick probes N1: read at 00:15 on day 4, not on day 5
      expect(n1!.readAt.getTime()).toBe(day(4, 0, 15).getTime());
      const probes = sim.callsOf("posts").filter((c) => c.mode === "probe");
      expect(probes.map((c) => [c.at.getTime(), c.outcome, c.returned])).toEqual([
        [day(4, 0, 0).getTime(), "ok", 0],
        [day(4, 0, 15).getTime(), "ok", 1],
      ]);
      // D1 was PROBED once (above). Its second row is the ordinary 24 h retry of its slot (4.2), which closes the slot: never a third.
      expect(sim.rowsOf("D1").map((r) => r.status)).toEqual(["not_returned", "not_returned"]);
      expect(sim.rowsOf("D1")[1].readAt.getTime()).toBe(day(5, 0, 0).getTime());
      expect(sim.state.posts.unreadableVersion).toBeNull(); // the readable probe cleared the stop
    });
  });
});
