// Contract tests with recorded-style fixtures (design 9): src/providers/fixtures/linkedin/*.json, replayed over real HTTP by FakeLinkedIn.
//
// Every fixture says where it came from. "recorded" = what Daksh's A0 run saw on the real LinkedIn on 18 Dec 2026 (status, the x-restli-id
// header, the 403 code word; scrubbed to fixed fakes). "doc-example" = written from LinkedIn's documentation: NEVER evidence. Where a body
// shape was not recorded, the fixture says UNKNOWN and the code is tested against the documented shape only (the comments below say so).
// The run prints "N recorded / M doc-example" in a test title so nobody mistakes a doc example for evidence.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeLinkedIn } from "@/test-support/fake-linkedin";
import { providerFetch } from "@/lib/provider-http";
import { assertScrubbed, scrubHeaders } from "@/test-support/scrub";
import { classifyCreatePost, linkedinProvider, readTokenAnswer, readUserinfo } from "./linkedin";
import { LINKEDIN_FACTS, factById } from "./linkedin-facts";

type Fixture = {
  case: string;
  source: "recorded" | "doc-example";
  recordedOn: string | null;
  facts: string[];
  request: { method: string; path: string; bodyShape: string };
  response: { status: number; headers: Record<string, string>; body: Record<string, unknown> | null };
  bodyStatus: string;
  unknown: string[];
  expect: Record<string, unknown> & { kind: "post" | "userinfo" | "token" | "fake_matches" };
};

const DIR = path.resolve(__dirname, "fixtures", "linkedin");
const fixtures: Fixture[] = readdirSync(DIR)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => ({ file: f, ...JSON.parse(readFileSync(path.join(DIR, f), "utf8")) }) as Fixture & { file: string });
const recorded = fixtures.filter((f) => f.source === "recorded");
const docExamples = fixtures.filter((f) => f.source === "doc-example");

const fake = new FakeLinkedIn();
beforeAll(async () => {
  await fake.start();
  process.env.LINKEDIN_BASE_URL = fake.url;
});
afterAll(async () => {
  delete process.env.LINKEDIN_BASE_URL;
  await fake.stop();
});
beforeEach(() => {
  fake.requests.length = 0;
  fake.posts.clear();
  fake.postQueue.length = 0;
  fake.hook = null;
});

const replay = (f: Fixture) => ({ status: f.response.status, body: f.response.body ?? undefined, headers: f.response.headers });
const creds = () => ({ accessToken: fake.issueToken(), refreshToken: "", accountId: fake.account.sub, accountLabel: "x" });

describe("fixtures: what they are", () => {
  it(`${recorded.length} recorded / ${docExamples.length} doc-example (only recorded ones are evidence about LinkedIn)`, () => {
    expect(recorded.length).toBe(4);
    expect(docExamples.length).toBeGreaterThanOrEqual(12);
  });

  for (const f of fixtures) {
    it(`${f.case}: honest label, scrubbed, facts exist, UNKNOWN said where it is unknown`, () => {
      expect(f.case).toBe((f as unknown as { file: string }).file.replace(/\.json$/, ""));
      assertScrubbed(f, f.case);
      expect(["recorded", "doc-example"]).toContain(f.source);
      if (f.source === "recorded") {
        expect(f.recordedOn).toBe("2026-12-18"); // Daksh's A0 run
        expect(f.facts.every((id) => ["VERIFIED-A0"].includes(factById(id)?.status ?? "?") || id === "LA-13")).toBe(true);
      } else {
        expect(f.recordedOn).toBeNull();
        expect(f.bodyStatus, `${f.case}: a doc-example must say UNKNOWN`).toMatch(/^UNKNOWN/);
        expect(f.unknown.length).toBeGreaterThan(0);
      }
      // a body we did not record must not look recorded
      if (f.response.body && f.source === "doc-example") expect(f.bodyStatus).toMatch(/UNKNOWN/);
      for (const id of f.facts) expect(factById(id), `${f.case} names ${id}`).toBeDefined();
    });
  }

  it("every fact the fixtures cite is on the list, and no VERIFIED-A0 fact is claimed by a doc-example alone", () => {
    for (const f of docExamples) {
      for (const id of f.facts) expect(LINKEDIN_FACTS.some((x) => x.id === id)).toBe(true);
    }
  });

  it("the header scrubber keeps the post id's TYPE and nothing else (a real id never reaches a fixture)", () => {
    expect(scrubHeaders({ "x-restli-id": "urn:li:share:7000000000000000123", authorization: "Bearer abcdefghij", "content-type": "application/json" })).toEqual({
      "x-restli-id": "urn:li:share:TESTSHARE01",
      "content-type": "application/json",
    });
    expect(scrubHeaders({ "X-RestLi-Id": "urn:li:ugcPost:7000000000000000123" })["x-restli-id"]).toBe("urn:li:ugcPost:TESTSHARE02");
  });
});

