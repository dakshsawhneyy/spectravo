// The list of what we know about LinkedIn is itself tested: every entry is complete and honestly labelled, and the fake can only
// hard-wire facts that are on the list (so a passing test against FakeLinkedIn can never pass for evidence).
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FAKE_LINKEDIN_WIRES } from "@/test-support/fake-linkedin";
import { LINKEDIN_FACTS } from "./linkedin-facts";

describe("linkedin-facts", () => {
  it("ids are unique, LA-nn, and every entry says what it rests on and what breaks", () => {
    const ids = LINKEDIN_FACTS.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const f of LINKEDIN_FACTS) {
      expect(f.id).toMatch(/^LA-\d\d$/);
      expect(["VERIFIED-A0", "DOCS", "ASSUMED", "UNKNOWN"]).toContain(f.status);
      expect(f.statement.length).toBeGreaterThan(20);
      expect(f.source.length).toBeGreaterThan(5);
      expect(f.ifWrong.length).toBeGreaterThan(10);
    }
  });

  it("only what A0 executed is VERIFIED-A0, and each of those names a0-facts or the token script as its source", () => {
    const verified = LINKEDIN_FACTS.filter((f) => f.status === "VERIFIED-A0");
    expect(verified.map((f) => f.id)).toEqual(["LA-01", "LA-02", "LA-03", "LA-04", "LA-06", "LA-12"]);
    for (const f of verified) expect(f.source).toMatch(/a0-facts|m5-token/);
  });

  it("the duplicate behaviour, the error-body shape and the unit of the 3,000 limit stay UNKNOWN", () => {
    expect(LINKEDIN_FACTS.find((f) => f.id === "LA-07")?.status).toBe("UNKNOWN");
    expect(LINKEDIN_FACTS.find((f) => f.id === "LA-10")?.status).toBe("UNKNOWN");
    expect(LINKEDIN_FACTS.find((f) => f.id === "LA-15")?.status).toBe("UNKNOWN");
    expect(LINKEDIN_FACTS.find((f) => f.id === "LA-16")?.status).toBe("UNKNOWN"); // whether LinkedIn answers 421 at all
  });

  it("the fake hard-wires only listed facts, once each", () => {
    const known = new Set(LINKEDIN_FACTS.map((f) => f.id));
    for (const w of FAKE_LINKEDIN_WIRES) expect(known.has(w), `${w} is not a fact`).toBe(true);
    expect(new Set(FAKE_LINKEDIN_WIRES).size).toBe(FAKE_LINKEDIN_WIRES.length);
  });

  it("nothing in the LinkedIn code, texts or docs promises restricted visibility (F35 / LA-06)", () => {
    const dir = __dirname;
    for (const f of ["linkedin.ts", "linkedin-errors.ts", "linkedin-config.ts", "linkedin-text.ts"]) {
      const text = readFileSync(path.join(dir, f), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:])\/\/.*$/gm, "$1");
      // the words people would read in a message: none of them says the post is private or only for connections
      expect(text, f).not.toMatch(/only (?:your |to )?connections|connections[- ]only|visible only|private post|only you can see/i);
    }
  });
});
