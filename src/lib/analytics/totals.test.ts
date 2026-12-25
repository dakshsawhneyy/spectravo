import { describe, expect, it } from "vitest";
import { FOLLOWER_SPREAD_DAYS } from "./config";
import { computeCards, computeTotals, coverageOf, followersGained, windowOf, type AccountRec, type PostRec, type RangeDays, type Network, type TotalsInput } from "./totals";
import { utcDay } from "./utc";

// S-299 R5: the numbers of the page against an independent slow implementation (design test 5, honesty rules R1 to R8, G5, Q18, F12).
const NOW = new Date("2026-12-24T12:00:00Z");
const DAY = 86_400_000;
const daysAgo = (n: number, extraH = 0) => new Date(NOW.getTime() - n * DAY - extraH * 3_600_000);

let seq = 0;
const post = (o: Partial<PostRec> & { publishedAt: Date }): PostRec => ({
  variantId: `v${++seq}`, connectionId: "c-bsky", platform: "bluesky", readable: true, latest: null, bad: null, laterBad: null, ...o,
});
const read = (likes = 1, replies = 0, reposts = 0, quotes = 0, views: number | null = null, readAt = NOW) => ({ readAt, likes, replies, reposts, quotes, views });
const acct = (connectionId: string, platform: string, label: string, createdAt: Date, snaps: Array<[string, number]>): AccountRec => ({
  connectionId, platform, label, createdAt, snapshots: snaps.map(([day, followers]) => ({ day, followers })),
});
const base = (over: Partial<TotalsInput> = {}): TotalsInput => ({
  now: NOW, days: 30, network: "all", posts: [], accounts: [], readPlatforms: ["bluesky"], viewPlatforms: ["x"], ...over,
});
const dayList = (from: string, n: number) => Array.from({ length: n }, (_, i) => utcDay(new Date(Date.parse(`${from}T00:00:00Z`) + i * DAY)));

describe("Posts published: an exact count of our own rows, once per network", () => {
  it("counts variants published inside the window on X and Bluesky; LinkedIn never; a post sent to two networks is two", () => {
    const posts = [
      post({ publishedAt: daysAgo(1) }),
      post({ publishedAt: daysAgo(1), platform: "x", connectionId: "c-x" }), // the same idea sent to X too: counted once per network
      post({ publishedAt: daysAgo(2), platform: "linkedin", connectionId: "c-li" }),
      post({ publishedAt: daysAgo(31) }), // before the window
    ];
    const accounts = [acct("c-bsky", "bluesky", "me.bsky", daysAgo(100), []), acct("c-x", "x", "@me", daysAgo(100), [])];
    expect(computeTotals(base({ posts, accounts })).posts.value).toBe(2);
    expect(computeTotals(base({ posts, accounts, network: "bluesky" })).posts.value).toBe(1);
    expect(computeTotals(base({ posts, accounts, network: "x" })).posts.value).toBe(1);
  });

  it("the window is the last N x 24 hours: a post exactly N days old is OUT, one a second younger is IN; the future is out", () => {
    const edge = new Date(NOW.getTime() - 30 * DAY);
    const posts = [post({ publishedAt: edge }), post({ publishedAt: new Date(edge.getTime() + 1000) }), post({ publishedAt: new Date(NOW.getTime() + 1000) })];
    expect(computeTotals(base({ posts, accounts: [acct("c-bsky", "bluesky", "a", daysAgo(200), [])] })).posts.value).toBe(1);
  });

  it("the delta needs the previous period to start on or after the day of the first connection: 'earlier 0' is then a real 0; before that, no comparison (R7)", () => {
    const posts = [post({ publishedAt: daysAgo(5) }), post({ publishedAt: daysAgo(35) }), post({ publishedAt: daysAgo(36) })];
    const old = computeTotals(base({ posts, accounts: [acct("c-bsky", "bluesky", "a", daysAgo(90), [])] })).posts;
    expect(old).toEqual({ value: 1, previous: 2, delta: -1 });
    const fresh = computeTotals(base({ posts: [post({ publishedAt: daysAgo(5) })], accounts: [acct("c-bsky", "bluesky", "a", daysAgo(10), [])] })).posts;
    expect(fresh).toEqual({ value: 1, previous: null, delta: null });
    // the previous period starts 60 days ago; a connection made exactly that UTC day still compares (0 earlier is real)
    const edge = computeTotals(base({ posts: [post({ publishedAt: daysAgo(5) })], accounts: [acct("c-bsky", "bluesky", "a", new Date(NOW.getTime() - 60 * DAY + 3_600_000), [])] })).posts;
    expect(edge).toEqual({ value: 1, previous: 0, delta: 1 });
    const justAfter = computeTotals(base({ posts: [post({ publishedAt: daysAgo(5) })], accounts: [acct("c-bsky", "bluesky", "a", new Date(Date.UTC(2026, 10, 25, 0, 0, 1) + 0), [])] })).posts;
    expect(justAfter.previous).toBeNull();
  });

  it("the comparison on the very first moment of the connection's UTC day: a connection made at 00:00 UTC exactly on the day the previous period starts still compares", () => {
    const now = new Date("2026-12-24T00:00:00Z"); // 30 days back is 24 Nov, 60 days back is 25 Oct 00:00
    const posts = [post({ publishedAt: new Date("2026-12-01T10:00:00Z") })];
    const onDay = computeTotals(base({ now, posts, accounts: [acct("c-bsky", "bluesky", "a", new Date("2026-10-25T07:00:00Z"), [])] })).posts;
    expect(onDay).toEqual({ value: 1, previous: 0, delta: 1 });
    const dayAfter = computeTotals(base({ now, posts, accounts: [acct("c-bsky", "bluesky", "a", new Date("2026-10-26T00:00:00Z"), [])] })).posts;
    expect(dayAfter.previous).toBeNull();
  });

  it("no connection of the selected networks: no comparison", () => {
    expect(computeTotals(base({ network: "x", posts: [], accounts: [acct("c-bsky", "bluesky", "a", daysAgo(90), [])] })).posts).toEqual({ value: 0, previous: null, delta: null });
  });
});

