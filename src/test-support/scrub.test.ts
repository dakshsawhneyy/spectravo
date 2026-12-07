import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { FAKE, assertScrubbed, findUnscrubbed, scrubHeaders, scrubResponse } from "./scrub";

// Every "real-looking" value below is made up at run time (random, never stored), so this file holds no secret-shaped literal.
const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const rand = (n: number) => b64url(randomBytes(n));
const digits = (n: number) => Array.from(randomBytes(n), (b) => b % 10).join("").replace(/^0/, "7");

function realisticResponse() {
  const realId = digits(19);
  const otherId = digits(19);
  const handle = `real_${rand(5).replace(/[-_]/g, "x").toLowerCase()}`;
  const email = `${rand(5).replace(/[-_]/g, "x").toLowerCase()}@gmail.com`;
  const bearer = `Bearer ${rand(30)}`;
  const jwt = `${b64url('{"alg":"RS256","typ":"JWT"}')}.${b64url(`{"sub":"${realId}"}`)}.${rand(30)}`;
  const accessToken = rand(40);
  const refreshToken = rand(40);
  const body = {
    data: {
      id: realId,
      author_id: otherId,
      text: `Hello @${handle} this is my private launch plan ${rand(6)}`,
      created_at: "2026-11-30T08:15:42.000Z",
      edit_history_tweet_ids: [realId],
      entities: { mentions: [{ username: handle, id: otherId }], urls: [{ expanded_url: `https://example.org/${rand(6)}` }] },
      secret_internal_field: "should be dropped because it is not on the allowlist",
    },
    includes: { users: [{ id: otherId, name: "Jane Realperson", username: handle, profile_image_url: `https://pbs.twimg.com/profile_images/${rand(8)}.jpg`, email }] },
    access_token: accessToken,
    refresh_token: refreshToken,
    id_token: jwt,
    title: "Too Many Requests",
    detail: `Rate limit hit for user @${handle} id ${realId}`,
    status: 429,
  };
  const secrets = [realId, otherId, handle, email, bearer.slice(7), jwt, accessToken, refreshToken, "Jane Realperson", "private launch plan", "pbs.twimg.com", "secret_internal_field"];
  return { body, bearer, secrets };
}

describe("62c (1) the scrubber: a realistic response goes in, nothing real comes out", () => {
  it("removes every id, handle, name, email, token, free text, mention and unlisted field", () => {
    const { body, secrets } = realisticResponse();
    const out = scrubResponse(body);
    const text = JSON.stringify(out);
    for (const s of secrets) expect(text.includes(s), `a real value survived (starts with "${s.slice(0, 3)}...")`).toBe(false);
    expect(text).not.toMatch(/Bearer/i);
    expect(text).not.toMatch(/eyJ/);
  });

  it("what it produces passes assertScrubbed, and relations between ids are kept", () => {
    const { body } = realisticResponse();
    const out = scrubResponse(body) as { data: { id: string; author_id: string; entities?: unknown; text: string }; status: number; access_token: string };
    expect(() => assertScrubbed(out)).not.toThrow();
    expect(out.data.id).toBe(FAKE.numericIds[0]);
    expect(out.data.author_id).toBe(FAKE.numericIds[1]);
    expect(out.data.text).toBe(FAKE.text);
    expect(out.access_token).toBe("REDACTED");
    expect(out.status).toBe(429);
    expect(out.data).not.toHaveProperty("entities");
    expect(out.data).not.toHaveProperty("secret_internal_field");
  });

  it("the raw response does NOT pass assertScrubbed (it would catch a missing scrub)", () => {
    const { body } = realisticResponse();
    expect(() => assertScrubbed(body)).toThrow(/not scrubbed/);
  });

  it("assertScrubbed names where the problem is, never what it is", () => {
    const { body, secrets } = realisticResponse();
    let message = "";
    try {
      assertScrubbed(body, "x.json");
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/x\.json is not scrubbed/);
    for (const s of secrets) expect(message.includes(s)).toBe(false);
  });
});

describe("62c: assertScrubbed catches each kind of leftover on its own", () => {
  const cases: [string, unknown][] = [
    ["a bearer value in free text", { note: `Authorization: Bearer ${rand(24)}` }],
    ["a JWT in an unknown field", { extra: `${b64url('{"alg":"none"}')}.${b64url('{"sub":"abc"}')}.${rand(12)}` }],
    ["a long opaque string", { blob: rand(48) }],
    ["a real-looking numeric id", { id: digits(19) }],
    ["a real-looking handle", { username: "realperson42" }],
    ["a real-looking name", { name: "Jane Realperson" }],
    ["an email", { email: "someone@gmail.com" }],
    ["a tweet text", { text: "my actual tweet" }],
    ["a LinkedIn commentary", { commentary: "my actual post" }],
    ["a mention", { entities: { mentions: [{ username: "x" }] } }],
    ["a refresh token", { refresh_token: rand(30) }],
    ["a URL on a real host", { url: "https://x.com/realperson/status/1234567890123456789" }],
    ["a handle inside a sentence", { detail: "User @someone is not allowed" }],
    ["a long number in a sentence", { detail: `Post ${digits(18)} was not found` }],
    ["a real timestamp", { created_at: "2026-11-30T08:15:42.000Z" }],
  ];
  for (const [name, value] of cases) {
    it(`fails on ${name}`, () => {
      expect(findUnscrubbed(value).length, name).toBeGreaterThan(0);
    });
  }

  it("passes the fixed fakes and harmless structure", () => {
    expect(() =>
      assertScrubbed({
        data: { id: FAKE.numericIds[0], text: FAKE.text, created_at: FAKE.timestamp, author_id: FAKE.numericIds[1], url: FAKE.postUrl },
        includes: { users: [{ id: FAKE.numericIds[1], name: FAKE.name, username: FAKE.username }] },
        title: "Unauthorized",
        status: 401,
        ok: false,
        entities: {},
      }),
    ).not.toThrow();
  });
});

describe("62c: headers", () => {
  it("keeps only allowlisted header names and drops cookies, authorization and ids", () => {
    const out = scrubHeaders({
      "Content-Type": "application/json",
      Authorization: `Bearer ${rand(20)}`,
      "Set-Cookie": `sid=${rand(20)}`,
      "x-user-id": digits(12),
      "X-Rate-Limit-Remaining": "12",
      "Retry-After": "30",
    });
    expect(Object.keys(out).sort()).toEqual(["content-type", "retry-after", "x-rate-limit-remaining"]);
    expect(out["x-rate-limit-remaining"]).toBe("12");
  });
});
