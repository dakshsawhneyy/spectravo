import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeBluesky, facetProblem } from "@/test-support/fake-bluesky";
import { blueskyProvider, facetsFor, MENTION_LOOKUP_MS } from "./bluesky";
import type { Credentials } from "./types";

// M4 S4b: the Bluesky record carries facets, so a link / #tag / @mention in a post is clickable on Bluesky. Over real HTTP against the fake
// (whose own check measures the bytes with Buffer, shares no code with the app, and refuses a facet that cuts a character in half).

const fake = new FakeBluesky();
beforeAll(async () => {
  await fake.start();
  process.env.BLUESKY_SERVICE_URL = fake.url;
});
afterAll(() => fake.stop());
beforeEach(() => {
  fake.records.clear();
  fake.recordObjects.clear();
  fake.requests.length = 0;
  fake.createRecordBehavior = "ok";
  fake.expiredAccess.clear();
  fake.handles.clear();
  fake.resolveDelayMs = 0;
  fake.resolveReply = null;
});

const creds = (): Credentials => {
  const t = fake.newTokens();
  return { accessToken: t.accessJwt, refreshToken: t.refreshJwt, accountId: fake.did, accountLabel: fake.handle };
};
const send = async (text: string, c = creds()) => {
  const key = blueskyProvider.newPlatformKey();
  const outcome = await blueskyProvider.publish({ credentials: c, text, platformKey: key, onCredentialsRefreshed: async () => undefined });
  return { outcome, key, record: fake.recordObjects.get(key) as { $type: string; text: string; facets?: Array<{ index: { byteStart: number; byteEnd: number }; features: Array<Record<string, string>> }>; createdAt: string } | undefined };
};
const cut = (text: string, f: { index: { byteStart: number; byteEnd: number } }) => Buffer.from(text, "utf8").subarray(f.index.byteStart, f.index.byteEnd).toString("utf8");
const resolveCalls = () => fake.requests.filter((r) => r.path.startsWith("/xrpc/com.atproto.identity.resolveHandle")).length;
const createCalls = () => fake.requests.filter((r) => r.path.startsWith("/xrpc/com.atproto.repo.createRecord"));

describe("the record that is sent", () => {
  it("a link, a #tag and an @mention, after an emoji, a CJK word and a ZWJ family: the record has facets and each one cuts exactly its own bytes", async () => {
    fake.handles.set("alice.bsky.social", "did:plc:alice0000000000000000000");
    const text = "👨‍👩‍👧‍👦 日本語 (see https://example.com/a) #build 🚀 @alice.bsky.social";
    const { outcome, record } = await send(text);
    expect(outcome.outcome).toBe("succeeded");
    expect(record!.text).toBe(text); // the text is exactly what was written
    const f = record!.facets!;
    expect(f.map((x) => cut(text, x))).toEqual(["https://example.com/a", "#build", "@alice.bsky.social"]);
    expect(f.map((x) => x.features[0].$type)).toEqual(["app.bsky.richtext.facet#link", "app.bsky.richtext.facet#tag", "app.bsky.richtext.facet#mention"]);
    expect(f[0].features[0].uri).toBe("https://example.com/a");
    expect(f[1].features[0].tag).toBe("build");
    expect(f[2].features[0].did).toBe("did:plc:alice0000000000000000000");
    // by hand: the family is 25 bytes, then " 日本語 " is 1+9+1, then "(see " is 5 -> the link starts at byte 41
    expect(f[0].index.byteStart).toBe(25 + 1 + 9 + 1 + 5);
    expect(facetProblem(record as { text: string; facets?: unknown })).toBeNull();
    expect(Object.keys(record!)).toEqual(["$type", "text", "facets", "createdAt"]); // the order the docs show
  });

  it("the text sent is prepareText(text): CRLF becomes LF and the ends are trimmed BEFORE the offsets are worked out", async () => {
    const { record } = await send("\r\n  line one\r\nhttps://a.co/x  \r\n");
    expect(record!.text).toBe("line one\nhttps://a.co/x");
    expect(cut(record!.text, record!.facets![0])).toBe("https://a.co/x");
    expect(record!.facets![0].index.byteStart).toBe(9);
  });

  it("a post with nothing to link is the record it always was: no `facets` key at all, and no lookup was made", async () => {
    const { outcome, record } = await send("just words, nothing to click.");
    expect(outcome.outcome).toBe("succeeded");
    expect(Object.keys(record!)).toEqual(["$type", "text", "createdAt"]);
    expect(resolveCalls()).toBe(0);
  });

  it("a link or a #tag alone needs no lookup at all (only an @mention does)", async () => {
    const { record } = await send("https://a.co #tag");
    expect(record!.facets).toHaveLength(2);
    expect(resolveCalls()).toBe(0);
  });
});