describe("Views and Interactions: latest good read, posts older than 24 h, named coverage (R1, R2, R3)", () => {
  const accounts = [acct("c-bsky", "bluesky", "a", daysAgo(200), []), acct("c-x", "x", "b", daysAgo(200), [])];

  it("Bluesky only: Views is the words, NEVER a number (and never 0); Interactions adds the four counts of the latest good read", () => {
    const posts = [post({ publishedAt: daysAgo(3), latest: read(5, 1, 2, 1) }), post({ publishedAt: daysAgo(4), latest: read(0, 0, 0, 0) })];
    const t = computeTotals(base({ posts, accounts, network: "bluesky" }));
    expect(t.views).toEqual({ kind: "not_given", networks: ["bluesky"] });
    expect(t.interactions).toMatchObject({ kind: "number", value: 9, coverage: { total: 2, counted: 2 } });
  });

  it("an explicit 0 is a 0 (two zeros are a total of 0 from 2 of 2 posts), and no post read at all is NOT 0: kind none", () => {
    const zeros = [post({ publishedAt: daysAgo(3), latest: read(0, 0, 0, 0) })];
    expect(computeTotals(base({ posts: zeros, accounts })).interactions).toMatchObject({ kind: "number", value: 0 });
    const unread = [post({ publishedAt: daysAgo(3) })];
    expect(computeTotals(base({ posts: unread, accounts })).interactions).toEqual({ kind: "none", coverage: expect.objectContaining({ total: 1, counted: 0, notReadYet: 1 }) });
  });

  it("every post is named: too new (< 24 h), not read yet, not returned, unreadable, no link, on a platform this version does not read; counted + the rest = total", () => {
    const posts = [
      post({ publishedAt: daysAgo(3), latest: read(1) }), // counted
      post({ publishedAt: daysAgo(0, 5) }), // too new
      post({ publishedAt: daysAgo(3) }), // not read yet
      post({ publishedAt: daysAgo(3), bad: "not_returned" }),
      post({ publishedAt: daysAgo(3), bad: "unreadable" }),
      post({ publishedAt: daysAgo(3), readable: false }), // no link
      post({ publishedAt: daysAgo(3), platform: "x", connectionId: "c-x", latest: read(9, 0, 0, 0, 100) }), // x is not read in this build
    ];
    const c = computeTotals(base({ posts, accounts })).interactions.coverage;
    expect(c).toEqual({ total: 7, counted: 1, tooNew: 1, notReadYet: 1, notReturned: 1, unreadable: 1, noLink: 1, notReadPlatform: 1 });
    expect(Object.entries(c).filter(([k]) => k !== "total").reduce((n, [, v]) => n + v, 0)).toBe(c.total);
  });

  it("a LATER not_returned never hides an earlier good read (the post keeps its last numbers); a post with a good read counts even when `bad` is set", () => {
    const posts = [post({ publishedAt: daysAgo(3), latest: read(7), bad: "not_returned" })];
    expect(computeTotals(base({ posts, accounts })).interactions).toMatchObject({ value: 7, coverage: { counted: 1, notReturned: 0 } });
  });

  it("no link wins over not read yet, and unreadable/not_returned are only named for a post with an address that passes the rule", () => {
    const c = coverageOf([post({ publishedAt: daysAgo(3), readable: false, bad: "unreadable" })], NOW, ["bluesky"]);
    expect(c).toMatchObject({ noLink: 1, unreadable: 0 });
  });

  describe("X numbers (a reader arrives in Part 2: the arithmetic is ready and tested with synthetic rows)", () => {
    const xposts = [
      post({ publishedAt: daysAgo(3), platform: "x", connectionId: "c-x", latest: read(1, 1, 1, 1, 1000) }),
      post({ publishedAt: daysAgo(4), platform: "x", connectionId: "c-x", latest: read(2, 0, 0, 0, null) }), // X gave no view number for this one
      post({ publishedAt: daysAgo(5), platform: "x", connectionId: "c-x" }), // not read yet
    ];
    it("Views = the sum of the numbers X gave; a post without a view number is named (viewsMissing), never added as 0; Bluesky posts never add to Views", () => {
      const posts = [...xposts, post({ publishedAt: daysAgo(3), latest: read(5) })];
      const t = computeTotals(base({ posts, accounts, readPlatforms: ["bluesky", "x"] }));
      expect(t.views).toMatchObject({ kind: "number", value: 1000, viewsMissing: 1, coverage: { total: 3, counted: 2, notReadYet: 1 } });
      expect(t.interactions).toMatchObject({ value: 4 + 2 + 5, coverage: { total: 4, counted: 3 } });
    });
    it("All, and the person has only Bluesky: Views says Bluesky does not give it, NOT 'X is not read yet' about an account they never connected", () => {
      const only = [acct("c-bsky", "bluesky", "a", daysAgo(200), [])];
      expect(computeTotals(base({ posts: [], accounts: only })).views).toEqual({ kind: "not_given", networks: ["bluesky"] });
      expect(computeTotals(base({ posts: [], accounts: only, network: "x" })).views.kind).toBe("not_read_yet"); // X chosen explicitly: the words about X
    });
    it("All with X NOT read (this build): Views is `not_read_yet` for X, no number", () => {
      const t = computeTotals(base({ posts: xposts, accounts }));
      expect(t.views).toMatchObject({ kind: "not_read_yet", networks: ["x"] });
    });
    it("X selected, not read: Interactions has no number either (every post is on a platform this version does not read)", () => {
      const t = computeTotals(base({ posts: xposts, accounts, network: "x" }));
      expect(t.interactions).toMatchObject({ kind: "none", coverage: { total: 3, notReadPlatform: 3 } });
    });
  });
});

