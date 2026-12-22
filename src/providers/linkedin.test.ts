// The LinkedIn provider against FakeLinkedIn over real HTTP (design 6b, 6c, 9, tests 6, 29, 30): what is sent, and what every answer means.
// The fake is SYNTHETIC except for what A0 recorded (see its header): a pass here proves our code does what we meant, not what LinkedIn does.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeLinkedIn } from "@/test-support/fake-linkedin";
import { capabilitiesOf } from "./capabilities";
import { getProvider } from "./index";
import { classifyCreatePost, classifyThrown, labelFromName, linkedinProvider, readTokenAnswer, readUserinfo } from "./linkedin";
import { LINKEDIN_API_VERSION_DEFAULT, linkedinApiVersion } from "./linkedin-config";
import { toLittle } from "./linkedin-text";
import { ProviderTimeoutError } from "@/lib/provider-http";
import type { Credentials } from "./types";

const fake = new FakeLinkedIn();
let token = "";
const creds = (over: Partial<Credentials> = {}): Credentials => ({ accessToken: token, refreshToken: "", accountId: fake.account.sub, accountLabel: fake.account.name, ...over });
const send = (text: string, over: { credentials?: Credentials; visibility?: "PUBLIC" | "CONNECTIONS" } = {}) =>
  linkedinProvider.publish({ credentials: over.credentials ?? creds(), text, platformKey: "k", onCredentialsRefreshed: async () => {}, visibility: over.visibility });

beforeAll(async () => {
  await fake.start();
  process.env.LINKEDIN_BASE_URL = fake.url;
});
afterAll(async () => {
  delete process.env.LINKEDIN_BASE_URL;
  delete process.env.LINKEDIN_API_VERSION;
  await fake.stop();
});
beforeEach(() => {
  fake.requests.length = 0;
  fake.posts.clear();
  fake.postQueue.length = 0;
  fake.hook = null;
  fake.world = { ...fake.world, duplicateSend: "creates-second", supportedVersions: ["202611"], errorsEchoSecrets: false };
  delete process.env.LINKEDIN_API_VERSION;
  token = fake.issueToken();
});

describe("registry and capabilities", () => {
  it("LinkedIn is registered, and says what it is: no key, no refresh, pauses, human-only, never auto-resends, 5 minutes", () => {
    expect(getProvider("linkedin")).toBe(linkedinProvider);
    expect(capabilitiesOf(linkedinProvider)).toMatchObject({
      idempotency: "none", refresh: "none", pausesOnExpiry: true, autoResendAfterAbsent: false, lookupPolicy: "human-only", humanCheckAfterMs: 300_000,
    });
  });
  it("validate() is not used for LinkedIn", async () => {
    expect(await linkedinProvider.validate({ identifier: "a", secret: "b" })).toMatchObject({ ok: false, code: "needs_login" });
  });
});

