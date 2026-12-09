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
  /** The day the prices were last read from X's page. Bump it when someone re-reads the page. */
  checkedOn: "2026-12-05",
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

/** The two sentences the composer shows under the X text. `short` is the one-line version for the preview card. */
export function xCostLines(c: XCost): { price: string; source: string; short: string } {
  const price = c.trigger
    ? `About ${c.display} because ${c.trigger} counts as a link (without it: ${c.withoutDisplay}).`
    : `About ${c.display} to post (no link in the text).`;
  const source = c.stale
    ? `Price from X's page, checked ${c.checkedOnLabel}. That was ${c.ageDays} days ago, so it may be out of date.`
    : `Price from X's page, checked ${c.checkedOnLabel}.`;
  const base = c.trigger ? `About ${c.display} to post, because ${c.trigger} counts as a link.` : `About ${c.display} to post.`;
  const short = c.stale ? `${base} Price may be out of date.` : base;
  return { price, source, short };
}