describe("Followers gained (1.2, F12, G5, Q18, R6, R7)", () => {
  const w30 = windowOf(NOW, 30);
  const start30 = utcDay(w30.start); // 2026-11-24
  const T = (...a: AccountRec[]) => followersGained(a, w30, NOW);

  it("nobody has two snapshots in the range: `counting starts`, no number; an account connected today is named, with how many snapshots it has", () => {
    const r = T(acct("a", "bluesky", "new.bsky", NOW, [["2026-12-24", 10]]), acct("b", "x", "@no", NOW, []));
    expect(r).toEqual({ kind: "counting_starts", waiting: [{ label: "new.bsky", snapshots: 1 }, { label: "@no", snapshots: 0 }] });
  });

  it("an account connected TODAY takes no part: it cannot pull the others' gains towards 0, and it is named", () => {
    const r = T(acct("a", "x", "@x", daysAgo(60), [[start30, 100], ["2026-12-24", 160]]), acct("b", "bluesky", "new.bsky", NOW, [["2026-12-24", 7]]));
    expect(r).toMatchObject({ kind: "sum", value: 60, since: start30, waiting: [{ label: "new.bsky", snapshots: 1 }] });
  });

  it("one common start day for the whole tile: the LATEST first day of the accounts that counted, applied to every account (a 30-day gain is never added to an 18-day one)", () => {
    const r = T(
      acct("a", "x", "@x", daysAgo(60), dayList("2026-11-24", 31).map((d, i): [string, number] => [d, 100 + i])), // +30 over the whole range
      acct("b", "bluesky", "b.bsky", daysAgo(26), dayList("2026-11-29", 26).map((d, i): [string, number] => [d, 50 + 2 * i])), // from 29 Nov (5 days later): +50
    );
    expect(r.kind).toBe("sum");
    if (r.kind !== "sum") return;
    expect(r.since).toBe("2026-11-29");
    expect(r.included.map((g) => [g.label, g.gain])).toEqual([["@x", 25], ["b.bsky", 50]]); // X: from 29 Nov only (105 -> 130), not its 30 days (+30)
    expect(r.value).toBe(75);
  });

  it("the periods differ by more than 7 days: NO sum, each account's own gain and period (Q18); a boundary of exactly 7 days gives a sum, 8 days none", () => {
    const x = acct("a", "x", "@x", daysAgo(60), dayList("2026-11-24", 31).map((d, i): [string, number] => [d, 100 + i]));
    const mk = (firstDay: string) => {
      const n = daysBetween2(firstDay, "2026-12-24") + 1;
      return acct("b", "bluesky", "b.bsky", daysAgo(10), dayList(firstDay, n).map((d, i): [string, number] => [d, 10 + i]));
    };
    const seven = T(x, mk("2026-12-01")); // 2026-11-24 -> 12-01 is 7 days
    expect(seven.kind).toBe("sum");
    const eight = T(x, mk("2026-12-02"));
    expect(eight.kind).toBe("different_periods");
    if (eight.kind !== "different_periods") return;
    expect(eight.accounts.map((a) => [a.label, a.since])).toEqual([["@x", "2026-11-24"], ["b.bsky", "2026-12-02"]]);
    expect(FOLLOWER_SPREAD_DAYS).toBe(7);
    // the real example of the design: X +12 since 22 Nov... a 2-day Bluesky account next to 30 days of X
    const two = T(x, acct("b", "bluesky", "b.bsky", daysAgo(2), [["2026-12-22", 3], ["2026-12-24", 6]]));
    expect(two.kind).toBe("different_periods");
  });

  it("a gain can be NEGATIVE (never cut to 0)", () => {
    const r = T(acct("a", "x", "@x", daysAgo(60), [[start30, 100], ["2026-12-24", 90]]));
    expect(r).toMatchObject({ kind: "sum", value: -10 });
  });

  it("an account of the group with no snapshot ON the common start day is left out of the sum and named", () => {
    const r = T(
      acct("a", "x", "@gap", daysAgo(60), [["2026-11-24", 100], ["2026-12-07", 120], ["2026-12-24", 150]]), // no snapshot on 28 Nov
      acct("b", "bluesky", "b.bsky", daysAgo(26), [["2026-11-28", 10], ["2026-12-24", 30]]),
    );
    expect(r).toMatchObject({ kind: "sum", since: "2026-11-28", value: 20, leftOut: [{ label: "@gap" }] });
  });

  it("the sum uses the LATEST snapshot of the range, a gap day is a gap (not interpolated), and snapshots outside the range are ignored", () => {
    const r = T(acct("a", "x", "@x", daysAgo(90), [["2026-11-01", 1], ["2026-11-24", 100], ["2026-12-10", 110], ["2026-12-20", 130]]));
    expect(r).toMatchObject({ kind: "sum", value: 30 });
  });

  it("the previous period is compared ONLY when it was counted whole (R7): snapshots on its first day and on this period's first day", () => {
    const prevDay = utcDay(w30.prevStart); // 2026-10-25
    const whole = T(acct("a", "x", "@x", daysAgo(90), [[prevDay, 50], [start30, 100], ["2026-12-24", 130]]));
    expect(whole).toMatchObject({ kind: "sum", value: 30, previous: 50, delta: -20 });
    const noPrev = T(acct("a", "x", "@x", daysAgo(90), [[start30, 100], ["2026-12-24", 130]]));
    expect(noPrev).toMatchObject({ kind: "sum", value: 30, previous: null, delta: null });
    const partialStart = T(acct("a", "x", "@x", daysAgo(90), [[prevDay, 50], ["2026-12-01", 100], ["2026-12-24", 130]]));
    expect(partialStart).toMatchObject({ kind: "sum", previous: null }); // the range started before counting: the two periods are not the same length
  });
});

