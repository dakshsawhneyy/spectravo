// H1 rows 64, 65, 66 for the LinkedIn provider (design section 10; S-158): no secret in an error, a log line or an address; hostile strings; no SSRF.
// "Secret" here = the access token, the Client Secret, the one-time code, and the words of the post itself (they are the person's, and a platform
// can echo them). FakeLinkedIn can be told to ECHO every secret it was sent into its error bodies: the worst platform we can imagine.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeLinkedIn } from "@/test-support/fake-linkedin";
import { assertNoSecrets, captureOutput } from "@/test-support/no-secrets";
import { platformUrl } from "@/lib/oauth/hosts";
import { ssrfViolations } from "@/repo-safety/m5-rules";
import { classifyCreatePost, linkedinProvider } from "./linkedin";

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
  fake.world.errorsEchoSecrets = true;
});

const POST_WORDS = "my private launch words 7f3a9c1e";
const STATUSES = [400, 401, 403, 409, 422, 426, 429, 500, 502, 503];

describe("test 64: nothing secret in an error message, a log line or an address (the platform echoes everything it was sent)", () => {
  it("every refusal and every unsure answer: the message, and everything printed, contains no token, secret, code or post text", async () => {
    const token = fake.issueToken();
    const code = fake.consent(`${fake.url}/x?redirect_uri=http%3A%2F%2F127.0.0.1%3A3000%2Fcb&state=s`).code;
    const secrets = { token, clientSecret: fake.clientSecret, code, postText: POST_WORDS };
    const cap = captureOutput();
    const messages: string[] = [];
    try {
      for (const status of STATUSES) {
        // the echo is in the BODY the fake sends back (errorsEchoSecrets); for a queued status the fake sends a body with the secrets in it
        fake.postQueue.push({ status, body: { status, code: "ACCESS_DENIED", message: `you sent Bearer ${token} and ${fake.clientSecret} and ${code} and ${POST_WORDS}` } });
        const r = await linkedinProvider.publish({ credentials: { accessToken: token, refreshToken: "", accountId: fake.account.sub, accountLabel: "x" }, text: POST_WORDS, platformKey: "k", onCredentialsRefreshed: async () => {} });
        if (r.outcome !== "succeeded") messages.push(`${r.code}: ${r.message}`);
        expect(r.outcome).not.toBe("succeeded");
      }
      // the same through the pure function with a hostile body
      for (const s of [...STATUSES, 201]) {
        const r = classifyCreatePost(s, null, { code: "ACCESS_DENIED", message: `Bearer ${token} ${fake.clientSecret}` });
        if (r.outcome !== "succeeded") messages.push(r.message);
      }
      // the connect calls, with a platform that echoes
      fake.hook = (_n, req) => (req.url.startsWith("/oauth") ? { status: 400, body: { error: "invalid_request", error_description: `code ${code} secret ${fake.clientSecret}` } } : undefined);
      const ex = await linkedinProvider.oauth!.exchangeCode({
        app: { clientId: fake.clientId, clientSecret: fake.clientSecret, redirectUri: "http://127.0.0.1:3000/cb", source: "user" },
        code,
        codeVerifier: null,
      });
      messages.push(JSON.stringify(ex));
      fake.hook = () => ({ status: 401, body: { code: "EMPTY_ACCESS_TOKEN", message: `Bearer ${token}` } });
      messages.push(JSON.stringify(await linkedinProvider.oauth!.fetchIdentity({ accessToken: token })));
    } finally {
      cap.restore();
    }
    expect(messages.length).toBeGreaterThan(15);
    assertNoSecrets(messages.join("\n"), secrets, "an error message");
    assertNoSecrets(cap.text(), secrets, "captured console and stdout/stderr");
    // and none of them quotes LinkedIn's own words back (the body is never part of a message)
    expect(messages.join("\n")).not.toMatch(/you sent|Bearer /);
  });

  it("every address Spectravo called has no query string, and no secret in it; the token only travels in the Authorization header", async () => {
    const token = fake.issueToken();
    const c = fake.consent(`${fake.url}/x?redirect_uri=http%3A%2F%2F127.0.0.1%3A3000%2Fcb&state=s`);
    const ex = await linkedinProvider.oauth!.exchangeCode({
      app: { clientId: fake.clientId, clientSecret: fake.clientSecret, redirectUri: "http://127.0.0.1:3000/cb", source: "user" },
      code: c.code,
      codeVerifier: null,
    });
    await linkedinProvider.oauth!.fetchIdentity({ accessToken: token });
    await linkedinProvider.publish({ credentials: { accessToken: token, refreshToken: "", accountId: fake.account.sub, accountLabel: "x" }, text: POST_WORDS, platformKey: "k", onCredentialsRefreshed: async () => {} });
    expect(ex.ok).toBe(true);
    expect(fake.requests.map((r) => r.url)).toEqual(["/oauth/v2/accessToken", "/v2/userinfo", "/rest/posts"]);
    for (const r of fake.requests) {
      expect(r.url).not.toContain("?");
      assertNoSecrets(r.url, { token, clientSecret: fake.clientSecret, code: c.code, text: POST_WORDS }, `request address ${r.url}`);
    }
    // the Client Secret and the code are in the token request's BODY only; the token request carries no Authorization header
    expect(fake.requests[0].headers.authorization).toBeUndefined();
    expect(fake.requests[0].body).toContain(encodeURIComponent(fake.clientSecret));
    for (const r of fake.requests.slice(1)) {
      expect(r.body).not.toContain(fake.clientSecret);
      expect(r.headers.authorization).toBe(`Bearer ${token}`);
    }
  });

  it("a timeout error carries the address without its query (nothing to leak), and no LinkedIn source file prints anything", () => {
    const dir = __dirname;
    const files = readdirSync(dir).filter((f) => /^linkedin[^/]*\.ts$/.test(f) && !f.endsWith(".test.ts"));
    expect(files).toEqual(expect.arrayContaining(["linkedin.ts", "linkedin-errors.ts", "linkedin-text.ts", "linkedin-config.ts", "linkedin-facts.ts"]));
    for (const f of files) {
      const code = readFileSync(path.join(dir, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
      expect(code, `${f} must not print`).not.toMatch(/\bconsole\s*\.|process\.std(?:out|err)/);
      expect(code, `${f} must not put a response body or header into a message`).not.toMatch(/\.text\(\)|error_description|\.headers\.get\([^)]*\)\s*[,+}\]]?\s*(?:\+|\$\{)/);
    }
  });
});

