import { describe, expect, it } from "vitest";
import { X_PRICE, costFor, scheduleCostCaption, usdFromMicro, xCost, xCostLines } from "./cost";

// B3: the ONE price function (costFor), the number that is stored with an attempt, the caption on the Schedule button, and "estimated" on every line.
describe("costFor: the stored estimate", () => {
  it("only X charges per post: every other platform answers null, so nothing is stored for them", () => {
    for (const p of ["bluesky", "linkedin", "threads", "mastodon", ""]) expect(costFor(p, "hello https://example.com")).toBeNull();
  });
  it("whole micro-dollars, no float drift: plain = 15000, with a link = 200000", () => {
    expect(costFor("x", "Shipped the installer today.")).toMatchObject({ microUsd: 15000, display: "$0.015" });
    expect(costFor("x", "read https://example.com/a")).toMatchObject({ microUsd: 200000, display: "$0.20" });
    expect(Number.isInteger(costFor("x", "hi")!.microUsd)).toBe(true);
  });
  it("a bare domain counts as a link (the over-estimating side of XA-01), and the basis says which rate and which price day", () => {
    expect(costFor("x", "built in public: spectravo.dev")).toMatchObject({ microUsd: 200000, basis: "x_with_url@2026-12-07" });
    expect(costFor("x", "no link here")).toMatchObject({ basis: "x_plain@2026-12-07" });
  });
  it("is the same number the preview line shows (no second price table), whatever the text", () => {
    for (const t of ["", "plain", "https://a.b/c", "a spectravo.dev b", "v1.2 e.g. me@foo.com"]) {
      expect(costFor("x", t)!.microUsd / 1e6, t).toBe(xCost(t).amount);
    }
    expect(costFor("x", "x")!.microUsd).toBe(X_PRICE.plain * 1e6);
    expect(costFor("x", "https://example.com")!.microUsd).toBe(X_PRICE.withUrl * 1e6);
  });
});

describe("the words on screen say 'estimated', never 'exact' (D15, until the live check records what X counts as a link)", () => {
  it("every cost line names itself an estimate", () => {
    for (const t of ["plain text", "with a link https://example.com", "bare spectravo.dev"]) {
      const l = xCostLines(xCost(t));
      expect(l.price, t).toMatch(/^Estimated cost: about \$/);
      expect(l.short, t).toMatch(/\(estimated\)/);
      for (const s of Object.values(l)) expect(s, t).not.toMatch(/\bexact/i);
    }
  });
  it("the price date shown is the 7 Dec re-read", () => {
    expect(xCostLines(xCost("x", new Date("2026-12-08T12:00:00Z"))).source).toBe("Price from X's page, checked 7 Dec 2026.");
  });
});

describe("usdFromMicro and the caption on the Schedule button", () => {
  it("writes money the way the screen does", () => {
    expect(usdFromMicro(15000)).toBe("$0.015");
    expect(usdFromMicro(200000)).toBe("$0.20");
    expect(usdFromMicro(215000)).toBe("$0.215");
    expect(usdFromMicro(430000)).toBe("$0.43");
    expect(usdFromMicro(0)).toBe("$0.00");
  });
  it("one X text: 'about $0.20, estimated'; two: the sum with the count; none: null", () => {
    expect(scheduleCostCaption(["hello"])).toBe("about $0.015, estimated");
    expect(scheduleCostCaption(["see https://example.com"])).toBe("about $0.20, estimated");
    expect(scheduleCostCaption(["hello", "see https://example.com"])).toBe("about $0.215 for 2 X posts, estimated");
    expect(scheduleCostCaption([])).toBeNull();
  });
});
