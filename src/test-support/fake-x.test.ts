// FakeX's own tests: the double must do what its header says, or every test built on it proves nothing.
// (Synthetic: nothing here is a claim about the real X. See the header of src/test-support/fake-x.ts.)
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { FakeX, FAKE_X_WIRES } from "./fake-x";
import { X_ASSUMPTIONS } from "@/platforms/x/assumptions";

const fake = new FakeX();
const basic = () => `Basic ${Buffer.from(`${fake.clientId}:${fake.clientSecret}`).toString("base64")}`;
const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
const call = async (method: string, path: string, init: { token?: string; body?: unknown; auth?: string; form?: string } = {}) => {
  const headers: Record<string, string> = {};
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  if (init.auth) headers.authorization = init.auth;
  let body: string | undefined;
  if (init.form !== undefined) { headers["content-type"] = "application/x-www-form-urlencoded"; body = init.form; }
  else if (init.body !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(init.body); }
  const res = await fetch(`${fake.url}${path}`, { method, headers, body });
  const text = await res.text();
  let json: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text };
};
const post = (token: string, text: string) => call("POST", "/2/tweets", { token, body: { text } });
/** The query goes in as an object, so no test line reads like a key=value pair next to a token. */
const timeline = (token: string, q: Record<string, string | number> = { max_results: 5 }) =>
  call("GET", `/2/users/${fake.account.id}/tweets?${new URLSearchParams(Object.entries(q).map(([k, v]) => [k, String(v)]))}`, { token });

let token: string;
beforeAll(async () => { await fake.start(); });
afterAll(async () => { await fake.stop(); });
beforeEach(() => {
  fake.world = { ...new FakeX().world };
  fake.requests.length = 0; fake.ledger.length = 0; fake.tweets.clear(); fake.postQueue.length = 0; fake.hook = null;
  fake.balanceUsd = 5; fake.freezeClock(Date.UTC(2026, 11, 17, 12, 0, 0));
  token = fake.issueTokens().accessToken;
});

describe("FakeX: the wires name real assumptions", () => {
  it("every id it says it hard-wires exists in assumptions.json", () => {
    const ids = new Set(X_ASSUMPTIONS.map((a) => a.id));
    for (const w of FAKE_X_WIRES) expect(ids.has(w), w).toBe(true);
  });
});

