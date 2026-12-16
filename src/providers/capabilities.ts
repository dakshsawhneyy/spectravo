// The ONE place that fills in what a provider does not say about itself (M5 design 1b, A6).
//
// Why a helper and not fields on every provider: Bluesky must keep ZERO changed lines (src/providers/bluesky*.ts), so what Bluesky
// is, in these terms, is written HERE. And the safe default for any provider that says nothing is the cautious one:
//   lookupPolicy "human-only"  = no automatic lookup at all, a person decides. A missing or mistyped field can therefore never
//                                bring back an every-round PAID read (X's lookups cost money; R1).
//   pausesOnExpiry false       = the M3 behaviour (fail loudly), so nothing changes until a provider asks for pausing.
//   autoResendAfterAbsent false = nothing is ever sent twice by itself.
import type { Provider, ProviderCapabilities } from "./types";

const DEFAULTS: ProviderCapabilities = {
  idempotency: "none",
  refresh: "none",
  pausesOnExpiry: false,
  autoResendAfterAbsent: false,
  lookupPolicy: "human-only",
  // The M3 escalation: after an hour with no answer, tell the person to look.
  humanCheckAfterMs: 3_600_000,
};

/** What Bluesky is, as M3 approved it. Equal to the behaviour the worker had before M5; the golden test and the M3 suites pin it. */
const BLUESKY: ProviderCapabilities = {
  idempotency: "client-key",
  refresh: "session",
  pausesOnExpiry: false,
  notFoundGraceMs: 120_000,
  humanCheckAfterMs: 3_600_000,
  autoResendAfterAbsent: true,
  lookupPolicy: "free",
};

const KNOWN: Record<string, ProviderCapabilities> = { bluesky: BLUESKY };

const POLICIES = ["free", "paid-scheduled", "human-only"] as const;
const IDEMPOTENCY = ["client-key", "content-lookup", "none"] as const;
const REFRESH = ["session", "rotating", "none"] as const;

/** Only well-formed values count. `undefined`, a typo or a wrong type falls back to the cautious default (never to "free"). */
function declared(c: Partial<ProviderCapabilities> | undefined): Partial<ProviderCapabilities> {
  const out: Partial<ProviderCapabilities> = {};
  if (!c) return out;
  if ((POLICIES as readonly unknown[]).includes(c.lookupPolicy)) out.lookupPolicy = c.lookupPolicy;
  if ((IDEMPOTENCY as readonly unknown[]).includes(c.idempotency)) out.idempotency = c.idempotency;
  if ((REFRESH as readonly unknown[]).includes(c.refresh)) out.refresh = c.refresh;
  if (typeof c.pausesOnExpiry === "boolean") out.pausesOnExpiry = c.pausesOnExpiry;
  if (typeof c.autoResendAfterAbsent === "boolean") out.autoResendAfterAbsent = c.autoResendAfterAbsent;
  for (const k of ["notFoundGraceMs", "humanCheckAfterMs"] as const) {
    const v = c[k];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) out[k] = v;
  }
  if (Array.isArray(c.lookupScheduleMs) && c.lookupScheduleMs.every((n) => typeof n === "number" && Number.isFinite(n) && n > 0)) {
    out.lookupScheduleMs = [...c.lookupScheduleMs];
  }
  return out;
}

/** Defaults, then the built-in table for Bluesky, then whatever the provider declares itself. Never returns a missing field. */
export function capabilitiesOf(provider: Pick<Provider, "platform" | "capabilities"> | null | undefined): ProviderCapabilities {
  if (!provider) return { ...DEFAULTS };
  return { ...DEFAULTS, ...(KNOWN[provider.platform] ?? {}), ...declared(provider.capabilities) };
}
