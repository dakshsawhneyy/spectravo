// How numbers are written on the report card (R2): whole numbers with their denominator. There is no decimal path: a percentage or a rounded figure
// cannot be produced by this file, so a component that wanted one would have to leave the helper.

/** A whole, non-negative number as text. Anything else is a bug, not a number to show. */
export function whole(n) {
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0) throw new Error("the report card shows whole numbers only (R2)");
  return String(n);
}

/** "3 of 41". */
export function ofN(k, n) {
  if (k > n) throw new Error("a part cannot be larger than the whole");
  return `${whole(k)} of ${whole(n)}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-12-03" -> "3 Dec 2026". Reads the text, never a Date in the reader's zone: a day is a day. */
export function dayText(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day ?? "");
  if (!m) throw new Error("not a day");
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
}
/** "2026-12-24T10:00:00.000Z" -> "24 Dec 2026 (UTC)". */
export const asOfText = (iso) => `${dayText(iso.slice(0, 10))} (UTC)`;
