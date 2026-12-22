// S-174 L6 (Skeptic S-170, info for B1/X): the SERVER side of the human check asks ONE function whether a platform may be settled by hand, so X changes the rule
// in one place. Today the answer is exactly "nobody can look it up" (LinkedIn): this pins that nothing changed for LinkedIn and Bluesky, and that the two
// places the Skeptic named (check-by-hand.ts: the refusal of any other platform; resolve-unknown.ts: the "please check" alert) ask THAT function.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { canCheckByHand, isHumanOnly } from "@/lib/human-only";
import type { Provider } from "@/providers/types";

const fake = (lookupPolicy?: string) => (platform: string) => ({ platform, capabilities: lookupPolicy ? { lookupPolicy } : undefined }) as unknown as Provider;

describe("L6: canCheckByHand", () => {
  it("LinkedIn yes, Bluesky no (its worker looks the post up itself), a platform nobody built yes (the cautious default)", () => {
    expect(canCheckByHand("linkedin")).toBe(true);
    expect(canCheckByHand("bluesky")).toBe(false);
    expect(canCheckByHand("nobody-built-this")).toBe(true);
  });
  it("today it is exactly isHumanOnly, for every lookup policy a provider can declare", () => {
    for (const policy of ["free", "paid-scheduled", "human-only", undefined, "not-a-policy"]) {
      expect(canCheckByHand("p", fake(policy)), String(policy)).toBe(isHumanOnly("p", fake(policy)));
    }
    expect(canCheckByHand("p", fake("human-only"))).toBe(true);
    expect(canCheckByHand("p", fake("free"))).toBe(false);
  });
  it("the server refusal and the 'please check' alert both ask it (one place for B1 to change)", () => {
    const read = (f: string) => readFileSync(path.resolve(__dirname, "../..", f), "utf8");
    const server = read("src/lib/check-by-hand.ts");
    expect(server).toMatch(/!canCheckByHand\(row\.platform, providerFor\)/);
    expect(server).not.toMatch(/\bisHumanOnly\(/);
    const resolver = read("src/worker/jobs/resolve-unknown.ts");
    expect(resolver).toMatch(/canCheckByHand\(r\.platform, providerFor\) && Number\(r\.unknown_age_ms\)/);
  });
});
