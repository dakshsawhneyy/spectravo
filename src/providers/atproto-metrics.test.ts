import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeBluesky, type PublicPost } from "@/test-support/fake-bluesky";
import { parsePostsAnswer, readBlueskyFollowers, readBlueskyPosts, strictPostUri } from "./atproto-metrics";

// S-283 R2: the Bluesky analytics reader (design tests 1, 3 (Bluesky half), 10 (reader half), 25; Skeptic checklist K2-free, K6, K13, K19, K25).
// Real HTTP, but only to FakeBluesky on 127.0.0.1: BLUESKY_APPVIEW_URL is set before any read, so nothing here can reach the real host.

const DID = "did:plc:abcdefghijklmnopqrstuvwx";
const OTHER_DID = "did:plc:zyxwvutsrqponmlkjihgfedc";
const uri = (rkey: string, did = DID) => `at://${did}/app.bsky.feed.post/${rkey}`;
const good = (n = 1): PublicPost => ({ likeCount: n, replyCount: n + 1, repostCount: n + 2, quoteCount: n + 3 });

describe("the strict address rule (design 2.1a, test 1)", () => {
  it.each([
    ["a real shape", uri("3kabcdefghij2")],
    ["a record key with every allowed character", uri("A-z_0.9:~x")],
    ["a record key of 512 characters", uri("a".repeat(512))],
    ["a one-character record key", uri("a")],
  ])("accepts %s", (_n, u) => {
    expect(strictPostUri(u, DID)).toBe(true);
  });

  it("accepts a did:web connection (host name of letters, digits, dots, hyphens) for its own posts only", () => {
    expect(strictPostUri("at://did:web:example.com/app.bsky.feed.post/abc", "did:web:example.com")).toBe(true);
    expect(strictPostUri("at://did:web:example.com/app.bsky.feed.post/abc", DID)).toBe(false);
    expect(strictPostUri("at://did:web:ex ample.com/app.bsky.feed.post/abc", "did:web:ex ample.com")).toBe(false);
    expect(strictPostUri("at://did:web:example.com:8080/app.bsky.feed.post/abc", "did:web:example.com:8080")).toBe(false);
  });

  it.each([
    ["a bad record key", uri("not!valid")],
    ["a space in the record key", uri("a b")],
    ["an empty record key", uri("")],
    ["the record key .", uri(".")],
    ["the record key ..", uri("..")],
    ["a record key of 513 characters", uri("a".repeat(513))],
    ["a slash inside the record key", uri("a/b")],
    ["a query", uri("abc") + "?x=1"],
    ["a fragment", uri("abc") + "#top"],
    ["a percent sign", uri("a%2Fb")],
    ["a foreign DID", uri("abc", OTHER_DID)],
    ["a handle in place of the DID", "at://someone.bsky.social/app.bsky.feed.post/abc"],
    ["another collection", `at://${DID}/app.bsky.feed.like/abc`],
    ["no collection", `at://${DID}`],
    ["a non at-uri (https)", `https://bsky.app/profile/${DID}/post/abc`],
    ["a URL that carries another host", `at://evil.example@${DID}/app.bsky.feed.post/abc`],
    ["upper-case did:plc characters", `at://did:plc:ABCDEFGHIJKLMNOPQRSTUVWX/app.bsky.feed.post/abc`],
    ["a did:plc of 23 characters", "at://did:plc:abcdefghijklmnopqrstuvw/app.bsky.feed.post/abc"],
    ["the digits 0, 1, 8, 9 in a did:plc", "at://did:plc:abcdefghijklmnopqrstuv01/app.bsky.feed.post/abc"],
    ["leading space", " " + uri("abc")],
    ["trailing newline", uri("abc") + "\n"],
    ["empty", ""],
  ])("rejects %s", (_n, u) => {
    expect(strictPostUri(u, DID)).toBe(false);
  });

  it("rejects everything when the connection's own id is not a DID", () => {
    expect(strictPostUri(uri("abc", "someone.bsky.social"), "someone.bsky.social")).toBe(false);
    expect(strictPostUri(uri("abc"), "")).toBe(false);
    expect(strictPostUri(123 as unknown as string, DID)).toBe(false);
  });
});

