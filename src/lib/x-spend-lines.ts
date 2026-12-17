// The words for X money on the dashboard (design 7b), and for the "Not confirmed yet" chip on a post whose X answer never came (design 6a).
// Pure: numbers and dates in, sentences out. The database reads that feed them are in x-spend.ts; the appointment book that will feed the chip
// is slice B1 (NOT built: no X provider yet), so the chip below takes its appointments as a plain argument.
import { usdFromMicro } from "@/platforms/rules/cost";

// ---- the monthly tile ------------------------------------------------------------------------------------------------------------------

export type XMonthSpend = {
  /** Succeeded X attempts this month (UTC). */
  posts: number;
  /** Of those, how many were estimated at the link rate. */
  withLinks: number;
  /** SUM of their stored estimates, micro-dollars. */
  microUsd: number;
  /** "1 Dec": the first of the month the sum starts on (UTC). */
  sinceLabel: string;
};

/**
 * "X this month (estimate): posts $0.43 for 12 posts, 2 with links." The honest limits are part of the tile, not hidden in a tooltip:
 * what is not counted, and where the real number lives. The "checks" line (paid timeline lookups, design 7b) arrives with the X provider.
 */
export function xSpendTile(s: XMonthSpend): { headline: string; notes: string[] } {
  const posts = s.posts === 1 ? "1 post" : `${s.posts} posts`;
  const links = s.withLinks === 0 ? "" : `, ${s.withLinks} with ${s.withLinks === 1 ? "a link" : "links"}`;
  return {
    headline: `X this month (estimate): posts ${usdFromMicro(s.microUsd)} for ${posts}${links}.`,
    notes: [
      `Counted since ${s.sinceLabel} (UTC). X's own billing cycle may start on another day.`,
      "Not counted: posts that failed or were never confirmed (X may or may not have billed them), and what X charges for reading. X's Usage page in the developer console is the real number.",
    ],
  };
}

/** "1 Dec" for the month that contains `now` (UTC), without a locale: the same text in every browser and in Node. */
export function monthSinceLabel(now: Date): string {
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `1 ${months[now.getUTCMonth()]}`;
}

/** The first moment of the month containing `now`, UTC. */
export function monthStartUtc(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

// ---- the "Not confirmed yet" chip -----------------------------------------------------------------------------------------------------

/** One look at X's timeline, done or still ahead. `spare` = the +8 h appointment that only happens if an earlier look failed (design 6a). */
export type Appointment = { at: Date; done: boolean; result?: "nothing" | "found" | "failed" | "full"; spare?: boolean };

export type NotConfirmedInput = {
  sentAt: Date;
  appointments: Appointment[];
  now: Date;
  /** How a time is shown ("21:14"); injected so tests and the screen agree on one zone. */
  time: (d: Date) => string;
  /** "Look at x.com yourself" opens from this many minutes on (design: the human check, minute 15). */
  humanCheckAfterMinutes?: number;
};

const RESULT_WORDS: Record<NonNullable<Appointment["result"]>, string> = {
  nothing: "X showed nothing",
  found: "X showed it",
  failed: "the check did not work",
  full: "X returned too many posts to tell",
};

/**
 * The chip text and the sentence under it. The chip is NEVER "Failed", "Posted" or "Missed": while the answer is unknown the post may be live,
 * so the words stay neutral and the list says what Spectravo did and will do. No red, no failure wording (design 6a).
 */
export function notConfirmedYet(i: NotConfirmedInput): { chip: string; detail: string; humanCheckOpen: boolean } {
  const done = i.appointments.filter((a) => a.done).sort((a, b) => a.at.getTime() - b.at.getTime());
  const ahead = i.appointments.filter((a) => !a.done).sort((a, b) => a.at.getTime() - b.at.getTime());
  const sent = `X did not confirm this post (sent ${i.time(i.sentAt)}). It may be live or not.`;
  const looked = done.map((a) => `at ${i.time(a.at)} (${a.result ? RESULT_WORDS[a.result] : "no result recorded"})`);
  const normal = ahead.filter((a) => !a.spare);
  const spare = ahead.filter((a) => a.spare);
  const parts: string[] = [];
  if (looked.length) parts.push(`Spectravo looked ${looked.join(" and ")}`);
  if (normal.length) parts.push(`${looked.length ? "will look again" : "Spectravo will look"} at ${normal.map((a) => i.time(a.at)).join(" and ")}`);
  if (spare.length) parts.push(`(and, only if a check fails, at ${spare.map((a) => i.time(a.at)).join(" and ")})`);
  const plan = parts.length ? ` ${parts.join(" and ").replace(" and (and,", " (and,")}.` : " Spectravo has no more checks planned.";
  const minutes = (i.now.getTime() - i.sentAt.getTime()) / 60_000;
  const humanCheckOpen = minutes >= (i.humanCheckAfterMinutes ?? 15);
  return { chip: "Not confirmed yet", detail: `${sent}${plan} You can check x.com yourself any time.`, humanCheckOpen };
}
