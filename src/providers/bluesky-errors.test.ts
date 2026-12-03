import { describe, expect, it } from "vitest";
import { classifyCreateRecord } from "./bluesky";
import { explainRateLimited, explainRefusal, explainUnsure } from "./bluesky-errors";

const expect_ = { did: "did:plc:abc", rkey: "3kabc", handle: "me.test" };

describe("every refusal says what happened and what to do, and ends 'Nothing was posted'", () => {
  const cases: Array<[string, number, string]> = [
    ["invalid content", 400, "InvalidRequest"],
    ["rejected login (named)", 400, "InvalidToken"],
    ["rejected login (plain 401)", 401, ""],
    ["suspended account", 400, "AccountTakedown"],
    ["deactivated account", 400, "AccountDeactivated"],
    ["rate limit", 429, "RateLimitExceeded"],
    ["too large (413)", 413, ""],
    ["too large (named)", 400, "PayloadTooLarge"],
    ["forbidden", 403, ""],
    ["something else refused", 400, "SomethingNew"],
  ];
  it.each(cases)("%s", (_name, status, name) => {
    const text = explainRefusal(status, name, "server reason");
    expect(text).toMatch(/Nothing was posted/);
    expect(text.length).toBeGreaterThan(40);
    expect(text).not.toMatch(/something went wrong/i);
  });

  it("tells the user the action, in the words they need", () => {
    expect(explainRefusal(400, "InvalidRequest", "text too long")).toMatch(/Edit the text/);
    expect(explainRefusal(400, "InvalidRequest", "text too long")).toContain('Bluesky says: "text too long"');
    expect(explainRefusal(401, "", "")).toMatch(/Reconnect Bluesky with a new app password/);
    expect(explainRefusal(400, "AccountTakedown", "")).toMatch(/suspended/);
    expect(explainRefusal(400, "AccountDeactivated", "")).toMatch(/Reactivate/);
    expect(explainRefusal(413, "", "")).toMatch(/Shorten/);
    expect(explainRateLimited()).toMatch(/limiting/);
  });

  it("a quote character inside the server's sentence cannot break the sentence", () => {
    expect(explainRefusal(400, "InvalidRequest", 'he said "hi"')).toContain(`"he said 'hi'"`);
  });
});

describe("answers we cannot be sure about say 'may or may not have gone out'", () => {
  it.each([300, 301, 307, 308, 500, 502, 503, 504, 520, 418, 204])("HTTP %i", (status) => {
    const text = explainUnsure(status);
    expect(text).toMatch(/may or may not have gone out/);
    expect(text).toContain(`HTTP ${status}`);
    expect(text).not.toMatch(/Nothing was posted/);
  });
  it("5xx and redirects read differently", () => {
    expect(explainUnsure(503)).toMatch(/temporarily unavailable/);
    expect(explainUnsure(500)).toMatch(/problem on its side/);
    expect(explainUnsure(307)).toMatch(/redirect/);
  });
});

describe("the wording is wired in, and the CLASSIFICATION did not change", () => {
  it("N2 still holds: 4xx refusals are failed, anything else is unknown", () => {
    for (const status of [400, 401, 403, 413, 429]) {
      expect(classifyCreateRecord(status, { error: "X", message: "m" }, expect_).outcome).toBe("failed");
    }
    for (const status of [301, 302, 307, 308, 500, 502, 503, 504, 404, 418]) {
      expect(classifyCreateRecord(status, { error: "X", message: "m" }, expect_).outcome).toBe("unknown");
    }
  });
  it("only a 429 is retryable", () => {
    for (const status of [400, 401, 403, 413]) {
      const r = classifyCreateRecord(status, { error: "X" }, expect_);
      expect(r.outcome === "failed" && r.retryable).toBe(false);
    }
    const r = classifyCreateRecord(429, { error: "RateLimitExceeded" }, expect_);
    expect(r.outcome === "failed" && r.retryable).toBe(true);
  });
  it("the sentence reaches the user: invalid content", () => {
    const r = classifyCreateRecord(400, { error: "InvalidRequest", message: "Record/text must not be longer than 3000 graphemes" }, expect_);
    expect(r).toMatchObject({ outcome: "failed", code: "bluesky_InvalidRequest" });
    expect(r.outcome === "failed" && r.message).toMatch(/does not accept this post's content[\s\S]*3000 graphemes[\s\S]*Nothing was posted[\s\S]*Edit the text/);
  });
  it("the sentence reaches the user: unreachable Bluesky", () => {
    const r = classifyCreateRecord(503, null, expect_);
    expect(r.outcome === "unknown" && r.message).toMatch(/temporarily unavailable/);
  });
});
