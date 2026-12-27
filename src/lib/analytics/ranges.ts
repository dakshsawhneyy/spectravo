// What the Analytics page asks for in its address: `?range=7|30|90&net=all|bluesky|x`. Anything else is the default (30 days, all networks): a stranger's link can
// never make the page break or show a different thing than a choice the page offers. Pure.
import { NETWORKS, RANGE_DAYS, type Network, type RangeDays } from "./totals";

export const DEFAULT_RANGE: RangeDays = 30;
export const DEFAULT_NETWORK: Network = "all";

const one = (v: string | string[] | undefined): string | null => (typeof v === "string" ? v : Array.isArray(v) && typeof v[0] === "string" ? v[0] : null);

export function parseChoice(q: { range?: string | string[]; net?: string | string[] }): { days: RangeDays; network: Network } {
  const r = one(q.range);
  const n = one(q.net);
  const days = RANGE_DAYS.find((d) => String(d) === r) ?? DEFAULT_RANGE;
  const network = NETWORKS.find((x) => x === n) ?? DEFAULT_NETWORK;
  return { days, network };
}

/** The address of a choice: the default parts are left out, so the plain page is `/analytics`. */
export function hrefFor(days: RangeDays, network: Network): string {
  const p: string[] = [];
  if (days !== DEFAULT_RANGE) p.push(`range=${days}`);
  if (network !== DEFAULT_NETWORK) p.push(`net=${network}`);
  return p.length ? `/analytics?${p.join("&")}` : "/analytics";
}