describe("parsePostsAnswer: the strict parse of one answer (design test 1)", () => {
  const A = uri("a1");
  const B = uri("b2");
  const view = (u: string, extra: Record<string, unknown> = {}) => ({ uri: u, likeCount: 1, replyCount: 2, repostCount: 3, quoteCount: 4, ...extra });
  const st = (r: ReturnType<typeof parsePostsAnswer>) => r.rows.map((x) => `${x.uri.slice(-2)}:${x.status}`);

  it("reads all four counts, and an explicit 0 is a 0", () => {
    const r = parsePostsAnswer({ posts: [view(A, { likeCount: 0, replyCount: 0, repostCount: 0, quoteCount: 0 })] }, [A]);
    expect(r.outcome).toBe("ok");
    expect(r.rows[0]).toEqual({ uri: A, status: "read", likes: 0, replies: 0, reposts: 0, quotes: 0, bookmarks: null, views: null });
  });

  it("a post missing ONE count is unreadable for itself; the others of the same answer are stored", () => {
    for (const field of ["likeCount", "replyCount", "repostCount", "quoteCount"]) {
      const bad = view(A);
      delete (bad as Record<string, unknown>)[field];
      const r = parsePostsAnswer({ posts: [bad, view(B)] }, [A, B]);
      expect(r.outcome, field).toBe("ok");
      expect(st(r), field).toEqual(["a1:unreadable", "b2:read"]);
    }
  });

  it.each([
    ["a string", "5"],
    ["a string that looks like HTML", "<b>5</b>"],
    ["a negative number", -1],
    ["a fraction", 1.5],
    ["a number past the exact range (2^53)", 9007199254740992],
    ["a number past the exact range, written as an integer", 9007199254740993],
    ["a huge number", 1e308],
    ["null", null],
    ["a boolean", true],
    ["an array", [1]],
    ["an object", { n: 1 }],
  ])("a count that is %s makes that post unreadable, never 0", (_n, v) => {
    const r = parsePostsAnswer({ posts: [view(A, { likeCount: v }), view(B)] }, [A, B]);
    expect(st(r)).toEqual(["a1:unreadable", "b2:read"]);
    expect(r.rows[0]).not.toHaveProperty("likes");
  });

  it("accepts the biggest exact integer, and reads -0 as 0", () => {
    const r = parsePostsAnswer(JSON.parse(`{"posts":[{"uri":"${A}","likeCount":9007199254740991,"replyCount":-0,"repostCount":0,"quoteCount":0}]}`), [A]);
    expect(r.rows[0]).toMatchObject({ status: "read", likes: 9007199254740991, replies: 0 });
    expect(Object.is((r.rows[0] as { replies: number }).replies, 0)).toBe(true);
  });

  it("ignores viewCount even when present, ignores unknown fields, keeps a valid bookmarkCount and nulls an invalid one", () => {
    const r = parsePostsAnswer({ posts: [view(A, { viewCount: 12345, bookmarkCount: 7, extra: { x: 1 }, labels: [{ val: "!no-unauthenticated" }] }), view(B, { bookmarkCount: "7" })] }, [A, B]);
    expect(r.rows[0]).toMatchObject({ status: "read", bookmarks: 7, views: null });
    expect(r.rows[1]).toMatchObject({ status: "read", bookmarks: null, views: null });
    expect(JSON.stringify(r.rows)).not.toContain("12345");
  });

  it("matches by exact address: a different spelling is not the post", () => {
    const r = parsePostsAnswer({ posts: [view(A.toUpperCase()), view(B)] }, [A, B]);
    expect(st(r)).toEqual(["a1:not_returned", "b2:read"]);
  });

  it("an address that is absent is not_returned (not a 0, not a deletion claim); an answer with no posts at all is ok", () => {
    const r = parsePostsAnswer({ posts: [] }, [A, B]);
    expect(r).toMatchObject({ outcome: "ok", returned: 0, read: 0 });
    expect(st(r)).toEqual(["a1:not_returned", "b2:not_returned"]);
  });

  it("the same post twice: identical copies are one post, different numbers are unreadable", () => {
    expect(st(parsePostsAnswer({ posts: [view(A), view(A)] }, [A]))).toEqual(["a1:read"]);
    expect(st(parsePostsAnswer({ posts: [view(A), view(A, { likeCount: 99 })] }, [A]))).toEqual(["a1:unreadable"]);
  });

  it("returned posts none of which is readable: the WHOLE call is unreadable and the per-post rows are kept (H6)", () => {
    const r = parsePostsAnswer({ posts: [view(A, { likeCount: "x" })] }, [A, B]);
    expect(r.outcome).toBe("unreadable");
    expect(st(r)).toEqual(["a1:unreadable", "b2:not_returned"]);
  });

  it.each([
    ["not an object", [1, 2]],
    ["null", null],
    ["a string", "<html>"],
    ["no posts field", { error: "x" }],
    ["posts that is not an array", { posts: {} }],
    ["posts of a renamed field: the uri key is called something else", { posts: [{ postUri: A, likeCount: 1, replyCount: 1, repostCount: 1, quoteCount: 1 }] }],
    ["posts that are all other people's (none of the asked addresses)", { posts: [view(uri("zz", OTHER_DID))] }],
    ["posts that are not objects", { posts: [1, "a", null] }],
  ])("%s: the whole call is unreadable and NOTHING is stored (so a changed answer cannot turn posts into 'deleted')", (_n, body) => {
    expect(parsePostsAnswer(body, [A, B])).toEqual({ outcome: "unreadable", rows: [], returned: 0, read: 0 });
  });

  it("an entry that is not an object, or has no uri, is ignored next to good ones", () => {
    const r = parsePostsAnswer({ posts: [null, 7, { likeCount: 1 }, view(A)] }, [A, B]);
    expect(st(r)).toEqual(["a1:read", "b2:not_returned"]);
  });
});