describe("FakeX: OAuth", () => {
  const verifier = randomBytes(32).toString("base64url");
  const authorizeUrl = (redirect = "http://127.0.0.1:3100/api/oauth/x/callback") => `https://x.com/i/oauth2/authorize?${form({ response_type: "code", client_id: fake.clientId, redirect_uri: redirect, state: "st", code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" })}`;
  const exchange = (code: string, over: Record<string, string> = {}, auth = basic()) =>
    call("POST", "/2/oauth2/token", { auth, form: form({ grant_type: "authorization_code", code, redirect_uri: "http://127.0.0.1:3100/api/oauth/x/callback", code_verifier: verifier, ...over }) });

  it("hands out tokens for a good code + PKCE verifier + Basic auth, once", async () => {
    const { code } = fake.consent(authorizeUrl());
    const ok = await exchange(code);
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ token_type: "bearer", expires_in: 7200 });
    expect(ok.json.scope).toContain("tweet.write");
    expect((await exchange(code)).json.error).toBe("invalid_grant"); // a code works once
  });
  it("refuses: no Basic auth, a wrong verifier, a different redirect, and a code older than 30 s of the fake clock", async () => {
    expect((await exchange(fake.consent(authorizeUrl()).code, {}, "Basic bm9wZQ==")).status).toBe(401);
    expect((await exchange(fake.consent(authorizeUrl()).code, { code_verifier: "wrong" })).json.error).toBe("invalid_grant");
    expect((await exchange(fake.consent(authorizeUrl()).code, { redirect_uri: "http://localhost:3100/api/oauth/x/callback" })).json.error).toBe("invalid_grant");
    const { code } = fake.consent(authorizeUrl());
    fake.advance(31_000);
    expect((await exchange(code)).json.error).toBe("invalid_grant");
  });
  it("XA-03: a refresh token works once; the old one is then refused. With the switch off the old one still works", async () => {
    const t = fake.issueTokens();
    const r1 = await call("POST", "/2/oauth2/token", { auth: basic(), form: form({ grant_type: "refresh_token", refresh_token: t.refreshToken }) });
    expect(r1.status).toBe(200);
    expect(r1.json.refresh_token).toBeTruthy();
    expect(r1.json.refresh_token).not.toBe(t.refreshToken);
    expect((await call("POST", "/2/oauth2/token", { auth: basic(), form: form({ grant_type: "refresh_token", refresh_token: t.refreshToken }) })).json.error).toBe("invalid_grant");
    // the NEW one works
    expect((await call("POST", "/2/oauth2/token", { auth: basic(), form: form({ grant_type: "refresh_token", refresh_token: r1.json.refresh_token }) })).status).toBe(200);
    fake.world.refreshSingleUse = false;
    const t2 = fake.issueTokens();
    for (let i = 0; i < 2; i++) expect((await call("POST", "/2/oauth2/token", { auth: basic(), form: form({ grant_type: "refresh_token", refresh_token: t2.refreshToken }) })).status).toBe(200);
  });
  it("XA-05: the scope field can be absent, or lack tweet.write", async () => {
    fake.world.grantWrite = false;
    expect(fake.issueTokens().scope).not.toContain("tweet.write");
    fake.world.scopeInTokenResponse = false;
    const t = fake.issueTokens();
    const r = await call("POST", "/2/oauth2/token", { auth: basic(), form: form({ grant_type: "refresh_token", refresh_token: t.refreshToken }) });
    expect(r.json.scope).toBeUndefined();
  });
  it("an expired access token is a 401 without a token in the body; revoke (XA-20) kills a token, or is a 404 when the switch is off", async () => {
    const t = fake.issueTokens();
    fake.expireAccessToken(t.accessToken);
    const r = await call("GET", "/2/users/me", { token: t.accessToken });
    expect(r.status).toBe(401);
    expect(r.text).not.toContain(t.accessToken);
    const t2 = fake.issueTokens();
    expect((await call("POST", "/2/oauth2/revoke", { auth: basic(), form: form({ token: t2.accessToken }) })).status).toBe(200);
    expect((await call("GET", "/2/users/me", { token: t2.accessToken })).status).toBe(401);
    fake.world.revokeWorks = false;
    expect((await call("POST", "/2/oauth2/revoke", { auth: basic(), form: form({ token: token }) })).status).toBe(404);
  });
});

describe("FakeX: who am I and credits", () => {
  it("XA-21: users/me gives id and username (or, with the switch off, no username)", async () => {
    expect((await call("GET", "/2/users/me", { token })).json.data).toMatchObject({ id: fake.account.id, username: "fake_poster" });
    fake.world.usersMeOk = false;
    expect((await call("GET", "/2/users/me", { token })).json.data.username).toBeUndefined();
  });
  it("XA-09 / XA-10: the credits balances sit under data or at the top, as numbers or strings; a call may cost money", async () => {
    expect((await call("GET", "/2/usage/credits", { token })).json.data.total_balance).toBe(5);
    fake.world.creditsShape = "top"; fake.world.creditsAsStrings = true; fake.world.creditsCallUsd = 0.005;
    const r = await call("GET", "/2/usage/credits", { token });
    expect(r.json.total_balance).toBe("4.995000"); // the call itself was billed before it answered
    expect(fake.spentUsd("credits-call")).toBeCloseTo(0.005, 6);
    expect(fake.balanceUsd).toBeCloseTo(4.995, 6);
  });
});

