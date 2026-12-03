import { describe, expect, it } from "vitest";
import { RESOLVED_ABSENT_CODE, reuseKeyFrom } from "@/lib/retry-policy";

describe("reuseKeyFrom (decisions.md N2 AMENDED, hard rule for the resolver-proven-absent retry)", () => {
  it("reuses the previous key after a resolver-proven absent", () => {
    expect(reuseKeyFrom({ errorCode: RESOLVED_ABSENT_CODE, platformKey: "3kabc" })).toBe("3kabc");
  });
  it("takes a fresh key for the first attempt and after every other failure", () => {
    expect(reuseKeyFrom(undefined)).toBeNull();
    expect(reuseKeyFrom({ errorCode: "rate_limited", platformKey: "3kabc" })).toBeNull();
    expect(reuseKeyFrom({ errorCode: "refresh_unreachable", platformKey: "3kabc" })).toBeNull();
    expect(reuseKeyFrom({ errorCode: null, platformKey: "3kabc" })).toBeNull();
  });
  it("cannot reuse a key that was never saved", () => {
    expect(reuseKeyFrom({ errorCode: RESOLVED_ABSENT_CODE, platformKey: null })).toBeNull();
  });
});
