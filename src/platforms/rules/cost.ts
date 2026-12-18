// X cost line (M4 slice S5a; work/builder/m4-design.md section 6).
//
// Source: https://docs.x.com/x-api/getting-started/pricing, read 5 Dec 2026 (Skeptic confirmed):
//   "Post: Create" $0.015 per request, "Post: Create (with URL)" $0.200 per request, "subject to change".
// ASSUMPTION (the page does not define it): any URL that twitter-text detects triggers the $0.20 rate. twitter-text
// treats a bare domain ("spectravo.dev") as a URL, so a post of Daksh's own will often show $0.20. That is why the
// line ALWAYS names the exact text that triggered it, so the user can see for themselves and change it.
// Prices live here, in code. They are never fetched.
//
// Pure: no clock of its own (the caller can inject `now`), no network, no Node modules (design N6).
import { extractUrlsWithIndices } from "./twitter";
import { prepareText } from "./common";

export const X_PRICE = {
  plain: 0.015,
  withUrl: 0.2,
  /** The day the prices were last read from X's page. Bump it when someone re-reads the page. (7 Dec: S-074/S-076 re-read the pricing page; nothing was live-tested: the label stays "estimated".) */
  checkedOn: "2026-12-07",
  source: "https://docs.x.com/x-api/getting-started/pricing",
  /** Older than this and the line says the price may be out of date. */
  staleAfterDays: 90,
} as const;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-12-05" -> "5 Dec 2026" (no locale: the same text in every browser and in Node). */
export function priceDateLabel(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

export type XCost = {
  /** Dollars per post. */
  amount: number;
  /** "$0.015" or "$0.20" */
  display: string;
  /** The exact piece of the text that makes X charge the link rate, or null. */
  trigger: string | null;
  /** What it would cost without that link. */
  withoutDisplay: string;
  checkedOnLabel: string;
  ageDays: number;
  /** The price is older than `staleAfterDays`. */
  stale: boolean;
};

const money = (n: number) => `$${n === X_PRICE.plain ? "0.015" : n.toFixed(2)}`;

export function xCost(text: string, now: Date = new Date()): XCost {
  const prepared = prepareText(text);
  const urls = prepared ? extractUrlsWithIndices(prepared) : [];
  const trigger = urls.length > 0 ? urls[0].url : null;
  const amount = trigger ? X_PRICE.withUrl : X_PRICE.plain;
  const [y, m, d] = X_PRICE.checkedOn.split("-").map(Number);
  const ageDays = Math.floor((now.getTime() - Date.UTC(y, m - 1, d)) / 86_400_000);
  return {
    amount,
    display: money(amount),
    trigger,
    withoutDisplay: money(X_PRICE.plain),
    checkedOnLabel: priceDateLabel(X_PRICE.checkedOn),
    ageDays,
    stale: ageDays > X_PRICE.staleAfterDays,
  };
}

/**
 * The reason clause (S-151 F6). A full https:// address is a link on X's own pricing page ("Post: Create (with URL)"), so it may say "counts as a link".
 * A bare domain (spectravo.dev) is XA-01, which is UNKNOWN until the live check: the sentence says X MAY count it and that this is not confirmed.
 */
const because = (trigger: string) => (/^https?:\/\//i.test(trigger) ? `because ${trigger} counts as a link` : `because X may count ${trigger} as a link (not confirmed yet)`);

/** The two sentences the composer shows under the X text. `short` is the one-line version for the preview card. Every price is "estimated": nobody has seen X's bill for a real post yet (B0), and what counts as a link is X's to say (XA-01, XA-02). */
export function xCostLines(c: XCost): { price: string; source: string; short: string } {
  const price = c.trigger
    ? `Estimated cost: about ${c.display} ${because(c.trigger)} (without it: ${c.withoutDisplay}).`
    : `Estimated cost: about ${c.display} to post (no link in the text).`;
  const source = c.stale
    ? `Price from X's page, checked ${c.checkedOnLabel}. That was ${c.ageDays} days ago, so it may be out of date.`
    : `Price from X's page, checked ${c.checkedOnLabel}.`;
  const base = c.trigger ? `About ${c.display} to post (estimated), ${because(c.trigger)}.` : `About ${c.display} to post (estimated).`;
  const short = c.stale ? `${base} Price may be out of date.` : base;
  return { price, source, short };
}

// ---- the number that is STORED with an attempt, and the caption on the Schedule button -------------------------------------------------------

/** What one X post is estimated to cost, as it is stored on the attempt: whole micro-dollars ($0.015 = 15000, no float drift) and the basis it came from. */
export type CostEstimate = { microUsd: number; basis: string; display: string };

/**
 * The ONE price function (design 7a): the preview line above, the caption on the Schedule button and the worker's stored estimate all come from
 * here, so there is no second price table. Only X charges per post; every other platform answers null (nothing is stored for them).
 * `basis` names the rate and the day the price was read ("x_with_url@2026-12-07"), so a later price change never rewrites an old estimate.
 */
export function costFor(platform: string, text: string): CostEstimate | null {
  if (platform !== "x") return null;
  const c = xCost(text);
  return { microUsd: Math.round(c.amount * 1_000_000), basis: `${c.trigger ? "x_with_url" : "x_plain"}@${X_PRICE.checkedOn}`, display: c.display };
}

/** "$0.015", "$0.20", "$0.215": whole micro-dollars back to the way the screen writes money. */
export function usdFromMicro(micro: number): string {
  const d = micro / 1_000_000;
  return `$${Math.abs(d - Math.round(d * 100) / 100) < 1e-9 ? d.toFixed(2) : d.toFixed(3)}`;
}

/** The caption after "Schedules to: ... X (...)" for the X texts about to be scheduled (design 7a layer 2). Null when there is none. More than one X text: the sum. */
export function scheduleCostCaption(xTexts: string[]): string | null {
  const costs = xTexts.map((t) => costFor("x", t)!);
  if (costs.length === 0) return null;
  const sum = costs.reduce((n, c) => n + c.microUsd, 0);
  return costs.length === 1 ? `about ${usdFromMicro(sum)}, estimated` : `about ${usdFromMicro(sum)} for ${costs.length} X posts, estimated`;
}
