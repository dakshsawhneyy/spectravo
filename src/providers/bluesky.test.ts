import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeBluesky } from "@/test-support/fake-bluesky";
import { blueskyProvider, classifyCreateRecord, classifyThrown, countGraphemes, normalizeHandle } from "./bluesky";
import { ProviderTimeoutError } from "@/lib/provider-http";
import type { Credentials } from "./types";

const fake = new FakeBluesky();
beforeAll(async () => {
  await fake.start();
  process.env.BLUESKY_SERVICE_URL = fake.url;
});
afterAll(() => fake.stop());
beforeEach(() => {
  fake.records.clear();
  fake.requests.length = 0;
  fake.createRecordBehavior = "ok";
  fake.expiredAccess.clear();
});

const expect_ = { did: "did:plc:abc", rkey: "3kaaaaaaaaaaa", handle: "me.test" };
const uri = "at://did:plc:abc/app.bsky.feed.post/3kaaaaaaaaaaa";

describe("error classification contract (createRecord)", () => {
  it("200 with our record's uri -> succeeded, with a bsky.app link built from handle + rkey", () => {
    expect(classifyCreateRecord(200, { uri }, expect_)).toEqual({
      outcome: "succeeded",
      externalPostId: uri,
      externalUrl: "https://bsky.app/profile/me.test/post/3kaaaaaaaaaaa",
    });
  });

  it("200 we cannot read -> unknown (it may well be posted)", () => {
    expect(classifyCreateRecord(200, {}, expect_).outcome).toBe("unknown");
    expect(classifyCreateRecord(200, { uri: "at://someone-else/x/y" }, expect_).outcome).toBe("unknown");
  });

  // The ONLY statuses that prove "nothing was posted": complete answers 400/401/403/413/429.
  it.each([400, 401, 403, 413, 429])("HTTP %i -> failed", (status) => {
    const r = classifyCreateRecord(status, { error: "InvalidRequest", message: "bad" }, expect_);
    expect(r.outcome).toBe("failed");
  });

  // Everything else must stay 'unknown': a retry after a misjudged success is a double post.
  it.each([300, 301, 302, 304, 404, 405, 408, 409, 418, 500, 501, 502, 503, 504, 520, 522, 524, 599])(
    "HTTP %i -> unknown, never failed",
    (status) => {
      expect(classifyCreateRecord(status, { error: "X" }, expect_).outcome).toBe("unknown");
    },
  );

  it("'record already exists' is unknown (an earlier try with the same key landed)", () => {
    expect(classifyCreateRecord(400, { error: "InvalidRequest", message: "Record already exists" }, expect_).outcome).toBe("unknown");
  });

  it("expired token (HTTP 400 ExpiredToken, as the real PDS answers) asks for a renewal, not a failure", () => {
    expect(classifyCreateRecord(400, { error: "ExpiredToken" }, expect_)).toEqual({ outcome: "auth_expired" });
    expect(classifyCreateRecord(401, { error: "ExpiredToken" }, expect_)).toEqual({ outcome: "auth_expired" });
    expect(classifyCreateRecord(403, { error: "ExpiredToken" }, expect_)).toEqual({ outcome: "auth_expired" });
  });

  it("a 5xx is never read as 'refused', even if the body names ExpiredToken", () => {
    expect(classifyCreateRecord(500, { error: "ExpiredToken" }, expect_).outcome).toBe("unknown");
  });

  it("plain 401/403 without the ExpiredToken name are failures, not renewals", () => {
    for (const status of [401, 403]) {
      const r = classifyCreateRecord(status, { error: "InvalidToken" }, expect_);
      expect(r.outcome).toBe("failed");
    }
  });

  it("timeouts and network errors -> unknown", () => {
    expect(classifyThrown(new ProviderTimeoutError("http://x/y", 12000)).outcome).toBe("unknown");
    expect(classifyThrown(new TypeError("fetch failed")).outcome).toBe("unknown");
    expect(classifyThrown(Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" })).outcome).toBe("unknown");
  });

  it("a failed message never contains more than a short server sentence", () => {
    const r = classifyCreateRecord(400, { error: "InvalidRequest", message: "x".repeat(5000) }, expect_);
    expect(r.outcome === "failed" && r.message.length < 400).toBe(true);
  });
});

describe("publish() over real HTTP", () => {
  const creds = (): Credentials => {
    const t = fake.newTokens();
    return { accessToken: t.accessJwt, refreshToken: t.refreshJwt, accountId: fake.did, accountLabel: fake.handle };
  };
  const run = (c: Credentials, text = "hello world", key = blueskyProvider.newPlatformKey()) => {
    const saved: Credentials[] = [];
    return blueskyProvider
      .publish({ credentials: c, text, platformKey: key, onCredentialsRefreshed: async (n) => void saved.push(n) })
      .then((outcome) => ({ outcome, saved, key }));
  };

  it("sends OUR rkey and returns the link", async () => {
    const { outcome, key } = await run(creds());
    expect(outcome.outcome).toBe("succeeded");
    expect(fake.records.has(key)).toBe(true);
    const sent = fake.requests.find((r) => r.path.endsWith("createRecord"))!.body as { rkey: string; collection: string; repo: string };
    expect(sent.rkey).toBe(key);
    expect(sent.collection).toBe("app.bsky.feed.post");
    expect(sent.repo).toBe(fake.did);
    if (outcome.outcome === "succeeded") expect(outcome.externalUrl).toBe(`https://bsky.app/profile/fake.test/post/${key}`);
  });

  it("400 invalid record -> failed with a plain sentence that says nothing was posted", async () => {
    fake.createRecordBehavior = { status: 400, body: { error: "InvalidRequest", message: "Invalid record" } };
    const { outcome } = await run(creds());
    expect(outcome.outcome).toBe("failed");
    if (outcome.outcome === "failed") expect(outcome.message).toMatch(/Nothing was posted/);
  });

  it("500 -> unknown (and the record was in fact saved: this is the double-post trap)", async () => {
    fake.createRecordBehavior = "store-then-500";
    const { outcome, key } = await run(creds());
    expect(outcome.outcome).toBe("unknown");
    expect(fake.records.has(key)).toBe(true);
  });

  it("connection dropped mid-request -> unknown", async () => {
    fake.createRecordBehavior = "store-then-drop";
    expect((await run(creds())).outcome.outcome).toBe("unknown");
  });

  it("hung platform -> unknown after the 12 s limit", async () => {
    fake.createRecordBehavior = "store-then-hang";
    const t0 = Date.now();
    const { outcome } = await run(creds());
    expect(outcome.outcome).toBe("unknown");
    if (outcome.outcome === "unknown") expect(outcome.code).toBe("timeout");
    expect(Date.now() - t0).toBeLessThan(14_000);
  }, 20_000);

  it("expired access token: renews once, saves the new tokens BEFORE using them, re-sends the SAME key", async () => {
    const c = creds();
    fake.expiredAccess.add(c.accessToken);
    const { outcome, saved, key } = await run(c);
    expect(outcome.outcome).toBe("succeeded");
    expect(saved).toHaveLength(1);
    expect(saved[0].accessToken).not.toBe(c.accessToken);
    const creates = fake.requests.filter((r) => r.path.endsWith("createRecord"));
    expect(creates).toHaveLength(2);
    expect((creates[0].body as { rkey: string }).rkey).toBe(key);
    expect((creates[1].body as { rkey: string }).rkey).toBe(key);
    expect(creates[1].authorization).toBe(`Bearer ${saved[0].accessToken}`);
  });

  it("expired access token and the refresh token is no longer valid -> failed, 'reconnect', nothing posted", async () => {
    const c = creds();
    fake.expiredAccess.add(c.accessToken);
    fake.validRefresh.clear();
    const { outcome } = await run(c);
    expect(outcome.outcome).toBe("failed");
    if (outcome.outcome === "failed") expect(outcome.code).toBe("reconnect_needed");
    expect(fake.records.size).toBe(0);
  });

  // M-1: these go through REAL HTTP (fake server -> providerFetch -> publish -> classifier).
  // The fake's /elsewhere answers 400 InvalidRequest, so if redirects were ever followed
  // again the result would flip to a (wrong) "failed" AND /elsewhere would show up in
  // fake.requests. A redirect proves nothing about whether the post is live.
  it.each([301, 302, 303, 307, 308])("a REAL HTTP %i redirect -> unknown, never failed, and it is not followed", async (status) => {
    fake.createRecordBehavior = { status, headers: { location: "/elsewhere" } };
    const { outcome } = await run(creds());
    expect(outcome.outcome).toBe("unknown");
    if (outcome.outcome === "unknown") expect(outcome.code).toBe(`http_${status}`);
    expect(fake.requests.map((r) => r.path)).not.toContain("/elsewhere");
    expect(fake.requests.filter((r) => r.path.endsWith("createRecord"))).toHaveLength(1);
  });

  // L-1: ExpiredToken is matched BY NAME; a plain 401/403 never triggers a renewal.
  it.each([401, 403])("a plain HTTP %i (not named ExpiredToken) -> failed at once, NO token renewal", async (status) => {
    fake.createRecordBehavior = { status, body: { error: "AuthenticationRequired", message: "nope" } };
    const { outcome, saved } = await run(creds());
    expect(outcome.outcome).toBe("failed");
    expect(fake.count("/xrpc/com.atproto.server.refreshSession")).toBe(0);
    expect(fake.count("/xrpc/com.atproto.repo.createRecord")).toBe(1);
    expect(saved).toHaveLength(0);
  });

  it.each([400, 401, 403])("ExpiredToken arriving as HTTP %i -> renew once; a second ExpiredToken -> failed (auth_rejected)", async (status) => {
    fake.createRecordBehavior = { status, body: { error: "ExpiredToken", message: "Token has expired" } };
    const { outcome } = await run(creds());
    expect(outcome.outcome).toBe("failed");
    if (outcome.outcome === "failed") expect(outcome.code).toBe("auth_rejected");
    expect(fake.count("/xrpc/com.atproto.server.refreshSession")).toBe(1);
    expect(fake.count("/xrpc/com.atproto.repo.createRecord")).toBe(2);
    expect(fake.records.size).toBe(0);
  });

  it("empty or too-long text is refused BEFORE any request is sent", async () => {
    expect((await run(creds(), "   ")).outcome.outcome).toBe("failed");
    expect((await run(creds(), "x".repeat(301))).outcome.outcome).toBe("failed");
    expect(fake.requests).toHaveLength(0);
  });

  it("R1: 300 Devanagari conjuncts (3,600 bytes) and 150 ZWJ family emoji (3,750 bytes) are refused BEFORE any request, with the real reason", async () => {
    for (const text of ["क्षि".repeat(300), "👨‍👩‍👧‍👦".repeat(150)]) {
      const { outcome } = await run(creds(), text);
      expect(outcome).toMatchObject({ outcome: "failed", code: "too_long", retryable: false });
      if (outcome.outcome === "failed") {
        expect(outcome.message).toContain("3,000 bytes");
        expect(outcome.message).toContain("Nothing was posted");
      }
    }
    expect(fake.requests).toHaveLength(0);
    expect(fake.records.size).toBe(0);
  });

  it("R1 control: the fake PDS itself refuses 3,001 bytes (so the test above is not agreeing with our own counter only)", async () => {
    // Bypass the provider's check by sending the request the way createRecordCall does.
    const t = fake.newTokens();
    const res = await fetch(`${fake.url}/xrpc/com.atproto.repo.createRecord`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${t.accessJwt}` },
      body: JSON.stringify({ repo: fake.did, collection: "app.bsky.feed.post", rkey: "3kccccccccccc", record: { text: "क्षि".repeat(300) } }),
    });
    expect(res.status).toBe(400);
    expect(fake.records.size).toBe(0);
  });

  it("R2: what is SENT is the trimmed text: 300 graphemes + a trailing newline is accepted and the PDS receives exactly 300", async () => {
    const { outcome, key } = await run(creds(), "a".repeat(300) + "\n");
    expect(outcome.outcome).toBe("succeeded");
    expect(fake.records.get(key)).toBe("a".repeat(300));
  });

  it("R2: CRLF, a lone CR, leading blanks and NBSP at the end are normalised the same way as the composer's counter", async () => {
    const { outcome, key } = await run(creds(), "\n  first\r\nsecond\rthird \u00a0\n\n");
    expect(outcome.outcome).toBe("succeeded");
    expect(fake.records.get(key)).toBe("first\nsecond\nthird");
  });

  it("R2: 301 graphemes is still refused after trimming (trimming does not hide a real overflow)", async () => {
    const { outcome } = await run(creds(), "a".repeat(301) + "\n");
    expect(outcome).toMatchObject({ outcome: "failed", code: "too_long" });
    expect(fake.requests).toHaveLength(0);
  });
});

describe("getStatus()", () => {
  const ask = (key: string) =>
    blueskyProvider.getStatus({ accountId: fake.did, accountLabel: fake.handle, platformKey: key });

  it("exists / absent / cannot tell", async () => {
    fake.records.set("3kaaaaaaaaaaa", "hi");
    expect(await ask("3kaaaaaaaaaaa")).toMatchObject({
      state: "exists",
      externalUrl: "https://bsky.app/profile/fake.test/post/3kaaaaaaaaaaa",
    });
    expect(await ask("3kbbbbbbbbbbb")).toEqual({ state: "absent" });
  });

  it("a server error is 'indeterminate', never 'absent'", async () => {
    const saved = fake.requests.length;
    // unknown path handler returns 404 -> not RecordNotFound
    process.env.BLUESKY_SERVICE_URL = fake.url + "/nope";
    expect((await ask("3kaaaaaaaaaaa")).state).toBe("indeterminate");
    process.env.BLUESKY_SERVICE_URL = fake.url;
    expect(fake.requests.length).toBeGreaterThan(saved);
  });
});

describe("validate() (connect time)", () => {
  it("accepts a good app password", async () => {
    const r = await blueskyProvider.validate({ identifier: "fake.test", secret: fake.appPassword });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.credentials.accountLabel).toBe("fake.test");
  });
  it("rejects a wrong password loudly", async () => {
    const r = await blueskyProvider.validate({ identifier: "fake.test", secret: "wrong" });
    expect(r).toMatchObject({ ok: false, code: "bad_credentials" });
  });
  it("refuses the MAIN password (full-access token) and says why", async () => {
    const r = await blueskyProvider.validate({ identifier: "fake.test", secret: fake.mainPassword });
    expect(r).toMatchObject({ ok: false, code: "main_password" });
  });
});

describe("helpers", () => {
  it("normalizeHandle", () => expect(normalizeHandle("  @Name.Bsky.Social ")).toBe("name.bsky.social"));
  it("counts graphemes, not UTF-16 units", () => {
    expect(countGraphemes("a".repeat(300))).toBe(300);
    expect(countGraphemes("👨‍👩‍👧‍👦".repeat(3))).toBe(3);
  });
});
