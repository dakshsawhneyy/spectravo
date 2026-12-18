import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { X_ASSUMPTIONS, UNVERIFIED_LABEL, assumptionById } from "./assumptions";
import raw from "./assumptions.json";
import { FAKE_X_WIRES } from "@/test-support/fake-x";

const root = path.resolve(__dirname, "..", "..", "..");

describe("the X assumptions list (one place, nothing in it is a recorded fact)", () => {
  it("has the label, and every entry has an id, a fact number, a source, a statement, a check, a step and an 'if wrong' line", () => {
    expect(raw.label).toBe(UNVERIFIED_LABEL);
    expect(UNVERIFIED_LABEL).toBe("UNVERIFIED until B0");
    expect(X_ASSUMPTIONS.length).toBeGreaterThanOrEqual(20);
    for (const a of X_ASSUMPTIONS) {
      expect(a.id, JSON.stringify(a)).toMatch(/^XA-\d\d$/);
      expect(a.fact, a.id).toMatch(/^F\d+$/);
      for (const k of ["kind", "check", "step", "statement", "source", "ifWrong"] as const) expect(a[k].trim().length, `${a.id}.${k}`).toBeGreaterThan(k === "kind" ? 5 : k === "step" ? 1 : 8);
      expect(a.check, a.id).toMatch(/^[a-z0-9_]+$/);
    }
  });
  it("ids and checks are unique; assumptionById finds them", () => {
    expect(new Set(X_ASSUMPTIONS.map((a) => a.id)).size).toBe(X_ASSUMPTIONS.length);
    expect(new Set(X_ASSUMPTIONS.map((a) => a.check)).size).toBe(X_ASSUMPTIONS.length);
    expect(assumptionById("XA-12")?.fact).toBe("F8");
    expect(assumptionById("nope")).toBeUndefined();
  });
  it("no entry claims to be confirmed, recorded or verified by a run", () => {
    for (const a of X_ASSUMPTIONS) expect(`${a.kind} ${a.statement}`, a.id).not.toMatch(/\b(confirmed by B0|recorded on|VERIFIED by a run)\b/i);
    expect(JSON.stringify(raw)).not.toMatch(/"(?:status|verdict)"\s*:\s*"(?:confirmed|refuted)"/i);
  });
  it("every assumption names a check that the live runner really has (so B0 can confirm or refute each one)", () => {
    const runner = readFileSync(path.join(root, "scripts", "m5-x-live.mjs"), "utf8");
    const keys = /const CHECK_KEYS = \[([\s\S]*?)\];/.exec(runner)?.[1] ?? "";
    expect(keys.length).toBeGreaterThan(0);
    for (const a of X_ASSUMPTIONS) expect(keys.includes(`"${a.check}"`), `${a.id} -> ${a.check} is missing from CHECK_KEYS in scripts/m5-x-live.mjs`).toBe(true);
  });
  it("FakeX's wires are all real assumption ids, and the fake is never used to write a fixture called 'recorded'", () => {
    const ids = new Set(X_ASSUMPTIONS.map((a) => a.id));
    for (const w of FAKE_X_WIRES) expect(ids.has(w), w).toBe(true);
    const fake = readFileSync(path.join(root, "src", "test-support", "fake-x.ts"), "utf8");
    expect(fake).toMatch(/SYNTHETIC/);
    expect(fake).not.toMatch(/source:\s*["']recorded["']/);
  });
});