describe("the reader against FakeBluesky over real HTTP", () => {
  const fake = new FakeBluesky();
  const decoy = new FakeBluesky(); // stands for the PDS: it must never see a read
  const saved = { appview: process.env.BLUESKY_APPVIEW_URL, service: process.env.BLUESKY_SERVICE_URL };

  beforeAll(async () => {
    await fake.start();
    await decoy.start();
    process.env.BLUESKY_APPVIEW_URL = fake.url;
    process.env.BLUESKY_SERVICE_URL = decoy.url;
  });
  afterAll(async () => {
    if (saved.appview === undefined) delete process.env.BLUESKY_APPVIEW_URL;
    else process.env.BLUESKY_APPVIEW_URL = saved.appview;
    if (saved.service === undefined) delete process.env.BLUESKY_SERVICE_URL;
    else process.env.BLUESKY_SERVICE_URL = saved.service;
    await fake.stop();
    await decoy.stop();
  });
  beforeEach(() => {
    fake.requests.length = 0;
    decoy.requests.length = 0;
    fake.publicPosts.clear();
    fake.publicProfiles.clear();
    fake.publicAccountStates.clear();
    fake.publicScript.length = 0;
    fake.publicHook = null;
  });

  const seed = (n: number, prefix = "p") => {
    const list: string[] = [];
    for (let i = 0; i < n; i++) {
      const u = uri(`${prefix}${String(i).padStart(3, "0")}`);
      fake.publicPosts.set(u, good(i));
      list.push(u);
    }
    return list;
  };

  it("reads 30 posts in two calls (25 + 5), sends no login of any kind, and puts every value in the query string only", async () => {
    const list = seed(30);
    const r = await readBlueskyPosts({ did: DID, addresses: list });
    expect(r.calls.map((c) => [c.outcome, c.asked, c.returned, c.read, c.httpStatus])).toEqual([["ok", 25, 25, 25, 200], ["ok", 5, 5, 5, 200]]);
    expect(r.rows.filter((x) => x.status === "read")).toHaveLength(30);
    expect(r.rows[3]).toMatchObject({ uri: list[3], likes: 3, replies: 4, reposts: 5, quotes: 6 });
    const reqs = fake.publicRequests("getPosts");
    expect(reqs).toHaveLength(2);
    for (const q of reqs) {
      expect(q.method).toBe("GET");
      expect(q.authorization).toBeNull();
      expect(q.body).toBeNull();
      const u = new URL(q.path, "http://x");
      expect(u.pathname).toBe("/xrpc/app.bsky.feed.getPosts");
      expect([...u.searchParams.keys()].every((k) => k === "uris")).toBe(true);
    }
    expect(new URL(reqs[0].path, "http://x").searchParams.getAll("uris")).toEqual(list.slice(0, 25));
    expect(decoy.requests).toEqual([]); // BLUESKY_SERVICE_URL (the PDS) is never used for a read
  });

  // [S-299, design 5.4] the worker's stop flag is checked BEFORE every platform call, so a queue of calls can never outlast the 20 s drain. The reservation
  // was made already, so the FIRST call of a read is always made (the call in flight finishes); no call after it starts once the flag is up.
  describe("a stop flag between the calls (worker shutdown)", () => {
    it("the flag goes up after the first of two calls: that call finished, the second is never sent, its addresses are `notReached`, no row for them", async () => {
      const list = seed(30);
      let up = false;
      fake.publicHook = () => {
        up = true; // the flag goes up while the first call is in flight
        return undefined;
      };
      const r = await readBlueskyPosts({ did: DID, addresses: list, shouldStop: () => up });
      expect(r.calls).toHaveLength(1);
      expect(fake.publicRequests("getPosts")).toHaveLength(1);
      expect(r.rows.filter((x) => x.status === "read")).toHaveLength(25);
      expect(r.notReached).toEqual(list.slice(25));
      expect(r.stoppedBy).toBeNull();
    });
    it("the flag is already up before the FIRST call: that first call is still made (the reservation was committed), none after it", async () => {
      const list = seed(30);
      const r = await readBlueskyPosts({ did: DID, addresses: list, shouldStop: () => true });
      expect(r.calls).toHaveLength(1);
      expect(r.notReached).toHaveLength(5);
    });
    it("no flag: both calls are made (the option changes nothing by itself)", async () => {
      const r = await readBlueskyPosts({ did: DID, addresses: seed(30), shouldStop: () => false });
      expect(r.calls).toHaveLength(2);
      expect(r.notReached).toEqual([]);
    });
    it("a halving 400 also stops between its calls: the left half was asked, the right half is not reached", async () => {
      const list = seed(4);
      let up = false;
      fake.publicHook = () => {
        up = true;
        return { status: 400, body: { error: "InvalidRequest", message: "bad" }, route: "getPosts" };
      };
      const r = await readBlueskyPosts({ did: DID, addresses: list, shouldStop: () => up });
      expect(r.calls).toHaveLength(1); // the 400 of the whole batch; the halves were never asked
      expect(r.notReached).toEqual(list);
    });
  });

  it("a post the host does not return is not_returned; its neighbours are read; the answer is ok", async () => {
    const [a, b] = seed(2);
    const gone = uri("gone");
    const r = await readBlueskyPosts({ did: DID, addresses: [a, gone, b] });
    expect(r.rows.map((x) => x.status)).toEqual(["read", "not_returned", "read"]);
    expect(r.calls[0]).toMatchObject({ outcome: "ok", asked: 3, returned: 2, read: 2 });
  });

  it("an answer that leaves every asked post out is ok with only not_returned rows", async () => {
    const r = await readBlueskyPosts({ did: DID, addresses: [uri("gone1"), uri("gone2")] });
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]).toMatchObject({ outcome: "ok", asked: 2, returned: 0, read: 0 });
    expect(r.rows.map((x) => x.status)).toEqual(["not_returned", "not_returned"]);
    expect(r.stoppedBy).toBeNull();
  });

  it("viewCount in the answer is ignored; a count missing from one post leaves that post unreadable, the other is stored", async () => {
    const [a, b] = seed(2);
    fake.publicPosts.set(a, { ...good(1), viewCount: 999 });
    fake.publicPosts.set(b, { likeCount: 1, replyCount: 1, repostCount: 1 }); // no quoteCount
    const r = await readBlueskyPosts({ did: DID, addresses: [a, b] });
    expect(r.rows[0]).toMatchObject({ status: "read", views: null });
    expect(r.rows[1]).toEqual({ uri: b, status: "unreadable" });
    expect(r.calls[0].outcome).toBe("ok");
  });

  it("addresses that fail the strict rule are never sent (no link to read) and do not hold up the others", async () => {
    const [a, b] = seed(2);
    const bad = [uri("not!valid"), "at://someone.bsky.social/app.bsky.feed.post/abc", uri("abc", OTHER_DID), "https://evil.example/x", `at://${DID}/app.bsky.feed.post/..`];
    const r = await readBlueskyPosts({ did: DID, addresses: [bad[0], a, bad[1], b, ...bad.slice(2)] });
    expect(r.noLink).toEqual(bad);
    expect(r.rows.map((x) => x.status)).toEqual(["read", "read"]);
    expect(r.calls).toHaveLength(1);
    const sent = fake.publicRequests("getPosts").map((q) => q.path).join("\n");
    for (const u of bad) expect(sent).not.toContain(encodeURIComponent(u));
  });

  it("an address cannot steer the request: even a nasty-looking one only ever reaches the fixed host", async () => {
    const tricky = [`at://${DID}/app.bsky.feed.post/..%2F..%2Fx`, `at://${DID}@evil.example/app.bsky.feed.post/a`, `at://${DID}/app.bsky.feed.post/a?host=evil.example`];
    const r = await readBlueskyPosts({ did: DID, addresses: tricky });
    expect(r.noLink).toEqual(tricky);
    expect(fake.requests).toEqual([]);
    expect(decoy.requests).toEqual([]);
  });

  it("duplicates are asked once", async () => {
    const [a] = seed(1);
    const r = await readBlueskyPosts({ did: DID, addresses: [a, a, a] });
    expect(r.calls[0].asked).toBe(1);
    expect(r.rows).toHaveLength(1);
  });

  describe("a 400 on a batch is halved (F1): the bad address ends alone", () => {
    const POISON = uri("poison");
    const poisonHook = () => {
      fake.publicHook = (route, url) => (route === "getPosts" && url.searchParams.getAll("uris").includes(POISON) ? { status: 400, body: { error: "InvalidRequest", message: "bad" } } : undefined);
    };

    it("one bad address among 8: 7 posts read, the bad one unreadable for itself, 7 calls, outcome ok at the connection level", async () => {
      const list = seed(8);
      const withPoison = [...list.slice(0, 4), POISON, ...list.slice(4)].slice(0, 8);
      poisonHook();
      const r = await readBlueskyPosts({ did: DID, addresses: withPoison });
      expect(r.calls).toHaveLength(7);
      expect(r.rows.filter((x) => x.status === "read")).toHaveLength(7);
      expect(r.rows.find((x) => x.uri === POISON)).toEqual({ uri: POISON, status: "unreadable" });
      expect(r.stoppedBy).toBeNull();
      // the calls that only halved are in the log with 400 and the word unreadable, but they do not move the schedule
      const halves = r.calls.filter((c) => c.httpStatus === 400);
      expect(halves.length).toBeGreaterThan(0);
      for (const c of halves) expect(c).toMatchObject({ outcome: "unreadable", countsForState: false, returned: 0 });
      for (const c of r.calls.filter((c) => c.httpStatus === 200)) expect(c.countsForState).toBe(true);
    });

    it("one bad address among 25, at ANY position: every good post read, never more than 11 calls (design measured 11), so inside the 12-call bound", async () => {
      const list = seed(24);
      poisonHook();
      let most = 0;
      for (let at = 0; at < 25; at++) {
        fake.requests.length = 0;
        const r = await readBlueskyPosts({ did: DID, addresses: [...list.slice(0, at), POISON, ...list.slice(at)] });
        most = Math.max(most, r.calls.length);
        expect(r.rows.filter((x) => x.status === "read"), `position ${at}`).toHaveLength(24);
        expect(r.rows.find((x) => x.uri === POISON), `position ${at}`).toEqual({ uri: POISON, status: "unreadable" });
        expect(r.notReached).toEqual([]);
      }
      expect(most).toBe(11);
    });

    it("never more than 12 calls in a tick: what is not reached stays due (one bad address in EVERY batch of 25, so answers keep coming and the tick is not a systemic 400)", async () => {
      const list = seed(100);
      const poisons = new Set([list[3], list[30], list[55], list[90]]);
      fake.publicHook = (route, url) => (route === "getPosts" && url.searchParams.getAll("uris").some((u) => poisons.has(u)) ? { status: 400, body: { error: "InvalidRequest", message: "bad" } } : undefined);
      const r = await readBlueskyPosts({ did: DID, addresses: list });
      expect(r.calls).toHaveLength(12);
      expect(fake.publicRequests("getPosts")).toHaveLength(12);
      expect(r.notReached.length).toBeGreaterThan(0);
      const covered = new Set([...r.rows.map((x) => x.uri), ...r.notReached]);
      // every address is accounted for exactly once: read, isolated as unreadable, or still due
      expect(covered.size).toBe(100);
      expect(r.rows.length + r.notReached.length).toBe(100);
      expect(r.stoppedBy).toBeNull();
    });

    it("a 400 on a single address is that post's problem, never the connection's rejected", async () => {
      fake.publicHook = (route) => (route === "getPosts" ? { status: 400, body: { error: "InvalidRequest", message: "x" } } : undefined);
      const r = await readBlueskyPosts({ did: DID, addresses: [uri("solo")] });
      expect(r.rows).toEqual([{ uri: uri("solo"), status: "unreadable" }]);
      expect(r.calls).toEqual([expect.objectContaining({ outcome: "unreadable", httpStatus: 400, asked: 1, countsForState: false })]);
      expect(r.stoppedBy).toBeNull();
    });

    describe("[S-284 L1] a SYSTEMIC 400 (no 200 at all in the tick, two or more addresses isolated): one whole-call unreadable, no per-post rows", () => {
      const every400 = () => {
        fake.publicHook = (route) => (route === "getPosts" ? { status: 400, body: { error: "InvalidRequest", message: "Error: Params must have the property \"uris\"" } } : undefined);
      };

      it("30 due posts, every getPosts answers 400: NO post gets an unreadable row (no slot is closed), exactly ONE call counts for the schedule, the tick ends as unreadable", async () => {
        every400();
        const r = await readBlueskyPosts({ did: DID, addresses: seed(30) });
        expect(r.rows).toEqual([]);
        expect(r.stoppedBy).toBe("unreadable");
        const counting = r.calls.filter((c) => c.countsForState);
        expect(counting).toEqual([expect.objectContaining({ kind: "posts", outcome: "unreadable", httpStatus: 400, returned: 0, read: 0 })]);
        expect(r.calls.length).toBeLessThanOrEqual(12);
        expect(r.calls.every((c) => c.outcome === "unreadable" && c.httpStatus === 400)).toBe(true);
      });

      it("two addresses, both 400, nothing else answered: the same (the second isolated 400 is the evidence)", async () => {
        every400();
        const r = await readBlueskyPosts({ did: DID, addresses: seed(2) });
        expect(r.rows).toEqual([]);
        expect(r.calls.filter((c) => c.countsForState)).toHaveLength(1);
        expect(r.stoppedBy).toBe("unreadable");
      });

      it("one bad address among others stays that post's problem: the 200s prove the host is fine, so the row is written and nothing counts as a whole-call unreadable", async () => {
        const POISON = uri("poison2");
        fake.publicHook = (route, url) => (route === "getPosts" && url.searchParams.getAll("uris").includes(POISON) ? { status: 400, body: { error: "InvalidRequest", message: "bad" } } : undefined);
        const list = seed(6);
        const r = await readBlueskyPosts({ did: DID, addresses: [...list.slice(0, 3), POISON, ...list.slice(3)] });
        expect(r.rows.find((x) => x.uri === POISON)).toEqual({ uri: POISON, status: "unreadable" });
        expect(r.rows.filter((x) => x.status === "read")).toHaveLength(6);
        expect(r.stoppedBy).toBeNull();
        expect(r.calls.filter((c) => c.countsForState && c.outcome === "unreadable")).toEqual([]);
      });

      it("a 200 earlier in the same tick also proves the host works: later 400s are per-post rows (the old rule), not a whole-call unreadable", async () => {
        const list = seed(30); // batch 1 of 25 answers, batch 2 (5 addresses) is a 400 on every call
        const second = new Set(list.slice(25));
        fake.publicHook = (route, url) => (route === "getPosts" && url.searchParams.getAll("uris").some((u) => second.has(u)) ? { status: 400, body: { error: "InvalidRequest", message: "bad" } } : undefined);
        const r = await readBlueskyPosts({ did: DID, addresses: list });
        expect(r.rows.filter((x) => x.status === "read")).toHaveLength(25);
        expect(r.rows.filter((x) => x.status === "unreadable").map((x) => x.uri).sort()).toEqual([...second].sort());
        expect(r.stoppedBy).toBeNull();
      });
    });
  });

  describe("the closed outcomes of a posts call (design test 3, Bluesky half)", () => {
    const addresses = () => seed(3);
    const outcome = async (answer: Parameters<typeof fake.publicScript.push>[0]) => {
      const list = addresses();
      fake.publicScript.push(answer);
      const r = await readBlueskyPosts({ did: DID, addresses: list });
      return r;
    };

    it.each([
      [500, "server_error"],
      [502, "server_error"],
      [503, "server_error"],
      [401, "rejected"],
      [403, "rejected"],
      [404, "rejected"],
      [410, "rejected"],
      [429, "rate_limited"],
    ])("HTTP %i is %s, ends the tick, stores no post row and keeps the addresses due", async (status, word) => {
      const r = await outcome({ status, body: { error: "Whatever", message: "secret platform text" } });
      expect(r.calls).toEqual([expect.objectContaining({ outcome: word, httpStatus: status, asked: 3, returned: 0, read: 0, countsForState: true })]);
      expect(r.stoppedBy).toBe(word);
      expect(r.rows).toEqual([]);
      expect(r.notReached).toHaveLength(3);
      expect(JSON.stringify(r)).not.toContain("secret platform text"); // R11: a platform's own text is never kept
    });

    it.each([301, 302, 307, 308])("HTTP %i is unreachable and the redirect is not followed", async (status) => {
      const r = await outcome({ status, headers: { location: `${decoy.url}/xrpc/app.bsky.feed.getPosts` }, body: {} });
      expect(r.calls[0]).toMatchObject({ outcome: "unreachable", httpStatus: status });
      expect(decoy.requests).toEqual([]);
    });

    it("a dropped connection is unreachable (no status)", async () => {
      const r = await outcome("drop");
      expect(r.calls[0]).toMatchObject({ outcome: "unreachable", httpStatus: null });
      expect(r.stoppedBy).toBe("unreachable");
    });

    it("a 429 carries the reset time of either header name, and ignores a missing, past or absurd one", async () => {
      const soon = Math.floor(Date.now() / 1000) + 600;
      const a = await outcome({ status: 429, headers: { "ratelimit-reset": String(soon) }, body: {} });
      expect(a.calls[0].resetAt?.getTime()).toBe(soon * 1000);
      const b = await outcome({ status: 429, headers: { "x-rate-limit-reset": String(soon) }, body: {} });
      expect(b.calls[0].resetAt?.getTime()).toBe(soon * 1000);
      for (const v of [undefined, String(Math.floor(Date.now() / 1000) - 600), String(Math.floor(Date.now() / 1000) + 90 * 86400), "soon", "-5", "1e9", ""]) {
        const c = await outcome({ status: 429, headers: v === undefined ? {} : { "ratelimit-reset": v }, body: {} });
        expect(c.calls[0], String(v)).toMatchObject({ outcome: "rate_limited", resetAt: null });
      }
    });

    it.each([
      ["html", { status: 200, raw: "<html><body>Maintenance</body></html>", headers: { "content-type": "text/html" } }],
      ["an empty body", { status: 200, raw: "" }],
      ["JSON that is not an answer", { status: 200, body: { error: "InvalidRequest" } }],
      ["a 2xx that is not 200", { status: 204, raw: "" }],
      ["a body past the size bound", { status: 200, raw: `{"posts":[],"pad":"${"x".repeat(2_100_000)}"}` }],
    ])("a 200-ish answer that is %s is a whole-call unreadable that stores nothing", async (_n, answer) => {
      const r = await outcome(answer as never);
      expect(r.calls).toEqual([expect.objectContaining({ outcome: "unreadable", countsForState: true, returned: 0, read: 0 })]);
      expect(r.rows).toEqual([]);
      expect(r.stoppedBy).toBe("unreadable");
    });

    it("every post of the answer unreadable (a renamed field): whole-call unreadable WITH its per-post rows, and the next batch is NOT sent", async () => {
      const list = seed(60);
      for (const u of list) fake.publicPosts.set(u, { extra: { likes: 1, replies: 1, reposts: 1, quotes: 1 } }); // no *Count fields at all
      const r = await readBlueskyPosts({ did: DID, addresses: list });
      expect(r.calls).toHaveLength(1);
      expect(r.calls[0]).toMatchObject({ outcome: "unreadable", httpStatus: 200, asked: 25, returned: 25, read: 0, countsForState: true });
      expect(r.rows).toHaveLength(25);
      expect(r.rows.every((x) => x.status === "unreadable")).toBe(true);
      expect(r.stoppedBy).toBe("unreadable");
      expect(r.notReached).toHaveLength(35);
    });

    it("a failure in the second batch keeps what the first one read", async () => {
      const list = seed(30);
      fake.publicHook = (route, url) => (route === "getPosts" && url.searchParams.getAll("uris").length === 5 ? { status: 503, body: {} } : undefined);
      const r = await readBlueskyPosts({ did: DID, addresses: list });
      expect(r.calls.map((c) => c.outcome)).toEqual(["ok", "server_error"]);
      expect(r.rows).toHaveLength(25);
      expect(r.notReached).toEqual(list.slice(25));
      expect(r.stoppedBy).toBe("server_error");
    });
  });

  describe("followers: getProfile", () => {
    const read = () => readBlueskyFollowers({ did: DID });

    it("reads followersCount, with the DID in the query only, no login, and ignores labels", async () => {
      fake.publicProfiles.set(DID, { followersCount: 1234, extra: { labels: [{ val: "!no-unauthenticated", src: DID }] } });
      const r = await read();
      expect(r.followers).toBe(1234);
      expect(r.call).toMatchObject({ kind: "followers", outcome: "ok", httpStatus: 200, asked: 1, returned: 1, read: 1, countsForState: true });
      const q = fake.publicRequests("getProfile");
      expect(q).toHaveLength(1);
      expect(q[0].authorization).toBeNull();
      expect(new URL(q[0].path, "http://x").searchParams.get("actor")).toBe(DID);
      expect(decoy.requests).toEqual([]);
    });

    it("a count of 0 is a 0 (an explicit zero is real), a missing or wrongly typed one is unreadable and never 0", async () => {
      fake.publicProfiles.set(DID, { followersCount: 0 });
      expect((await read()).followers).toBe(0);
      for (const bad of [undefined, "12", -3, 1.5, null, 1e30, [1]]) {
        fake.publicProfiles.set(DID, { followersCount: bad });
        const r = await read();
        expect(r.followers, String(bad)).toBeNull();
        expect(r.call.outcome, String(bad)).toBe("unreadable");
      }
    });

    it("an answer about ANOTHER account (a different or missing `did`) is unreadable: a follower count that is not ours is never stored", async () => {
      for (const extra of [{ did: OTHER_DID }, { did: undefined }, { did: 7 }]) {
        fake.publicProfiles.set(DID, { followersCount: 55, extra });
        const r = await read();
        expect(r.followers, JSON.stringify(extra)).toBeNull();
        expect(r.call.outcome).toBe("unreadable");
      }
    });

    it("the 400s are told apart by the answer's error NAME", async () => {
      fake.publicAccountStates.set(DID, "deactivated");
      expect((await read()).call).toMatchObject({ outcome: "account_deactivated", httpStatus: 400, countsForState: true });
      fake.publicAccountStates.set(DID, "takedown");
      expect((await read()).call).toMatchObject({ outcome: "account_suspended", httpStatus: 400 });
      fake.publicAccountStates.delete(DID); // an unknown DID: InvalidRequest "Profile not found"
      expect((await read()).call).toMatchObject({ outcome: "account_not_found", httpStatus: 400 });
    });

    it.each([
      ["another InvalidRequest message", { status: 400, body: { error: "InvalidRequest", message: "Something else" } }],
      ["InvalidRequest with no message", { status: 400, body: { error: "InvalidRequest" } }],
      ["another error name", { status: 400, body: { error: "AccountSomethingNew", message: "Profile not found" } }],
      ["a 400 that is not JSON", { status: 400, raw: "<html>bad</html>" }],
      ["a 400 with a JSON array", { status: 400, raw: "[1]" }],
      ["a 401", { status: 401, body: {} }],
      ["a 403", { status: 403, body: {} }],
      ["a 404", { status: 404, body: {} }],
    ])("%s is rejected", async (_n, answer) => {
      fake.publicScript.push(answer);
      expect((await read()).call.outcome).toBe("rejected");
    });

    it("the error name is compared, never stored: nothing of the answer's text is in the result", async () => {
      fake.publicScript.push({ status: 400, body: { error: "AccountDeactivated", message: "Account is deactivated: details-that-must-not-be-kept" } });
      expect(JSON.stringify(await read())).not.toContain("details-that-must-not-be-kept");
    });

    it.each([
      [429, "rate_limited"],
      [500, "server_error"],
      [503, "server_error"],
      [302, "unreachable"],
    ])("HTTP %i is %s", async (status, word) => {
      fake.publicScript.push({ status, body: {}, headers: status === 302 ? { location: decoy.url } : {} });
      expect((await read()).call).toMatchObject({ outcome: word, httpStatus: status });
    });

    it("html at HTTP 200 is unreadable; a dropped connection is unreachable", async () => {
      fake.publicScript.push({ status: 200, raw: "<html>" });
      expect((await read()).call.outcome).toBe("unreadable");
      fake.publicScript.push("drop");
      expect((await read()).call).toMatchObject({ outcome: "unreachable", httpStatus: null });
    });

    it("a connection id that is not a DID is never sent anywhere", async () => {
      const r = await readBlueskyFollowers({ did: "someone.bsky.social" });
      expect(r.call.outcome).toBe("rejected");
      expect(fake.requests).toEqual([]);
    });
  });
});