describe("what is sent (the body A0 sent, with a typed visibility)", () => {
  it("POST /rest/posts: the headers, the author from the member id, the fully escaped commentary, PUBLIC by default", async () => {
    const r = await send("Hello (world) #devlog a_b");
    expect(r).toMatchObject({ outcome: "succeeded" });
    expect(fake.postCount).toBe(1);
    const req = fake.requests[0];
    expect(req.method).toBe("POST");
    expect(req.url).toBe("/rest/posts"); // no query string
    expect(req.headers.authorization).toBe(`Bearer ${token}`);
    expect(req.headers["linkedin-version"]).toBe(LINKEDIN_API_VERSION_DEFAULT);
    expect(req.headers["x-restli-protocol-version"]).toBe("2.0.0");
    expect(req.headers["content-type"]).toBe("application/json");
    expect(fake.lastPostBody()).toEqual({
      author: `urn:li:person:${fake.account.sub}`,
      commentary: "Hello \\(world\\) #devlog a\\_b",
      visibility: "PUBLIC",
      distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
      lifecycleState: "PUBLISHED",
      isReshareDisabledByAuthor: false,
    });
  });

  it("the person's words are normalised once (LF, trimmed) and escaped once", async () => {
    await send("  line one\r\nline two (x)\r\n\r\n");
    expect(fake.lastPostBody()?.commentary).toBe("line one\nline two \\(x\\)");
  });

  it("visibility is a typed field: PUBLIC by default, CONNECTIONS when asked, both reach LinkedIn as written", async () => {
    await send("a");
    await send("b", { visibility: "PUBLIC" });
    await send("c", { visibility: "CONNECTIONS" });
    const sent = fake.requests.map((r) => (JSON.parse(r.body) as { visibility: string }).visibility);
    expect(sent).toEqual(["PUBLIC", "PUBLIC", "CONNECTIONS"]);
    expect([...fake.posts.values()].map((p) => p.visibility)).toEqual(["PUBLIC", "PUBLIC", "CONNECTIONS"]);
  });

  it("a visibility the code does not know is refused before sending (nothing posted)", async () => {
    const r = await send("a", { visibility: "EVERYONE" as never });
    expect(r).toMatchObject({ outcome: "failed", code: "bad_visibility", retryable: false });
    expect(fake.requests).toHaveLength(0);
  });

  it("no text sent to LinkedIn has an unescaped reserved character, and the platform key is never sent", async () => {
    await send("mix | { } @ [ ] ( ) < > # \\ * _ ~ end");
    const c = String(fake.lastPostBody()?.commentary);
    expect(c).toBe(toLittle("mix | { } @ [ ] ( ) < > # \\ * _ ~ end"));
    expect(fake.requests[0].body).not.toContain("platformKey");
    expect(JSON.stringify(fake.requests[0].headers)).not.toMatch(/idempot|x-request-key/i);
  });
});

describe("refused BEFORE sending: nothing leaves this machine, each is `failed`, not retryable", () => {
  it.each([
    ["empty", "   \r\n  ", "empty"],
    ["too long (3,001 raw characters)", "a".repeat(3001), "too_long"],
  ])("%s", async (_n, text, code) => {
    const r = await send(text);
    expect(r).toMatchObject({ outcome: "failed", code, retryable: false });
    expect(fake.requests).toHaveLength(0);
  });

  it("2,990 raw characters (4,202 escaped) are SENT, not refused: the limit is counted on the raw text (A0)", async () => {
    const raw = `${"Note. ".repeat(10)}${"a_b(c) ".repeat(500)}`.slice(0, 2990);
    const r = await send(raw);
    expect(r).toMatchObject({ outcome: "succeeded" });
    expect(String(fake.lastPostBody()?.commentary).length).toBeGreaterThan(3000); // longer than 3,000 once escaped, and accepted
  });

  it("exactly 3,000 raw characters are sent, 3,001 are not", async () => {
    expect((await send("_".repeat(3000))).outcome).toBe("succeeded");
    expect((await send("_".repeat(3001))).outcome).toBe("failed");
    expect(fake.postCount).toBe(1);
  });

  it("no login saved, no member id: refused, no request", async () => {
    expect(await send("a", { credentials: creds({ accessToken: "" }) })).toMatchObject({ outcome: "failed", code: "connection_expired", retryable: false });
    expect(await send("a", { credentials: creds({ accountId: "" }) })).toMatchObject({ outcome: "failed", code: "no_account" });
    expect(await send("a", { credentials: creds({ accountId: "x/../../v2" }) })).toMatchObject({ outcome: "failed", code: "no_account" });
    expect(fake.requests).toHaveLength(0);
  });
});