describe("the per-account card", () => {
  it("followers now is the newest snapshot EVER; the gain is the account's own inside the range with its own start; counting since is named when it is after the range's first day", () => {
    const x = acct("c1", "bluesky", "me.bsky", daysAgo(40), [["2026-10-01", 5], ["2026-12-10", 20], ["2026-12-24", 26]]);
    const [card] = computeCards(base({ accounts: [x], days: 30 }));
    expect(card.followers).toMatchObject({ now: { value: 26, day: "2026-12-24" }, gain: { value: 6, since: "2026-12-10", fromWindowStart: false }, countingSince: "2026-12-10", snapshotsInRange: 2 });
    expect(card.followers.series).toEqual([{ day: "2026-12-10", followers: 20 }, { day: "2026-12-24", followers: 26 }]);
    const [d90] = computeCards(base({ accounts: [x], days: 90 }));
    expect(d90.followers.gain).toMatchObject({ value: 21, since: "2026-10-01" });
  });

  it("one snapshot: a number now but no gain; none: nothing (no 0)", () => {
    const [one] = computeCards(base({ accounts: [acct("c1", "bluesky", "a", NOW, [["2026-12-24", 26]])] }));
    expect(one.followers).toMatchObject({ now: { value: 26, day: "2026-12-24" }, gain: null });
    const [none] = computeCards(base({ accounts: [acct("c2", "bluesky", "b", NOW, [])] }));
    expect(none.followers).toMatchObject({ now: null, gain: null, series: [] });
  });

  it("a card counts only its OWN connection's posts, and a network filter keeps only that network's cards", () => {
    const accounts = [acct("c1", "bluesky", "one", daysAgo(90), []), acct("c2", "bluesky", "two", daysAgo(90), []), acct("cx", "x", "x", daysAgo(90), [])];
    const posts = [post({ connectionId: "c1", publishedAt: daysAgo(3), latest: read(3) }), post({ connectionId: "c2", publishedAt: daysAgo(3), latest: read(10) }), post({ connectionId: "c2", publishedAt: daysAgo(4) })];
    const cards = computeCards(base({ accounts, posts }));
    expect(cards.map((c) => [c.label, c.posts, c.interactions.kind === "number" ? c.interactions.value : null])).toEqual([["one", 1, 3], ["two", 2, 10], ["x", 0, null]]);
    expect(computeCards(base({ accounts, posts, network: "bluesky" })).map((c) => c.label)).toEqual(["one", "two"]);
    expect(computeCards(base({ accounts, posts, network: "x" })).map((c) => c.label)).toEqual(["x"]);
  });

  it("a Bluesky card says Views is not given; an X card (synthetic, read) sums its own views", () => {
    const accounts = [acct("c1", "bluesky", "one", daysAgo(90), []), acct("cx", "x", "x", daysAgo(90), [])];
    const posts = [post({ connectionId: "cx", platform: "x", publishedAt: daysAgo(3), latest: read(1, 0, 0, 0, 400) })];
    const cards = computeCards(base({ accounts, posts, readPlatforms: ["bluesky", "x"] }));
    expect(cards[0].views).toEqual({ kind: "not_given", networks: ["bluesky"] });
    expect(cards[1].views).toMatchObject({ kind: "number", value: 400 });
  });
});

