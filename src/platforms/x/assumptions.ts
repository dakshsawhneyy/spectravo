// The X assumptions, in ONE place (M5b, Daksh's 16-17 Dec direction: nothing about X that has not been recorded is allowed to pass as a fact).
//
// The data lives in assumptions.json so that the plain-Node live runner (scripts/m5-x-live.mjs) can read the very same list. This module only
// types it. Rules (tests: assumptions.test.ts):
//   * every entry has an id, a design fact number, the doc it came from, and the label "UNVERIFIED until B0";
//   * every entry names the runner check that confirms or refutes it, and that check exists in the runner;
//   * every entry that FakeX hard-wires is listed in FAKE_X_WIRES (src/test-support/fake-x.ts), so a fake can never pass for evidence.
// When B0 has run, a person writes each verdict into the report; this file keeps the original label until then.
import data from "./assumptions.json";

export const UNVERIFIED_LABEL = "UNVERIFIED until B0" as const;

export type XAssumption = {
  readonly id: string;
  /** The number in the design's fact ledger (section 14). */
  readonly fact: string;
  /** What the evidence is today: documentation read but never run, REPORTED by third parties, ASSUMED, UNKNOWN ... */
  readonly kind: string;
  /** The runner's check key (scripts/m5-x-live.mjs, CHECKS). */
  readonly check: string;
  /** Where the runner decides it: a numbered post (X0-X5), the token script, or cleanup. */
  readonly step: string;
  readonly statement: string;
  readonly source: string;
  readonly ifWrong: string;
};

export const X_ASSUMPTIONS: readonly XAssumption[] = Object.freeze(data.assumptions as XAssumption[]);

export function assumptionById(id: string): XAssumption | undefined {
  return X_ASSUMPTIONS.find((a) => a.id === id);
}