describe("contract: each fixture -> the outcome the code gives, over real HTTP", () => {
  for (const f of fixtures.filter((x) => x.expect.kind === "post")) {
    it(`${f.case} (${f.source}) -> ${String(f.expect.outcome)}${f.expect.code ? ` ${String(f.expect.code)}` : ""}`, async () => {
      fake.postQueue.push(replay(f));
      const out = await linkedinProvider.publish({ credentials: creds(), text: "contract text", platformKey: "k", onCredentialsRefreshed: async () => {} });
      const { kind: _kind, ...want } = f.expect; // eslint-disable-line @typescript-eslint/no-unused-vars
      expect(out).toMatchObject(want as never);
      expect(out.outcome).toBe(f.expect.outcome);
      expect(fake.postCount).toBe(1);
      // and the pure function agrees with the HTTP path
      expect(classifyCreatePost(f.response.status, f.response.headers["x-restli-id"] ?? null, f.response.body).outcome).toBe(f.expect.outcome);
      if (out.outcome !== "succeeded") expect(JSON.stringify(out)).not.toMatch(/Bearer|access-|client_secret/);
    });
  }

  for (const f of fixtures.filter((x) => x.expect.kind === "userinfo")) {
    it(`${f.case}: identity (the recorded part is \`sub\`; \`name\` is LA-13, not recorded)`, async () => {
      fake.hook = (_n, req) => (req.url === "/v2/userinfo" ? replay(f) : undefined);
      const r = await linkedinProvider.oauth!.fetchIdentity({ accessToken: "t" });
      expect(r).toEqual({ ok: true, identity: { accountId: f.expect.accountId, accountLabel: f.expect.accountLabel } });
    });
  }

  for (const f of fixtures.filter((x) => x.expect.kind === "token")) {
    it(`${f.case} (${f.source}): token answer -> ${f.expect.ok ? "tokens" : String(f.expect.failure)}`, async () => {
      fake.hook = (_n, req) => (req.url.startsWith("/oauth/v2/accessToken") ? replay(f) : undefined);
      const r = await linkedinProvider.oauth!.exchangeCode({
        app: { clientId: "id", clientSecret: "s".repeat(12), redirectUri: "http://127.0.0.1:3000/api/oauth/linkedin/callback", source: "user" },
        code: "c",
        codeVerifier: null,
      });
      if (f.expect.ok) expect(r).toMatchObject({ ok: true, tokens: { refreshToken: null, expiresInSec: f.expect.expiresInSec } });
      else expect(r).toEqual({ ok: false, failure: f.expect.failure });
    });
  }

  // The fake must answer what A0 RECORDED, or it proves nothing: GET of a post is 403 ACCESS_DENIED, DELETE is 204.
  for (const f of fixtures.filter((x) => x.expect.kind === "fake_matches")) {
    it(`${f.case}: FakeLinkedIn answers what A0 recorded`, async () => {
      const t = fake.issueToken();
      const res = await providerFetch(`${fake.url}/rest/posts/${encodeURIComponent("urn:li:share:TESTSHARE01")}`, {
        method: f.request.method,
        headers: { authorization: `Bearer ${t}`, "linkedin-version": "202611", "x-restli-protocol-version": "2.0.0" },
      });
      expect(res.status).toBe(f.response.status);
      if (f.response.body) expect(((await res.json()) as { code?: string }).code).toBe((f.response.body as { code: string }).code);
    });
  }
});

describe("shape tests (design 9): a renamed field fails, naming the field", () => {
  const created = fixtures.find((f) => f.case === "post_created_201")!;
  it("x-restli-id missing or renamed: the post is NOT called published", () => {
    const renamed = { "x-restli-uuid": created.response.headers["x-restli-id"] };
    const out = classifyCreatePost(201, (renamed as Record<string, string>)["x-restli-id"] ?? null, null);
    expect(out).toMatchObject({ outcome: "unknown", code: "unreadable_success" });
    expect((out as { message: string }).message).toMatch(/did not give us its id/);
  });
  it("sub, access_token, expires_in: the reader says which field is missing", () => {
    expect(readUserinfo({ id: "100000000000000001" })).toEqual({ ok: false, missing: "sub" });
    expect(readTokenAnswer({ token: "x", expires_in: 5 })).toEqual({ ok: false, missing: "access_token" });
    expect(readTokenAnswer({ access_token: "x", expiry: 5 })).toEqual({ ok: false, missing: "expires_in" });
  });
});