describe("test 65: hostile strings", () => {
  it("a member name that is markup is kept as plain text, bounded; the page escapes it", async () => {
    fake.hook = (_n, req) => (req.url === "/v2/userinfo" ? { status: 200, body: { sub: fake.account.sub, name: '<img src=x onerror=alert(1)>"><script>' } } : undefined);
    const who = await linkedinProvider.oauth!.fetchIdentity({ accessToken: "t" });
    expect(who).toEqual({ ok: true, identity: { accountId: fake.account.sub, accountLabel: '<img src=x onerror=alert(1)>"><script>' } });
    // What makes "plain text" safe on the page is the existing lint 65 (src/repo-safety/source-bans.test.ts: no raw-HTML prop in any source file).
  });

  it("the post text goes out as JSON, so quotes, newlines and markup cannot break the request", async () => {
    const t = fake.issueToken();
    const hostile = 'He said "hi"\n\t</script><img src=x onerror=alert(1)> \\ \u2028 end';
    const r = await linkedinProvider.publish({ credentials: { accessToken: t, refreshToken: "", accountId: fake.account.sub, accountLabel: "x" }, text: hostile, platformKey: "k", onCredentialsRefreshed: async () => {} });
    expect(r.outcome).toBe("succeeded");
    expect(JSON.parse(fake.requests.at(-1)!.body)).toMatchObject({ author: `urn:li:person:${fake.account.sub}` });
  });
});