const daysBetween2 = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

// ---- the oracle: an independent, slow reading of the same rules ------------------------------------------------------------------------

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function oracle(i: TotalsInput) {
  const startMs = i.now.getTime() - i.days * DAY;
  const prevMs = i.now.getTime() - 2 * i.days * DAY;
  const wanted = (p: string) => (i.network === "all" ? p === "bluesky" || p === "x" : p === i.network);
  let postsNow = 0;
  let postsBefore = 0;
  const inRange: PostRec[] = [];
  for (const p of i.posts) {
    if (!wanted(p.platform)) continue;
    const t = p.publishedAt.getTime();
    if (t > startMs && t <= i.now.getTime()) {
      postsNow++;
      inRange.push(p);
    } else if (t > prevMs && t <= startMs) postsBefore++;
  }
  const conns = i.accounts.filter((a) => wanted(a.platform));
  const firstDay = conns.length ? Math.min(...conns.map((a) => Math.floor(a.createdAt.getTime() / DAY) * DAY)) : Infinity;
  const comparable = conns.length > 0 && prevMs >= firstDay;

  let inter = 0;
  const cov = { total: 0, counted: 0, tooNew: 0, notReadYet: 0, notReturned: 0, unreadable: 0, noLink: 0, notReadPlatform: 0 };
  for (const p of inRange) {
    cov.total++;
    if (!i.readPlatforms.includes(p.platform)) cov.notReadPlatform++;
    else if (p.latest) {
      cov.counted++;
      inter += p.latest.likes + p.latest.replies + p.latest.reposts + p.latest.quotes;
    } else if (i.now.getTime() - p.publishedAt.getTime() < DAY) cov.tooNew++;
    else if (!p.readable) cov.noLink++;
    else if (p.bad === "unreadable") cov.unreadable++;
    else if (p.bad === "not_returned") cov.notReturned++;
    else cov.notReadYet++;
  }

  let views: number | null = 0;
  let any = false;
  const connectedNets = ["bluesky", "x"].filter((n) => conns.some((a) => a.platform === n));
  const giving = (i.network === "all" ? connectedNets : [i.network]).filter((n) => i.viewPlatforms.includes(n));
  const readGiving = giving.filter((n) => i.readPlatforms.includes(n));
  for (const p of inRange) if (readGiving.includes(p.platform) && p.latest && p.latest.views !== null) { views += p.latest.views; any = true; }
  void any;
  const viewsKind = giving.length === 0 ? "not_given" : readGiving.length === 0 ? "not_read_yet" : "number";

  // followers, day by day
  const first = new Date(startMs).toISOString().slice(0, 10);
  const last = i.now.toISOString().slice(0, 10);
  const perAccount = conns.map((a) => ({ a, rows: a.snapshots.filter((s) => s.day >= first && s.day <= last) }));
  const group = perAccount.filter((x) => x.rows.length >= 2);
  let fol: unknown;
  if (group.length === 0) fol = { kind: "counting_starts" };
  else {
    const starts = group.map((x) => x.rows[0].day).sort();
    const allOnFirst = group.every((x) => x.rows.some((r) => r.day === first));
    const common = allOnFirst ? first : starts[starts.length - 1];
    const spread = (Date.parse(common) - Date.parse(starts[0])) / DAY;
    if (spread > 7) fol = { kind: "different_periods", gains: group.map((x) => x.rows[x.rows.length - 1].followers - x.rows[0].followers) };
    else {
      let sum = 0;
      const out: string[] = [];
      for (const x of group) {
        const row = x.rows.find((r) => r.day === common);
        if (!row) out.push(x.a.label);
        else sum += x.rows[x.rows.length - 1].followers - row.followers;
      }
      fol = { kind: "sum", value: sum, since: common, leftOut: out };
    }
  }
  return { postsNow, postsBefore: comparable ? postsBefore : null, inter, cov, views, viewsKind, fol };
}

