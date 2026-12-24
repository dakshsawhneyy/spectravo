// The short list of outside addresses the free tool pages may cite (verified-sources.json), and the helpers that check the pages' words against it.
// Unit tests never touch the network: they only compare the pages' links with this list. Whether the list is still TRUE (an address can die, a
// platform can change a number) is checked by hand with `npm run check:sources` (scripts/check-sources.mjs, needs the internet); see website/README.md.
import list from "./verified-sources.json";

export type VerifiedSource = {
  /** the address shown to the reader */
  url: string;
  /** the address the re-check script downloads when the shown one is a web page around the real file */
  fetchUrl?: string;
  /** ISO date (YYYY-MM-DD): the day someone opened it and read the sentence in `says` */
  checkedOn: string;
  says: string;
  /** phrases that must still be in the downloaded page */
  mustContain: string[];
};

export const VERIFIED_SOURCES: readonly VerifiedSource[] = list.sources;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-12-22" -> "22 Dec 2026" (the way the pages write a date). */
export function plainDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) throw new Error(`not a YYYY-MM-DD date: ${iso}`);
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
}

/** The oldest check date in the list, as the pages write it: the pages must never claim the rules were read more recently than that. */
export function oldestCheck(sources: readonly VerifiedSource[] = VERIFIED_SOURCES): string {
  return plainDate([...sources].map((s) => s.checkedOn).sort()[0]);
}

const ADDRESS = /https?:\/\/[^\s"'<>)\]`\\,;]+/g;

/** Every web address written in `text` that is not in the list. A trailing full stop is not part of the address. */
export function unverifiedUrls(text: string, sources: readonly VerifiedSource[] = VERIFIED_SOURCES): string[] {
  const ok = new Set(sources.map((s) => s.url));
  const bad: string[] = [];
  for (const m of text.matchAll(ADDRESS)) {
    const url = m[0].replace(/[.:]+$/, "");
    if (!ok.has(url)) bad.push(url);
  }
  return bad;
}