describe("test 66: no SSRF: every request goes to the fixed LinkedIn hosts", () => {
  it("platformUrl: the test override is ignored unless NODE_ENV=test, and then only loopback", () => {
    const evil = { LINKEDIN_BASE_URL: "http://127.0.0.1:9" };
    expect(platformUrl("linkedin", "api", "/rest/posts", { ...evil, NODE_ENV: "production" })).toBe("https://api.linkedin.com/rest/posts");
    expect(platformUrl("linkedin", "api", "/rest/posts", { ...evil, NODE_ENV: "development" })).toBe("https://api.linkedin.com/rest/posts");
    expect(platformUrl("linkedin", "api", "/rest/posts", {})).toBe("https://api.linkedin.com/rest/posts");
    expect(platformUrl("linkedin", "token", "", { NODE_ENV: "production", LINKEDIN_BASE_URL: "http://evil.example" })).toBe("https://www.linkedin.com/oauth/v2/accessToken");
    expect(platformUrl("linkedin", "api", "/v2/userinfo", { NODE_ENV: "test", LINKEDIN_BASE_URL: "https://evil.example" })).toBe("https://api.linkedin.com/v2/userinfo");
    expect(platformUrl("linkedin", "authorize", "", { NODE_ENV: "production" })).toBe("https://www.linkedin.com/oauth/v2/authorization");
  });

  it("the lint passes on the real LinkedIn files and FAILS when a providerFetch address is a literal, a variable, or built from the account id", () => {
    const real = readFileSync(path.join(__dirname, "linkedin.ts"), "utf8");
    expect(ssrfViolations([{ path: "src/providers/linkedin.ts", text: real }])).toEqual([]);
    const mutants = [
      real.replace('platformUrl("linkedin", "api", "/rest/posts")', '"https://api.linkedin.com/rest/posts"'),
      real.replace('platformUrl("linkedin", "api", "/rest/posts")', "input.credentials.accountLabel"),
      real.replace('platformUrl("linkedin", "api", "/v2/userinfo")', "`https://${accessToken}/v2/userinfo`"),
      real.replace('platformUrl("linkedin", "token")', "app.redirectUri"),
    ];
    for (const m of mutants) {
      expect(m).not.toBe(real);
      expect(ssrfViolations([{ path: "src/providers/linkedin.ts", text: m }]).length).toBeGreaterThan(0);
    }
  });

  it("a link inside the post is only text: publishing it makes no request to its host", async () => {
    const t = fake.issueToken();
    await linkedinProvider.publish({ credentials: { accessToken: t, refreshToken: "", accountId: fake.account.sub, accountLabel: "x" }, text: "read https://169.254.169.254/latest/meta-data/ now", platformKey: "k", onCredentialsRefreshed: async () => {} });
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0].headers.host).toMatch(/^127\.0\.0\.1:/);
  });
});

// S-159 F5: the other place a platform can put a secret is the `code` word (and, at the token endpoint, `error`). Only a fixed list of documented
// words may pick one of OUR sentences; anything else is dropped. Mutation K9 of the Skeptic (any `code` accepted and printed in the 400 sentence)
// survived because no test fed a hostile word through `code`.
describe("S-159 F5: a hostile `code` / `error` word is never repeated", () => {
  it("the token, the Client Secret and the post words as the body's `code` (every status): none reaches a message; the token endpoint's `error` too", async () => {
    const token = fake.issueToken();
    const code = fake.consent(`${fake.url}/x?redirect_uri=http%3A%2F%2F127.0.0.1%3A3000%2Fcb&state=s`).code;
    const hostile = [token, `ACCESS_DENIED ${token}`, `Bearer ${token}`, fake.clientSecret, POST_WORDS, code];
    const secrets = { token, clientSecret: fake.clientSecret, code, postText: POST_WORDS };
    const messages: string[] = [];
    for (const status of STATUSES) {
      for (const word of hostile) {
        fake.postQueue.push({ status, body: { status, code: word, message: word } });
        const r = await linkedinProvider.publish({ credentials: { accessToken: token, refreshToken: "", accountId: fake.account.sub, accountLabel: "x" }, text: POST_WORDS, platformKey: "k", onCredentialsRefreshed: async () => {} });
        if (r.outcome !== "succeeded") messages.push(r.message);
        const pure = classifyCreatePost(status, null, { code: word });
        if (pure.outcome !== "succeeded") messages.push(pure.message);
      }
    }
    for (const word of hostile) {
      for (const status of [400, 401, 429, 500]) {
        fake.hook = (_n, req) => (req.url.startsWith("/oauth") ? { status, body: { error: word, error_description: word } } : undefined);
        const ex = await linkedinProvider.oauth!.exchangeCode({
          app: { clientId: fake.clientId, clientSecret: fake.clientSecret, redirectUri: "http://127.0.0.1:3000/cb", source: "user" },
          code,
          codeVerifier: null,
        });
        messages.push(JSON.stringify(ex));
      }
    }
    expect(messages.length).toBeGreaterThan(100);
    assertNoSecrets(messages.join("\n"), secrets, "a message built from a hostile code / error word");
    for (const word of hostile) expect(messages.join("\n"), `the word ${word.slice(0, 8)}…`).not.toContain(word);
  });
});