describe("the totals against an independent slow implementation (seeded random worlds; design test 5)", () => {
  const platforms = ["bluesky", "x", "linkedin"];
  function world(seed: number): TotalsInput {
    const r = rng(seed);
    const pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)];
    const accounts: AccountRec[] = [];
    const nAcc = 1 + Math.floor(r() * 3);
    for (let k = 0; k < nAcc; k++) {
      const platform = k === 0 ? "bluesky" : pick(["bluesky", "x"]);
      const startAgo = Math.floor(r() * 120);
      const days: Array<[string, number]> = [];
      let v = 50 + Math.floor(r() * 500);
      for (let d = startAgo; d >= 0; d--) {
        if (r() < 0.25) continue; // a day nobody counted
        v += Math.floor(r() * 9) - 3;
        days.push([utcDay(new Date(NOW.getTime() - d * DAY)), Math.max(0, v)]);
      }
      accounts.push(acct(`c${k}`, platform, `acct${k}`, new Date(NOW.getTime() - (startAgo + Math.floor(r() * 5)) * DAY), days));
    }
    const posts: PostRec[] = [];
    const nPosts = Math.floor(r() * 70);
    for (let k = 0; k < nPosts; k++) {
      const platform = pick(platforms);
      const conn = accounts.find((a) => a.platform === platform) ?? accounts[0];
      const ageH = Math.floor(r() * 24 * 200);
      const hasRead = r() < 0.6;
      posts.push(
        post({
          connectionId: conn.connectionId, platform, publishedAt: new Date(NOW.getTime() - ageH * 3_600_000),
          readable: r() < 0.9,
          latest: hasRead && ageH >= 24 ? read(Math.floor(r() * 30), Math.floor(r() * 5), Math.floor(r() * 5), Math.floor(r() * 3), r() < 0.7 ? Math.floor(r() * 5000) : null) : null,
          bad: !hasRead ? pick([null, null, "unreadable", "not_returned"] as const) : null,
        }),
      );
    }
    const readPlatforms = r() < 0.5 ? ["bluesky"] : ["bluesky", "x"];
    return { now: NOW, days: pick([7, 30, 90] as RangeDays[]), network: pick(["all", "bluesky", "x"] as Network[]), posts, accounts, readPlatforms, viewPlatforms: ["x"] };
  }

  it("300 random worlds x every field the page shows: the same numbers", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const input = world(seed);
      const got = computeTotals(input);
      const want = oracle(input);
      const label = `seed ${seed} (${input.days}d, ${input.network})`;
      expect(got.posts.value, label).toBe(want.postsNow);
      expect(got.posts.previous, label).toBe(want.postsBefore);
      expect(got.interactions.coverage, label).toEqual(want.cov);
      expect(got.interactions.kind === "number" ? got.interactions.value : null, label).toBe(want.cov.counted > 0 ? want.inter : null);
      expect(got.views.kind, label).toBe(want.viewsKind);
      if (got.views.kind === "number") expect(got.views.value, label).toBe(want.views);
      const f = want.fol as { kind: string; value?: number; since?: string; leftOut?: string[]; gains?: number[] };
      expect(got.followers.kind, label).toBe(f.kind);
      if (got.followers.kind === "sum") {
        expect([got.followers.value, got.followers.since, got.followers.leftOut.map((l) => l.label)], label).toEqual([f.value, f.since, f.leftOut]);
      }
      if (got.followers.kind === "different_periods") expect(got.followers.accounts.map((a) => a.gain), label).toEqual(f.gains);
      // an invariant of R2: the named parts add up to the whole
      const c = got.interactions.coverage;
      expect(c.counted + c.tooNew + c.notReadYet + c.notReturned + c.unreadable + c.noLink + c.notReadPlatform, label).toBe(c.total);
    }
  });

  it("the random worlds reach every kind of followers tile and every views kind (the oracle is not comparing one shape 300 times)", () => {
    const kinds = new Set<string>();
    const views = new Set<string>();
    for (let seed = 1; seed <= 300; seed++) {
      const t = computeTotals(world(seed));
      kinds.add(t.followers.kind);
      views.add(t.views.kind);
    }
    expect([...kinds].sort()).toEqual(["counting_starts", "different_periods", "sum"]);
    expect([...views].sort()).toEqual(["not_given", "not_read_yet", "number"]);
  });
});