describe("FakeX: posting", () => {
  it("201 with data.id (digits) and the text; the tweet is stored; the money ledger has $0.015", async () => {
    const r = await post(token, "Spectravo synthetic one");
    expect(r.status).toBe(201);
    expect(r.json.data.id).toMatch(/^[0-9]{1,19}$/);
    expect(r.json.data.text).toBe("Spectravo synthetic one");
    expect(fake.tweets.size).toBe(1);
    expect(fake.spentUsd("post")).toBeCloseTo(0.015, 6);
  });
  it("XA-01 / XA-02: bare domain and https link price follow the world (default: both $0.20)", async () => {
    await post(token, "a bare domain spectravo.dev here");
    await post(token, "a link https://example.com/x here");
    await post(token, "no link at all");
    expect(fake.ledger.map((l) => l.usd)).toEqual([0.2, 0.2, 0.015]);
    fake.ledger.length = 0;
    fake.world.billBareDomainAsUrl = false; fake.world.billHttpsLinkAsUrl = false;
    await post(token, "bare spectravo.dev again");
    await post(token, "link https://example.com/y again");
    expect(fake.ledger.map((l) => l.usd)).toEqual([0.015, 0.015]);
  });
  it("XA-12 / XA-13 / XA-11: the same text again is 403 'duplicate'; the filter, the wording and the billing are switches", async () => {
    await post(token, "same words");
    const d = await post(token, "same words");
    expect(d.status).toBe(403);
    expect(d.json.detail).toMatch(/duplicate/i);
    expect(fake.tweets.size).toBe(1);
    expect(fake.spentUsd("refused")).toBe(0);
    fake.world.duplicateBodyNamesDuplicate = false;
    expect((await post(token, "same words")).json.detail).not.toMatch(/duplicate/i);
    fake.world.refusedPostBills = true;
    await post(token, "same words");
    expect(fake.spentUsd("refused-post")).toBeGreaterThan(0);
    fake.world.duplicateFilter = false;
    expect((await post(token, "same words")).status).toBe(201); // refuted world: a second copy is accepted
    expect(fake.tweets.size).toBe(2);
  });
  it("a copy older than 24 h is not a duplicate", async () => {
    await post(token, "old words");
    fake.advance(24 * 3_600_000 + 1000);
    token = fake.issueTokens().accessToken;
    expect((await post(token, "old words")).status).toBe(201);
  });
  it("lost answers: store-then-500 and store-then-drop leave a tweet; drop leaves none; created-without-id is a 201 without data.id", async () => {
    fake.postQueue.push("store-then-500");
    expect((await post(token, "lost one")).status).toBe(500);
    expect(fake.tweets.size).toBe(1);
    fake.postQueue.push("store-then-drop");
    await expect(post(token, "lost two")).rejects.toThrow();
    expect(fake.tweets.size).toBe(2);
    fake.postQueue.push("drop");
    await expect(post(token, "lost three")).rejects.toThrow();
    expect(fake.tweets.size).toBe(2);
    fake.postQueue.push("created-without-id");
    const r = await post(token, "no id");
    expect(r.status).toBe(201);
    expect(r.json.data).toBeUndefined();
  });
  it("scripted refusals: 401 / 402 / 403 / 429 / 503, and 402 when the balance is gone", async () => {
    for (const status of [401, 402, 403, 429, 503]) {
      fake.postQueue.push({ status, body: { title: `synthetic ${status}` } });
      expect((await post(token, `x ${status}`)).status).toBe(status);
    }
    expect(fake.tweets.size).toBe(0);
    fake.balanceUsd = 0;
    expect((await post(token, "poor")).status).toBe(402);
  });
  it("a request with no usable token is 401, and nothing is stored", async () => {
    expect((await call("POST", "/2/tweets", { body: { text: "hi" } })).status).toBe(401);
    expect(fake.tweets.size).toBe(0);
  });
});