describe("@mentions are looked up, and a failed lookup never costs the post", () => {
  it("an unknown handle stays plain text; the link in the same post is still a link", async () => {
    const text = "hi @nobody.example.com see https://a.co/x";
    const { outcome, record } = await send(text);
    expect(outcome.outcome).toBe("succeeded");
    expect(record!.text).toBe(text);
    expect(record!.facets!.map((x) => cut(text, x))).toEqual(["https://a.co/x"]);
    expect(resolveCalls()).toBe(1);
  });

  it("a handle that appears twice is looked up once; capital letters do not matter", async () => {
    fake.handles.set("alice.bsky.social", "did:plc:alice0000000000000000000");
    const text = "@Alice.Bsky.Social and again @alice.bsky.social";
    const { record } = await send(text);
    expect(record!.facets).toHaveLength(2);
    expect(resolveCalls()).toBe(1);
  });

  it("at most 8 different handles are looked up", async () => {
    const text = Array.from({ length: 12 }, (_, i) => `@user${i}.example.com`).join(" ");
    for (let i = 0; i < 12; i++) fake.handles.set(`user${i}.example.com`, `did:plc:user${String(i).padStart(2, "0")}aaaaaaaaaaaaaaaaaaaa`);
    const { record } = await send(text);
    expect(resolveCalls()).toBe(8);
    expect(record!.facets).toHaveLength(8); // the ninth and later stay plain text
  });

  it("an answer that is not a did is not trusted: that mention stays plain text", async () => {
    fake.handles.set("odd.example.com", "<script>alert(1)</script>");
    const { outcome, record } = await send("hi @odd.example.com");
    expect(outcome.outcome).toBe("succeeded");
    expect(record!.facets).toBeUndefined();
  });

  it("an error answer is not trusted, even if its body happens to contain a did", async () => {
    fake.resolveReply = { status: 500, body: { did: "did:plc:evil00000000000000000000", error: "InternalServerError" } };
    const { outcome, record } = await send("hi @odd.example.com");
    expect(outcome.outcome).toBe("succeeded");
    expect(record!.facets).toBeUndefined();
  });

  it("a slow lookup is given up after 3 s and the post still goes out (with its link)", async () => {
    fake.handles.set("slow.example.com", "did:plc:slowaaaaaaaaaaaaaaaaaaaa");
    fake.resolveDelayMs = MENTION_LOOKUP_MS + 1500;
    const t0 = Date.now();
    const text = "hi @slow.example.com https://a.co/x";
    const { outcome, record } = await send(text);
    const took = Date.now() - t0;
    expect(outcome.outcome).toBe("succeeded");
    expect(took).toBeGreaterThanOrEqual(MENTION_LOOKUP_MS - 200);
    expect(took).toBeLessThan(MENTION_LOOKUP_MS + 1400);
    expect(record!.facets!.map((x) => cut(text, x))).toEqual(["https://a.co/x"]);
  }, 20_000);

  it("the lookup server being down changes nothing but the mention", async () => {
    const text = "hi @alice.bsky.social #x";
    const saved = process.env.BLUESKY_SERVICE_URL;
    // facetsFor with an address nobody listens on: it must answer with the facets that need no lookup, not throw
    process.env.BLUESKY_SERVICE_URL = "http://127.0.0.1:1";
    try {
      const f = await facetsFor(text);
      expect(f.map((x) => cut(text, x))).toEqual(["#x"]);
    } finally {
      process.env.BLUESKY_SERVICE_URL = saved;
    }
  });
});

describe("what is sent again is the same", () => {
  it("an expired token: the post is re-sent with the SAME key and the SAME facets, and the lookup is not repeated", async () => {
    fake.handles.set("alice.bsky.social", "did:plc:alice0000000000000000000");
    const c = creds();
    fake.expiredAccess.add(c.accessToken);
    const text = "日本語 @alice.bsky.social https://a.co/x #t";
    const { outcome, key } = await send(text, c);
    expect(outcome.outcome).toBe("succeeded");
    const calls = createCalls().map((r) => r.body as { rkey: string; record: { text: string; facets: unknown } });
    expect(calls).toHaveLength(2); // the refused one and the re-send
    expect(calls[0].rkey).toBe(key);
    expect(calls[1].rkey).toBe(key);
    expect(calls[1].record.facets).toEqual(calls[0].record.facets);
    expect(resolveCalls()).toBe(1);
  });

  it("the same key sent twice (the unknown-outcome re-send): the second is refused by Bluesky as 'already exists' exactly as before, and the stored record keeps its facets", async () => {
    const key = blueskyProvider.newPlatformKey();
    const c = creds();
    const text = "dup https://a.co/x";
    const first = await blueskyProvider.publish({ credentials: c, text, platformKey: key, onCredentialsRefreshed: async () => undefined });
    const second = await blueskyProvider.publish({ credentials: c, text, platformKey: key, onCredentialsRefreshed: async () => undefined });
    expect(first.outcome).toBe("succeeded");
    expect(second.outcome).toBe("unknown"); // never 'failed': a re-send that hits "exists" is resolved by the status check, as in M3
    expect((fake.recordObjects.get(key) as { facets: unknown[] }).facets).toHaveLength(1);
  });

  it("a text over the limit is still refused BEFORE any lookup or send (the check comes first)", async () => {
    const { outcome } = await send(`@alice.bsky.social ${"x".repeat(301)}`);
    expect(outcome.outcome).toBe("failed");
    expect(fake.requests.filter((r) => r.path.includes("resolveHandle") || r.path.includes("createRecord"))).toHaveLength(0);
  });
});
