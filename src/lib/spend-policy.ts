// How many paid X lookups one post, one day and one month may use (design 6a table, decision D5: 3 / 20 / 100). The ONE place those
// numbers live and the only place the lookup gate (reserveLookup, slice B1) may read them from. In self-host they are constants for every
// workspace; in the paid hosted mode (M11) the same function returns per-workspace values from a plan, so nothing else changes.
//
// These are code constants on purpose, not environment variables: a typo in .env must not be able to raise a paid cap.
export type SpendPolicy = {
  /** Lookups per attempt that turned unknown (the three appointments). */
  readonly lookupsPerPost: number;
  /** Lookups per UTC day for the whole workspace. */
  readonly lookupsPerDay: number;
  /** Lookups per UTC month for the whole workspace. */
  readonly lookupsPerMonth: number;
};

const SELFHOST: SpendPolicy = Object.freeze({ lookupsPerPost: 3, lookupsPerDay: 20, lookupsPerMonth: 100 });

/** The caps that apply to this workspace. Self-host: the same three numbers for everyone. A fresh frozen copy, so a caller cannot change the constants. */
export function spendPolicyFor(workspaceId: string): SpendPolicy {
  if (typeof workspaceId !== "string" || workspaceId.length === 0) throw new Error("spendPolicyFor needs a workspace id");
  return Object.freeze({ ...SELFHOST });
}