describe("FakeX: the timeline", () => {
  it("XA-17: a tweet is invisible until the lag (fake clock) has passed, or until enough reads have happened", async () => {
    fake.world.timelineLagMs = 120_000;
    await post(token, "lagging");
    expect((await timeline(token)).json.data ?? []).toHaveLength(0);
    fake.advance(120_000);
    expect((await timeline(token)).json.data).toHaveLength(1);
    fake.world.timelineLagMs = 0; fake.world.timelineLagReads = 2;
    fake.tweets.clear();
    await post(token, "read lag");
    expect((await timeline(token)).json.data ?? []).toHaveLength(0);
    expect((await timeline(token)).json.data ?? []).toHaveLength(0);
    expect((await timeline(token)).json.data).toHaveLength(1);
  });
  it("a hidden tweet never shows, and the account's own tweets are newest first with max_results honoured", async () => {
    fake.addTweet("hidden one", { hidden: true });
    for (let i = 0; i < 7; i++) { await post(token, `post ${i}`); fake.advance(1000); }
    const r = (await timeline(token, { max_results: 5 })).json;
    expect(r.data).toHaveLength(5);
    expect(r.data[0].text).toBe("post 6");
    expect(r.data.some((t: { text: string }) => t.text === "hidden one")).toBe(false);
    expect((await timeline(token, { max_results: 4 })).status).toBe(400); // 5 is the minimum
  });
  it("XA-15 / XA-16: start_time and end_time cut the window; with the switches off the filter is ignored / end_time is a 400", async () => {
    const t0 = fake.now();
    await post(token, "early"); fake.advance(60_000);
    await post(token, "middle"); fake.advance(60_000);
    await post(token, "late");
    const iso = (ms: number) => new Date(ms).toISOString();
    const win = (await timeline(token, { max_results: 5, start_time: iso(t0 + 30_000), end_time: iso(t0 + 90_000) })).json.data;
    expect(win.map((t: { text: string }) => t.text)).toEqual(["middle"]);
    fake.world.startTimeWorks = false;
    expect((await timeline(token, { max_results: 5, start_time: iso(t0 + 30_000) })).json.data).toHaveLength(3);
    fake.world.endTimeAccepted = false;
    expect((await timeline(token, { max_results: 5, end_time: iso(t0 + 90_000) })).status).toBe(400);
  });
  it("XA-14: the timeline HTML-escapes & < > and rewrites links to t.co with entities.urls; both are switches", async () => {
    await post(token, "Fake & <ok> https://example.com/b0");
    const t = (await timeline(token)).json.data[0];
    expect(t.text).toContain("&amp; &lt;ok&gt;");
    expect(t.text).toMatch(/https:\/\/t\.co\/[0-9a-f]{10}/);
    expect(t.entities.urls[0].expanded_url).toBe("https://example.com/b0");
    fake.world.timelineEscapesHtml = false; fake.world.timelineRewritesLinks = false;
    expect((await timeline(token)).json.data[0].text).toBe("Fake & <ok> https://example.com/b0");
  });
  it("XA-19: a read is billed per post returned; only the owner's own timeline is served", async () => {
    await post(token, "one"); await post(token, "two");
    fake.ledger.length = 0;
    await timeline(token);
    expect(fake.spentUsd("timeline-read")).toBeCloseTo(0.002, 6);
    expect((await call("GET", "/2/users/999/tweets?max_results=5", { token })).status).toBe(403);
  });
});

describe("FakeX: delete, hooks, nothing leaks", () => {
  it("XA-18: a delete removes the tweet and bills the delete price; deleting twice is a 404", async () => {
    const id = (await post(token, "to delete")).json.data.id;
    fake.ledger.length = 0;
    expect((await call("DELETE", `/2/tweets/${id}`, { token })).json.data.deleted).toBe(true);
    expect(fake.spentUsd("delete")).toBeCloseTo(0.01, 6);
    expect((await call("DELETE", `/2/tweets/${id}`, { token })).status).toBe(404);
  });
  it("the sweep hook answers the n-th request differently", async () => {
    fake.hook = (n) => (n === 2 ? { status: 429, body: { title: "Too Many Requests" } } : undefined);
    expect((await call("GET", "/2/users/me", { token })).status).toBe(200);
    expect((await call("GET", "/2/users/me", { token })).status).toBe(429);
  });
  it("no answer of the fake repeats a token, a code or the client secret", async () => {
    const t = fake.issueTokens();
    fake.expireAccessToken(t.accessToken);
    const answers = [
      await call("GET", "/2/users/me", { token: t.accessToken }),
      await call("POST", "/2/oauth2/token", { auth: "Basic bm9wZQ==", form: form({ grant_type: "refresh_token", refresh_token: t.refreshToken }) }),
      await call("POST", "/2/oauth2/token", { auth: basic(), form: form({ grant_type: "refresh_token", refresh_token: "refresh-bogus" }) }),
    ];
    for (const a of answers) for (const s of [t.accessToken, t.refreshToken, fake.clientSecret]) expect(a.text).not.toContain(s);
  });
});
