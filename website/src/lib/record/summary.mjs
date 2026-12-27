// Every number on the report card comes from here, and from nothing else (R1: no typed totals). Pure functions of the ledger.
import { PLATFORMS } from "./ledger-schema.mjs";

/** The six boxes of "where every platform post stands now" (scope 4.1). A post is in exactly one. Their labels are the page's words. */
export const BOXES = [
  { id: "sent", label: "Sent" },
  { id: "did_not_go_out", label: "Did not go out" },
  { id: "not_seen_may_be_live", label: "Not seen, may be live" },
  { id: "not_sure_now", label: "Not sure right now" },
  { id: "waiting", label: "Waiting" },
  { id: "cancelled", label: "Cancelled by me" },
];
export const PLATFORM_NAMES = { bluesky: "Bluesky", linkedin: "LinkedIn", x: "X" };

/** A look (a person looked and saw nothing, or a lookup found nothing and the text was frozen) or a LinkedIn 422: the post may be live. */
export const hasLookFlag = (line) => line.lookedNotSeen === true || line.maybeLive === true;

/**
 * The box of one ledger line. "Did not go out" holds only posts for which "nothing was posted" is true (rev 2, N3): a Missed post that
 * has a look flag may be live, so it goes to "Not seen, may be live".
 */
export function boxOf(line) {
  switch (line.outcome) {
    case "sent":
    case "sent_confirmed_by_me":
    case "removed_by_me":
      return "sent";
    case "not_posted_platform_said_so":
      return "did_not_go_out";
    case "not_seen_may_be_live":
      return "not_seen_may_be_live";
    case "missed":
      return hasLookFlag(line) ? "not_seen_may_be_live" : "did_not_go_out";
    case "unsure_now":
      return "not_sure_now";
    case "waiting":
      return "waiting";
    case "cancelled":
      return "cancelled";
    default:
      throw new Error("a ledger line has an outcome the page does not know");
  }
}

const zeroBoxes = () => Object.fromEntries(BOXES.map((b) => [b.id, 0]));
const count = (lines, fn) => lines.filter(fn).length;

/** The numbers of one set of lines. */
function numbersFor(lines) {
  const boxes = zeroBoxes();
  for (const l of lines) boxes[boxOf(l)]++;
  return {
    n: lines.length,
    boxes,
    removedByMe: count(lines, (l) => l.outcome === "removed_by_me"),
    confirmedByMe: count(lines, (l) => l.outcome === "sent_confirmed_by_me"),
    cancelledWithLook: count(lines, (l) => l.outcome === "cancelled" && hasLookFlag(l)),
    // what is inside the two boxes that can hold a Missed post (the page says it under the number; the box label alone is the claim)
    refused: count(lines, (l) => l.outcome === "not_posted_platform_said_so"),
    missedNoLook: count(lines, (l) => l.outcome === "missed" && !hasLookFlag(l)),
    notSeenLooked: count(lines, (l) => l.outcome === "not_seen_may_be_live"),
    missedLook: count(lines, (l) => l.outcome === "missed" && hasLookFlag(l)),
  };
}

/** @param {any} ledger */
export function summarize(ledger) {
  const lines = ledger.lines;
  const whole = numbersFor(lines);
  const platforms = Object.fromEntries(PLATFORMS.map((p) => [p, numbersFor(lines.filter((l) => l.platform === p))]));
  const endings = { found_live: 0, proven_absent: 0, settled_by_me: 0, still_unsure: 0, ended_not_recorded: 0 };
  for (const l of lines) if (l.everUnsure && l.unsureEnding) endings[l.unsureEnding]++;
  const days = lines.map((l) => l.day).sort();
  return {
    ...whole,
    platforms,
    along: {
      hadFailedTry: count(lines, (l) => l.everFailed),
      missed: count(lines, (l) => l.everMissed),
      notSure: count(lines, (l) => l.everUnsure),
      notSureEndings: endings,
      held: count(lines, (l) => l.everHeld),
      resentByMe: count(lines, (l) => l.resentBy === "me" || l.resentBy === "me_after_look" || l.resentBy === "me_after_missed"),
      automaticOrMe: count(lines, (l) => l.resentBy === "auto_or_me"),
      lookedNotSeen: count(lines, (l) => l.lookedNotSeen),
      maybeLive: count(lines, (l) => l.maybeLive),
      doubleCandidates: count(lines, (l) => l.doubleCandidate !== null),
    },
    recordStart: days[0] ?? null,
    lastDay: days[days.length - 1] ?? null,
  };
}

/** R6: the six boxes add up to every line, in total and per platform, and the platforms add up to the total. Returns the problems. */
export function sumProblems(summary) {
  const problems = [];
  const sum = (boxes) => Object.values(boxes).reduce((a, b) => a + b, 0);
  if (sum(summary.boxes) !== summary.n) problems.push(`the six boxes add up to ${sum(summary.boxes)}, not to ${summary.n} platform posts`);
  let platformTotal = 0;
  for (const [p, s] of Object.entries(summary.platforms)) {
    if (sum(s.boxes) !== s.n) problems.push(`${p}: the six boxes add up to ${sum(s.boxes)}, not to ${s.n}`);
    platformTotal += s.n;
  }
  if (platformTotal !== summary.n) problems.push(`the platforms add up to ${platformTotal}, not to ${summary.n}`);
  return problems;
}
