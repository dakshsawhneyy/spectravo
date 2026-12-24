import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkRecord } from "./gate.mjs";
import { assertRecordOk, BANNED, RECORD_DATA } from "./record-data";
import { summarize } from "./summary.mjs";
import { ledgerLine as L, ledgerOf } from "./fixtures";

const websiteDir = path.resolve(import.meta.dirname, "../../..");

/** The ledger as it is in git HEAD, or null when git cannot say (not a repository, a shallow clone, the file is new). */
function ledgerAtHead(): unknown | null {
  try {
    const out = execFileSync("git", ["show", "HEAD:./src/data/record-ledger.json"], { cwd: websiteDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return JSON.parse(out);
  } catch {
    return null;
  }
}

describe("the committed report card data (what the page is built from)", () => {
  it("passes every build rule, including R4 against git HEAD where git can say", () => {
    const head = ledgerAtHead();
    const { errors } = checkRecord({ ...RECORD_DATA, banned: BANNED, headLedger: head as never });
    expect(errors).toEqual([]);
  });
  it("is the honest empty record until the real export has been run: no post, no date, no sample number", () => {
    // If this fails because real posts were recorded, the record is no longer empty: update THIS test on purpose, never the other way round.
    expect(RECORD_DATA.ledger.lines).toEqual([]);
    expect(RECORD_DATA.ledger.asOf).toBeNull();
    expect(RECORD_DATA.incidents.entries).toEqual([]);
    expect(RECORD_DATA.checks.checks).toEqual([]);
    expect(RECORD_DATA.tags).toEqual({ madeWhileTesting: [], removedByMe: [] });
    expect(summarize(RECORD_DATA.ledger).n).toBe(0);
  });
  it("assertRecordOk passes on the committed data and throws, naming the rule, on data that breaks one", () => {
    expect(() => assertRecordOk()).not.toThrow();
    const bad = { ...RECORD_DATA, ledger: ledgerOf([L({ everFailed: true })]) as never };
    expect(() => assertRecordOk(bad, new Date("2026-12-24T12:00:00Z"))).toThrow(/R7/);
  });
});
