import { describe, expect, it } from "vitest";
import { classifyCreateRecord } from "./bluesky";

// S-137 F4 / X1: Bluesky's own error text is scrubbed of token shapes BEFORE it is cut to 200 characters (src/providers/bluesky.ts, serverSays).
// The comment there says the order matters: a token cut in half no longer looks like a token, so scrubbing after the cut leaves the front half of
// it in the stored, shown and alerted text. The old tests only used texts shorter than 200 characters, so the mutation "cut first, scrub after"
// survived. Every value below is made up from repeated letters (nothing here is a real token).
const expect_ = { did: "did:plc:abc", rkey: "3kaaaaaaaaaaa", handle: "me.test" };
const refusal = (message: string) => {
  const r = classifyCreateRecord(400, { error: "InvalidRequest", message }, expect_);
  if (r.outcome !== "failed") throw new Error(`expected a refusal, got ${r.outcome}`);
  return r.message;
};
const fakeJwt = (header = 56) => `eyJ${"h".repeat(header)}.${"p".repeat(70)}.${"s".repeat(40)}`;

describe("S-137 X1: scrub first, cut to 200 characters after", () => {
  it("a login token that STARTS before character 200 and ENDS after it is not left half-visible (the cut falls inside the token's first part)", () => {
    const jwt = fakeJwt(); // 'eyJ' + 56 letters, a dot, ...: the 200th character falls 49 characters into the first part
    const text = `${"x".repeat(150)} ${jwt}`;
    expect(text.indexOf(jwt)).toBe(151);
    expect(text.indexOf(jwt) + jwt.length).toBeGreaterThan(200);
    expect(text.slice(0, 200)).not.toContain("."); // the cut piece has no dot, so a scrub that runs AFTER the cut cannot recognise it
    const shown = refusal(text);
    expect(shown).not.toContain("eyJ");
    expect(shown).not.toContain("hhhhhhhh");
    expect(shown).toContain("[hidden]");
    expect(shown).toContain("x".repeat(100)); // the harmless front part of the sentence is still shown
  });

  it("a token whose cut falls inside the SECOND part is not left half-visible either", () => {
    const jwt = fakeJwt(10);
    const text = `${"x".repeat(170)} ${jwt}`;
    expect(text.slice(0, 200)).toContain("eyJ"); // the token's start IS inside the cut piece
    expect(text.slice(0, 200)).not.toMatch(/\.[a-z]+\./); // but its second dot is not
    const shown = refusal(text);
    expect(shown).not.toContain("eyJ");
    expect(shown).not.toContain("pppppppp");
    expect(shown).toContain("[hidden]");
  });

  it("a Bearer value that starts just before the cut is hidden, not shown as 'Bearer ab'", () => {
    const text = `${"x".repeat(185)} Bearer ${"abcdefghij".repeat(4)}`;
    const shown = refusal(text);
    expect(shown).not.toContain("Bearer ab");
    expect(shown).not.toContain("abcdefgh");
    expect(shown).toContain("[hidden]");
  });

  it("a webhook address that starts before the cut is hidden", () => {
    const text = `${"x".repeat(170)} https://discord.com/api/webhooks/${"1".repeat(18)}/${"t".repeat(60)}`;
    const shown = refusal(text);
    expect(shown).not.toContain("discord.com");
    expect(shown).not.toContain("webhooks");
    expect(shown).toContain("[hidden]");
  });

  it("the shown text is still cut: a long harmless text is shortened to 200 characters with '...'", () => {
    const shown = refusal("y".repeat(900));
    expect(shown).toContain(`${"y".repeat(200)}...`);
    expect(shown).not.toContain("y".repeat(201));
  });
});