describe("test 30: the API version is one constant, and a typo is refused before sending", () => {
  it("unset or empty -> the built-in version, sent as the header", async () => {
    expect(linkedinApiVersion({})).toEqual({ ok: true, version: LINKEDIN_API_VERSION_DEFAULT });
    expect(linkedinApiVersion({ LINKEDIN_API_VERSION: "  " })).toEqual({ ok: true, version: LINKEDIN_API_VERSION_DEFAULT });
    expect(LINKEDIN_API_VERSION_DEFAULT).toBe("202611"); // the version A0 ran with
  });
  it("a valid override is sent as written", async () => {
    process.env.LINKEDIN_API_VERSION = "202612";
    fake.world.supportedVersions = ["202612"];
    expect((await send("a")).outcome).toBe("succeeded");
    expect(fake.requests[0].headers["linkedin-version"]).toBe("202612");
  });
  it.each(["2026-11", "20261", "202613", "202600", "v202611", "202611; drop", "abc"])("%s is refused with a plain message, nothing sent", async (bad) => {
    process.env.LINKEDIN_API_VERSION = bad;
    const r = await send("a");
    expect(r).toMatchObject({ outcome: "failed", code: "bad_api_version", retryable: false });
    expect((r as { message: string }).message).toContain("LINKEDIN_API_VERSION");
    expect(fake.requests).toHaveLength(0);
  });
  it("a version LinkedIn has retired (426) says so in plain words and is not retryable", async () => {
    process.env.LINKEDIN_API_VERSION = "202601"; // the fake only knows 202611
    const r = await send("a");
    expect(r).toMatchObject({ outcome: "failed", code: "version_retired", retryable: false });
    expect((r as { message: string }).message).toMatch(/retired/);
    expect(fake.postCount).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The classification table (6b / 6d): one row per status, through the real HTTP path
// ---------------------------------------------------------------------------------------------------------------------
describe("6b: every answer is published / failed / unknown", () => {
  const failed = (code: string, retryable: boolean) => ({ outcome: "failed", code, retryable });
  it.each([
    [400, "bad_request", false],
    [401, "connection_expired", false],
    [403, "access_denied", false],
    [422, "unprocessable", false],
    [426, "version_retired", false],
    [429, "rate_limited", true],
  ])("HTTP %i = FAILED %s (retryable: %s): LinkedIn refused, nothing was written", async (status, code, retryable) => {
    fake.postQueue.push({ status });
    const r = await send("a");
    expect(r).toMatchObject(failed(code, retryable));
    // 422 says "by this attempt": it is also LinkedIn's documented answer to a duplicate, where an EARLIER post is live (F2, below).
    expect((r as { message: string }).message).toMatch(status === 422 ? /Nothing was posted by this attempt\./ : /Nothing was posted\./);
    expect(fake.posts.size).toBe(0);
    expect(fake.postCount).toBe(1);
  });

  it("S-159 F2: the 422 sentence warns that an identical recent post may already be live, so 'try again' is never the only advice", async () => {
    // The fake's own duplicate world: the first send is created, the identical second one is refused with 422.
    fake.world.duplicateSend = "refuses-422";
    expect((await send("same words twice")).outcome).toBe("succeeded");
    const second = await send("same words twice");
    expect(second).toMatchObject({ outcome: "failed", code: "unprocessable", retryable: false });
    const m = (second as { message: string }).message;
    expect(m).toContain("it may already be live");
    expect(m).toContain("If the same text was posted in the last few minutes");
    expect(m).toContain("check LinkedIn");
    expect(m).toContain("before trying again");
    expect(m).not.toMatch(/Edit the text and try again/); // the old advice, alone, invited a second post
    expect(fake.postsWithText("same words twice")).toHaveLength(1); // and the earlier post really is there
  });

  it.each([
    [409, "http_409"],
    [500, "http_500"],
    [502, "http_502"],
    [503, "http_503"],
    [504, "http_504"],
    [404, "http_404"], // not in the table: anything else is unknown
    [405, "http_405"],
    [413, "http_413"],
    [200, "http_200"], // a 2xx that is not 201
    [202, "http_202"],
    [204, "http_204"],
    [301, "http_301"],
    [307, "http_307"],
  ])("HTTP %i = UNKNOWN %s: it may be live, so it is never called failed", async (status, code) => {
    fake.postQueue.push({ status });
    const r = await send("a");
    expect(r).toMatchObject({ outcome: "unknown", code });
    expect((r as { message: string }).message).toMatch(/may or may not be live/);
    expect((r as { message: string }).message).toMatch(/will not send it again by itself/);
    // S-159 F4 (mutation K1b: a quiet second POST on 502/504 survived without this line): EVERY unknown answer is one POST, not two.
    expect(fake.postCount).toBe(1);
  });

  it("S-159 F3 (LA-16): a 421 is ONE POST and unknown: fetch used to re-send it once by itself and show the second answer (here: a 201 with an id = a false 'succeeded')", async () => {
    fake.postQueue.push({ status: 421 }, "created-without-id"); // a replay would take the second entry and say 201
    const r = await send("misdirected once");
    expect(r).toMatchObject({ outcome: "unknown", code: "network_error" });
    expect(fake.postCount).toBe(1);
    expect(fake.postQueue).toHaveLength(1); // the second entry was never used
  });

  it("S-159 F4: every HTTP status 200-599 the fake can send is exactly ONE POST, whatever the verdict", async () => {
    const seen: Record<string, number[]> = { succeeded: [], failed: [], unknown: [] };
    for (let status = 200; status <= 599; status++) {
      const before = fake.postCount;
      if (status !== 201) fake.postQueue.push({ status }); // 201 is the fake's normal success (with x-restli-id)
      const r = await send(`sweep ${status}`);
      expect(fake.postCount - before, `HTTP ${status}`).toBe(1);
      seen[r.outcome].push(status);
    }
    expect(seen.succeeded).toEqual([201]);
    expect(seen.failed).toEqual([400, 401, 403, 422, 426, 429]);
    expect(seen.unknown).toHaveLength(400 - 7);
  }, 60_000);

  it("201 + x-restli-id urn:li:share = PUBLISHED, with the address A0 opened", async () => {
    const r = await send("a");
    expect(r).toMatchObject({ outcome: "succeeded" });
    const post = [...fake.posts.values()][0];
    expect(r).toEqual({ outcome: "succeeded", externalPostId: post.urn, externalUrl: `https://www.linkedin.com/feed/update/${post.urn}/` });
    expect(post.urn).toMatch(/^urn:li:share:\d+$/);
  });

  it("201 without the id header, or with an id that is not a post urn = UNKNOWN unreadable_success (the post is probably live)", async () => {
    for (const b of ["created-without-id", "created-bad-id"] as const) {
      fake.postQueue.push(b);
      const r = await send(`x ${b}`);
      expect(r).toMatchObject({ outcome: "unknown", code: "unreadable_success" });
    }
    expect(fake.posts.size).toBe(2); // both WERE created: that is why they are not `failed`
    expect(fake.postCount).toBe(2); // one POST per send, never a hidden second one (S-159 F4)
  });

  it("S-159 F9: the x-restli-id must be exactly one clean value: two headers, a comma list, spaces or a different case are unknown, never 'the first one'", async () => {
    // (mutation K8 of the Skeptic, 'trim and take the first of a comma list', survived: nothing sent the header twice)
    const two = [["urn:li:share:111", "urn:li:share:222"], ["urn:li:share:111", "urn:li:share:111"]];
    for (const ids of two) {
      fake.postQueue.push({ status: 201, headers: { "x-restli-id": ids as unknown as string } }); // an array = the header is sent twice on the wire
      const r = await send(`two ids ${ids.join("/")}`);
      expect(r, ids.join(",")).toMatchObject({ outcome: "unknown", code: "unreadable_success" });
    }
    for (const bad of ["urn:li:share:111, urn:li:share:222", " urn:li:share:111", "urn:li:share:111 ", "urn:li:share:111\t", "URN:LI:SHARE:111", "urn:li:Share:111", "urn:li:share:111?x=1", "urn:li:share:111#f"]) {
      expect(classifyCreatePost(201, bad, null), JSON.stringify(bad)).toMatchObject({ outcome: "unknown", code: "unreadable_success" });
    }
    expect(classifyCreatePost(201, "urn:li:share:111", null)).toMatchObject({ outcome: "succeeded", externalPostId: "urn:li:share:111" });
    expect(fake.postCount).toBe(2); // and each of the two double-header answers was still ONE post request
  });

  it("the id goes into an address, so only a urn:li:share / ugcPost is trusted", () => {
    for (const bad of ["javascript:alert(1)", "urn:li:person:abc", "urn:li:share:", "urn:li:share:a b", "https://evil.example/", "urn:li:share:../x", ""]) {
      expect(classifyCreatePost(201, bad, null)).toMatchObject({ outcome: "unknown", code: "unreadable_success" });
    }
    expect(classifyCreatePost(201, "urn:li:ugcPost:abc_DEF-1", null)).toMatchObject({ outcome: "succeeded", externalUrl: "https://www.linkedin.com/feed/update/urn:li:ugcPost:abc_DEF-1/" });
  });

  it("a header on a refusal changes nothing: a 500 that carries an id is still unknown, a 429 is still failed", () => {
    expect(classifyCreatePost(500, "urn:li:share:1", null).outcome).toBe("unknown");
    expect(classifyCreatePost(429, "urn:li:share:1", null).outcome).toBe("failed");
  });

  it("the body never decides: a 'harmless looking' body on a 500 is still unknown; an error code on a 403 only picks words", () => {
    expect(classifyCreatePost(500, null, { status: 400, code: "MISSING_FIELD" }).outcome).toBe("unknown");
    const a = classifyCreatePost(403, null, { code: "ACCESS_DENIED" });
    const b = classifyCreatePost(403, null, { code: "SOMETHING_ELSE" });
    expect(a).toMatchObject({ outcome: "failed", code: "access_denied" });
    expect(b).toMatchObject({ outcome: "failed", code: "access_denied" });
  });

  it("every status from 100 to 599 gets exactly one of the three answers, and only the six refusals and 201 are not unknown", () => {
    const decided: Record<string, number[]> = { succeeded: [], failed: [], unknown: [] };
    for (let s = 100; s <= 599; s++) decided[classifyCreatePost(s, "urn:li:share:abc", null).outcome].push(s);
    expect(decided.succeeded).toEqual([201]);
    expect(decided.failed).toEqual([400, 401, 403, 422, 426, 429]);
    expect(decided.unknown).toHaveLength(500 - 7);
  });
});

describe("6c: after an unknown answer NOTHING is sent again by this code (the fake counts)", () => {
  it.each(["store-then-500", "store-then-409", "store-then-drop", "created-without-id", "created-bad-id", "redirect"] as const)(
    "%s: one POST, one post stored, unknown, and getStatus makes no request",
    async (behavior) => {
      fake.postQueue.push(behavior);
      const r = await send("only once");
      expect(r.outcome).toBe("unknown");
      expect(fake.postCount).toBe(1);
      expect(fake.posts.size).toBe(1); // the post exists and Spectravo cannot see it
      const before = fake.requests.length;
      for (const key of ["k", "li-xyz", ""]) {
        const s = await linkedinProvider.getStatus({ accountId: fake.account.sub, accountLabel: "x", platformKey: key }, { credentials: creds(), text: "only once" });
        expect(s.state).toBe("indeterminate"); // never "absent" (the worker would send again), never "exists"
      }
      expect(fake.requests.length).toBe(before);
    },
  );

  it("store-then-hang: no answer within the limit is unknown timeout (the post exists), one POST", async () => {
    fake.postQueue.push("store-then-hang");
    const r = await send("lost forever");
    expect(r).toMatchObject({ outcome: "unknown", code: "timeout" });
    expect(fake.postCount).toBe(1);
    expect(fake.posts.size).toBe(1);
  }, 30_000);

  it("a thrown timeout and a thrown network error are unknown, never failed", () => {
    expect(classifyThrown(new ProviderTimeoutError("https://api.linkedin.com/rest/posts", 12000))).toMatchObject({ outcome: "unknown", code: "timeout" });
    expect(classifyThrown(new TypeError("fetch failed"))).toMatchObject({ outcome: "unknown", code: "network_error" });
    expect(classifyThrown(undefined)).toMatchObject({ outcome: "unknown", code: "network_error" });
  });

  it("the redirect is never followed", async () => {
    fake.postQueue.push("redirect");
    await send("a");
    expect(fake.requests).toHaveLength(1);
  });

  it("duplicate send (LA-07, UNKNOWN): the fake can create a second post or refuse it; the provider treats both the same way (it does not decide)", async () => {
    fake.world.duplicateSend = "creates-second";
    expect((await send("same words")).outcome).toBe("succeeded");
    expect((await send("same words")).outcome).toBe("succeeded");
    expect(fake.postsWithText("same words")).toHaveLength(2); // this is the danger an automatic re-send would run into
    fake.posts.clear();
    fake.world.duplicateSend = "refuses-422";
    expect((await send("other words")).outcome).toBe("succeeded");
    expect(await send("other words")).toMatchObject({ outcome: "failed", code: "unprocessable" });
  });

  it("the source has no way to send twice: one providerFetch to /rest/posts, no loop (read by a test, not trusted)", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("./linkedin.ts", import.meta.url), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    expect(src.match(/providerFetch\(/g)).toHaveLength(3); // post, token, userinfo
    expect(src).not.toMatch(/\b(?:for|while)\s*\(/);
    expect(src).not.toMatch(/\bretry\b|\bsetTimeout\b/i);
  });
});

describe("connect: token, identity (the engine in src/lib/oauth drives these)", () => {
  const app = () => ({ clientId: fake.clientId, clientSecret: fake.clientSecret, redirectUri: "http://127.0.0.1:3000/api/oauth/linkedin/callback", source: "user" as const });
  const exchange = (code: string, a = app()) => linkedinProvider.oauth!.exchangeCode({ app: a, code, codeVerifier: null });
  const consent = () => fake.consent(`${fake.url}/oauth/v2/authorization?redirect_uri=${encodeURIComponent(app().redirectUri)}&state=s`);

  it("the scopes are exactly openid profile w_member_social, no PKCE, and the authorize page is LinkedIn's (test override only under NODE_ENV=test)", () => {
    const o = linkedinProvider.oauth!;
    expect(o.scopes).toEqual(["openid", "profile", "w_member_social"]);
    expect(o.usesPkce).toBe(false);
    expect(o.authorizeUrl).toBe(`${fake.url}/oauth/v2/authorization`);
  });

  it("a good code gives a token with a 60-day life and NO refresh token (one in the answer is ignored)", async () => {
    fake.world.tokenGivesRefreshToken = true;
    const r = await exchange(consent().code);
    expect(r).toMatchObject({ ok: true, tokens: { refreshToken: null, expiresInSec: 5_184_000, scope: "openid,profile,w_member_social" } });
    fake.world.tokenGivesRefreshToken = false;
  });

  it("the client id and secret travel in the BODY (form), never in the address", async () => {
    await exchange(consent().code);
    const req = fake.requests.at(-1)!;
    expect(req.url).toBe("/oauth/v2/accessToken");
    expect(req.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    const form = new URLSearchParams(req.body);
    expect(form.get("client_id")).toBe(fake.clientId);
    expect(form.get("client_secret")).toBe(fake.clientSecret);
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(req.headers.authorization).toBeUndefined();
  });

  it("failures map to the fixed words: wrong secret = keys, used code = code_expired, 5xx and no answer = unreachable", async () => {
    expect(await exchange(consent().code, { ...app(), clientSecret: `${fake.clientSecret}x` })).toEqual({ ok: false, failure: "keys" });
    const c = consent().code;
    expect((await exchange(c)).ok).toBe(true);
    expect(await exchange(c)).toEqual({ ok: false, failure: "code_expired" });
    fake.hook = (_n, req) => (req.url.startsWith("/oauth") ? { status: 503, body: { error: "server_error" } } : undefined);
    expect(await exchange(consent().code)).toEqual({ ok: false, failure: "unreachable" });
    fake.hook = (_n, req) => (req.url.startsWith("/oauth") ? "drop" : undefined);
    expect(await exchange(consent().code)).toEqual({ ok: false, failure: "unreachable" });
    fake.hook = (_n, req) => (req.url.startsWith("/oauth") ? { status: 400, body: { error: "something_new" } } : undefined);
    expect(await exchange(consent().code)).toEqual({ ok: false, failure: "rejected" });
  });

  it("a token answer without a numeric expires_in is refused (the 60-day pause could never fire): the shape test names the field", async () => {
    fake.world.tokenHasExpiresIn = false;
    expect(await exchange(consent().code)).toEqual({ ok: false, failure: "rejected" });
    fake.world.tokenHasExpiresIn = true;
    expect(readTokenAnswer({ access_token: "x", expires_in: "5184000" })).toEqual({ ok: false, missing: "expires_in" });
    expect(readTokenAnswer({ accessToken: "x", expires_in: 5 })).toEqual({ ok: false, missing: "access_token" });
    expect(readTokenAnswer({ access_token: "x", expires_in: 0 })).toEqual({ ok: false, missing: "expires_in" });
  });

  it("identity: `sub` is the member id and the name is the label; a renamed field fails with its name", async () => {
    const t = consent();
    const tok = await exchange(t.code);
    if (!tok.ok) throw new Error("exchange failed");
    const who = await linkedinProvider.oauth!.fetchIdentity({ accessToken: tok.tokens.accessToken });
    expect(who).toEqual({ ok: true, identity: { accountId: fake.account.sub, accountLabel: fake.account.name } });
    expect(fake.requests.at(-1)!.url).toBe("/v2/userinfo");
    fake.world.userinfoIdKey = "id";
    expect(await linkedinProvider.oauth!.fetchIdentity({ accessToken: tok.tokens.accessToken })).toEqual({ ok: false, failure: "rejected" });
    expect(readUserinfo({ id: "abc" })).toEqual({ ok: false, missing: "sub" });
    fake.world.userinfoIdKey = "sub";
    fake.world.userinfoHasName = false;
    expect(await linkedinProvider.oauth!.fetchIdentity({ accessToken: tok.tokens.accessToken })).toMatchObject({ ok: true, identity: { accountLabel: "LinkedIn member" } });
    fake.world.userinfoHasName = true;
  });

  it("identity: a refused token is `rejected`, a broken platform is `unreachable`; a member id with odd characters is refused", async () => {
    expect(await linkedinProvider.oauth!.fetchIdentity({ accessToken: "nope" })).toEqual({ ok: false, failure: "rejected" });
    fake.hook = () => ({ status: 502 });
    expect(await linkedinProvider.oauth!.fetchIdentity({ accessToken: token })).toEqual({ ok: false, failure: "unreachable" });
    for (const bad of ["../x", "a b", "a:b", "", "x".repeat(65), 7]) expect(readUserinfo({ sub: bad })).toEqual({ ok: false, missing: "sub" });
  });

  it("test 65: a hostile name stays plain text, bounded, without control characters", () => {
    const hostile = '<img src=x onerror=alert(1)>\u0000\u001b[31m' + "n".repeat(500);
    const label = labelFromName(hostile);
    expect(Array.from(label).length).toBeLessThanOrEqual(100);
    expect(label).not.toMatch(/[\u0000-\u001f\u007f]/);
    expect(labelFromName("  ")).toBe("LinkedIn member");
    expect(labelFromName(42)).toBe("LinkedIn member");
  });
});

describe("refresh: LinkedIn has no refresh token", () => {
  it("says reconnect, makes no request", async () => {
    expect(await linkedinProvider.refresh(creds())).toMatchObject({ ok: false, code: "reconnect_needed" });
    expect(fake.requests).toHaveLength(0);
  });
  it("newPlatformKey is our own correlation id, random each time", () => {
    const a = linkedinProvider.newPlatformKey();
    expect(a).toMatch(/^li-[0-9a-f-]{36}$/);
    expect(linkedinProvider.newPlatformKey()).not.toBe(a);
  });
});
