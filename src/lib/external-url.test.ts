// Test 42 (design 6b f8): the link a person pastes for "It is live" is kept only when it is a post link of THAT platform.
import { describe, expect, it } from "vitest";
import { validateExternalUrl } from "@/lib/external-url";

const bad = (platform: string, v: unknown) => expect(validateExternalUrl(platform, v), String(v)).toEqual({ ok: false, reason: "not_a_post_link" });

describe("validateExternalUrl (LinkedIn)", () => {
  it("keeps a real post link, normalised (what is saved is the parsed address, not the raw text)", () => {
    expect(validateExternalUrl("linkedin", "https://www.linkedin.com/posts/abc")).toEqual({ ok: true, url: "https://www.linkedin.com/posts/abc" });
    expect(validateExternalUrl("linkedin", "  https://www.linkedin.com/feed/update/urn:li:share:7000000000000000000/  ")).toEqual({ ok: true, url: "https://www.linkedin.com/feed/update/urn:li:share:7000000000000000000/" });
    expect(validateExternalUrl("linkedin", "https://linkedin.com/posts/someone_my-post-activity-7000-AbCd?utm_source=share")).toMatchObject({ ok: true });
    expect(validateExternalUrl("linkedin", "HTTPS://WWW.LINKEDIN.COM/posts/abc")).toEqual({ ok: true, url: "https://www.linkedin.com/posts/abc" });
  });
  it("nothing pasted is not an error", () => {
    for (const v of ["", "   ", null, undefined, 5]) expect(validateExternalUrl("linkedin", v)).toEqual({ ok: false, reason: "empty" });
  });
  it("test 42: javascript:, another site, a look-alike host, plain http, a name and password -> not kept", () => {
    for (const v of [
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      "data:text/html,<b>x</b>",
      "https://evil.example",
      "https://evil.example/posts/abc",
      "https://www.linkedin.com.evil.example/",
      "https://www.linkedin.com.evil.example/posts/abc",
      "https://evil.example/www.linkedin.com/posts/abc",
      "https://evil.example/?u=https://www.linkedin.com/posts/abc",
      "http://www.linkedin.com/x",
      "http://www.linkedin.com/posts/abc",
      "https://user:pw@www.linkedin.com/x",
      "https://user:pw@www.linkedin.com/posts/abc",
      "https://www.linkedin.com@evil.example/posts/abc",
      "https://www.linkedin.com:8443/posts/abc",
      "https://www.linkedin.com./posts/abc",
      "https://lnkd.in/abc",
      "//www.linkedin.com/posts/abc",
      "www.linkedin.com/posts/abc",
      "https://www.linkedin.com/posts/abc def",
      "ftp://www.linkedin.com/posts/abc",
    ]) {
      bad("linkedin", v);
    }
    // a link with a newline INSIDE is refused, one with a newline only at the end is trimmed (valid)
    bad("linkedin", "https://www.linkedin.com/posts/ab\ncd");
    expect(validateExternalUrl("linkedin", "https://www.linkedin.com/posts/abc\n")).toMatchObject({ ok: true });
  });
  it("a LinkedIn address that is NOT a post (profile, company, search, feed) is not kept: only a post link is", () => {
    for (const v of ["https://www.linkedin.com/in/someone", "https://www.linkedin.com/company/acme", "https://www.linkedin.com/feed/", "https://www.linkedin.com/search/results/all/?keywords=a", "https://www.linkedin.com/", "https://www.linkedin.com/posts", "https://www.linkedin.com/feed/update/", "https://www.linkedin.com/in/x/../../in/y"]) bad("linkedin", v);
  });
  it("an over-long address is not kept", () => {
    bad("linkedin", `https://www.linkedin.com/posts/${"a".repeat(2100)}`);
  });
  it("an unknown platform keeps nothing (the safe default)", () => {
    bad("threads", "https://www.linkedin.com/posts/abc");
    bad("__proto__", "https://www.linkedin.com/posts/abc");
    bad("constructor", "https://x.com/me/status/1");
  });
});

describe("validateExternalUrl (X, the same rule for later)", () => {
  it("x.com and twitter.com status links are kept", () => {
    expect(validateExternalUrl("x", "https://x.com/someone/status/1234567890")).toEqual({ ok: true, url: "https://x.com/someone/status/1234567890" });
    expect(validateExternalUrl("x", "https://twitter.com/someone/status/1234567890")).toMatchObject({ ok: true });
  });
  it("javascript:, look-alikes, http and a profile are not", () => {
    for (const v of ["javascript:alert(1)", "https://evil.example", "https://x.com.evil.example/a/status/1", "http://x.com/a/status/1", "https://user:pw@x.com/a/status/1", "https://x.com/someone", "https://www.linkedin.com/posts/abc"]) bad("x", v);
  });
});