// ---- [S-305 M1] the dates a total of post numbers stands on --------------------------------------------------------------------------------------
describe("[S-305 M1] asOf: the oldest and newest read of the counted posts, and the posts whose numbers are kept after a later bad answer", () => {
  const acc = [acct("c-bsky", "bluesky", "a", daysAgo(200), [])];
  const at = (n: number) => daysAgo(n);

  it("Interactions: the dates of exactly the counted posts of the range; a post with no good read, out of the range or on a network not read adds none", () => {
    const posts = [
      post({ publishedAt: daysAgo(15), latest: read(1, 0, 0, 0, null, at(14)) }),
      post({ publishedAt: daysAgo(12), latest: read(1, 0, 0, 0, null, at(5)) }),
      post({ publishedAt: daysAgo(8), latest: read(1, 0, 0, 0, null, at(7)) }),
      post({ publishedAt: daysAgo(6) }), // never read
      post({ publishedAt: daysAgo(40), latest: read(1, 0, 0, 0, null, at(39)) }), // out of the 30-day range
      post({ publishedAt: daysAgo(3), platform: "x", connectionId: "c-x", latest: read(1, 0, 0, 0, 5, at(100)) }), // X is not read in this build
    ];
    const t = computeTotals(base({ posts, accounts: [...acc, acct("c-x", "x", "x", daysAgo(200), [])] }));
    expect(t.interactions).toMatchObject({ kind: "number", asOf: { posts: 3, oldest: at(14), newest: at(5), keptNotReturned: null, keptUnreadable: null } });
  });

  it("the kept posts: only counted posts whose NEWEST answer was bad; the oldest kept read is the date; a recovered post (laterBad null) is not kept", () => {
    const posts = [
      post({ publishedAt: daysAgo(15), latest: read(40, 0, 0, 0, null, at(14)), laterBad: "not_returned" }),
      post({ publishedAt: daysAgo(14), latest: read(1, 0, 0, 0, null, at(9)), laterBad: "not_returned" }),
      post({ publishedAt: daysAgo(13), latest: read(1, 0, 0, 0, null, at(12)), laterBad: "unreadable" }),
      post({ publishedAt: daysAgo(12), latest: read(7, 0, 0, 0, null, at(5)), laterBad: null }),
    ];
    const t = computeTotals(base({ posts, accounts: acc }));
    expect(t.interactions).toMatchObject({
      value: 49,
      asOf: { posts: 4, oldest: at(14), newest: at(5), keptNotReturned: { posts: 2, oldestRead: at(14) }, keptUnreadable: { posts: 1, oldestRead: at(12) } },
    });
  });

  it("no counted post: no number and no asOf (kind none)", () => {
    const t = computeTotals(base({ posts: [post({ publishedAt: daysAgo(3) })], accounts: acc }));
    expect(t.interactions.kind).toBe("none");
    expect(t.interactions).not.toHaveProperty("asOf");
  });

  it("a card has the dates of ITS posts only", () => {
    const accounts = [acct("c1", "bluesky", "one", daysAgo(90), []), acct("c2", "bluesky", "two", daysAgo(90), [])];
    const posts = [
      post({ connectionId: "c1", publishedAt: daysAgo(12), latest: read(1, 0, 0, 0, null, at(11)) }),
      post({ connectionId: "c2", publishedAt: daysAgo(4), latest: read(1, 0, 0, 0, null, at(2)), laterBad: "not_returned" }),
      post({ connectionId: "c2", publishedAt: daysAgo(5) }),
    ];
    const [one, two] = computeCards(base({ accounts, posts }));
    expect(one.asOf).toEqual({ posts: 1, oldest: at(11), newest: at(11), keptNotReturned: null, keptUnreadable: null });
    expect(two.asOf).toEqual({ posts: 1, oldest: at(2), newest: at(2), keptNotReturned: { posts: 1, oldestRead: at(2) }, keptUnreadable: null });
    expect(computeCards(base({ accounts: [acct("c3", "bluesky", "three", daysAgo(90), [])], posts: [] }))[0].asOf).toBeNull();
  });

  it("a card of a network this build does not read has NO dates, even if a row of numbers exists (its numbers are not on the page, so neither is their date)", () => {
    const accounts = [acct("cx", "x", "x", daysAgo(90), [])];
    const posts = [post({ connectionId: "cx", platform: "x", publishedAt: daysAgo(3), latest: read(1, 0, 0, 0, 9, at(2)) })];
    const [card] = computeCards(base({ accounts, posts })); // readPlatforms: bluesky only
    expect(card.coverage).toMatchObject({ total: 1, counted: 0, notReadPlatform: 1 });
    expect(card.asOf).toBeNull();
    expect(card.interactions.kind).toBe("none");
  });

  it("X views (synthetic): the dates are of the posts that GAVE a view number, not of the ones left out of the Views sum", () => {
    const posts = [
      post({ publishedAt: daysAgo(3), platform: "x", connectionId: "c-x", latest: read(1, 1, 1, 1, 1000, at(2)) }),
      post({ publishedAt: daysAgo(9), platform: "x", connectionId: "c-x", latest: read(2, 0, 0, 0, null, at(8)) }), // no view number
    ];
    const t = computeTotals(base({ posts, accounts: [acct("c-x", "x", "x", daysAgo(200), [])], readPlatforms: ["bluesky", "x"] }));
    expect(t.views).toMatchObject({ kind: "number", value: 1000, viewsMissing: 1, asOf: { posts: 1, oldest: at(2), newest: at(2) } });
    expect(t.interactions).toMatchObject({ asOf: { posts: 2, oldest: at(8), newest: at(2) } });
  });
});
