import { describe, expect, it } from "vitest";
import { reuseKeyFrom } from "@/lib/retry-policy";

describe("reuseKeyFrom (decisions.md N2 AMENDED: a sticky platform key per post, across ALL later attempts)", () => {
  it("reuses the previous attempt's key, whatever that attempt's failure was (proven absent, 429, renewal failure, ...): an in-between 429 must not break the chain", () => {
    expect(reuseKeyFrom({ platformKey: "3kabc" })).toBe("3kabc");
  });
  it("takes a fresh key (null) only when there is nothing to reuse: the first attempt, or a previous attempt that never saved a key", () => {
    expect(reuseKeyFrom(undefined)).toBeNull();
    expect(reuseKeyFrom({ platformKey: null })).toBeNull();
    expect(reuseKeyFrom({ platformKey: "" })).toBeNull();
  });
});
