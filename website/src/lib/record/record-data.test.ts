import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkRecordDir, requireHistoryFromEnv } from "../../../scripts/lib/record-check.mjs";
import { assertRecordOk, RECORD_DATA } from "./record-data";
import { summarize } from "./summary.mjs";
import { ledgerLine as L, ledgerOf } from "./fixtures";

const websiteDir = path.resolve(import.meta.dirname, "../../..");

describe("the committed report card data (what the page is built from)", () => {
  it("passes every build rule, with R4 run along the main line of the ledger's git history (not only against HEAD, which is the edit itself once it is committed)", () => {
    // In CI (the CI variable is set) a shallow clone or a missing repository is an error here, so a checkout without the history fails loudly.
    const { errors } = checkRecordDir(websiteDir, { requireHistory: requireHistoryFromEnv() });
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
