// The words that go with one ledger line (scope 4.1, 4.3, section 1, 12). Plain, first person where it is Daksh's own record, and never a claim the data does not back.
// "Nothing was posted" is said ONLY where it is true: never for a post with a look flag (scope 8, 12c).
import { boxOf, hasLookFlag } from "./summary.mjs";

/** The second line under a sent post, only where the export proves it (rev 2, N5). */
export const RESENT_TEXT = {
  me_after_missed: "sent by me after a Missed",
  me_after_look: "re-sent by me, after my look",
  me: "re-sent by me",
  auto_or_me: "automatic retry, or re-sent by me (the export cannot tell which)",
};

/**
 * @returns {{ headline: string, second: string|null, small: string|null }}
 */
export function labelOf(line) {
  const look = hasLookFlag(line);
  switch (line.outcome) {
    case "sent":
      return { headline: line.tries >= 1 ? `Sent on try ${line.tries}` : "Sent", second: line.resentBy ? RESENT_TEXT[line.resentBy] : null, small: null };
    case "sent_confirmed_by_me":
      return { headline: "Sent, confirmed by me", second: null, small: "I looked at the platform and pressed \"It is live\"." };
    case "removed_by_me":
      return { headline: "Sent, removed by me later", second: line.resentBy ? RESENT_TEXT[line.resentBy] : null, small: "No link is kept for a post I took down." };
    case "not_posted_platform_said_so":
      return { headline: "Did not go out", second: null, small: "The platform refused it. Nothing was posted." };
    case "not_seen_may_be_live":
      return { headline: "Not seen, may be live", second: null, small: "A lookup or I looked and did not see it. It may still show up." };
    case "missed":
      return look
        ? { headline: "Missed, and not seen when looked", second: null, small: "It was due and Spectravo did not send it in time. I looked and did not see it, so it may be live." }
        : { headline: "Missed", second: null, small: "It was due and Spectravo did not send it in time. It is not sent on its own afterwards. Nothing was posted." };
    case "unsure_now":
      return { headline: "Not sure right now", second: null, small: "The platform gave no clear answer yet." };
    case "waiting":
      return { headline: "Waiting", second: null, small: "Not an outcome yet." };
    case "cancelled":
      return { headline: "Cancelled by me", second: null, small: look ? "Not seen when I looked: it may be live." : null };
    default:
      throw new Error("a ledger line has an outcome the page does not know");
  }
}

/** The letter of one mark in the strip (a letter, never colour alone). */
export function markLetter(line) {
  const box = boxOf(line);
  if (box === "sent") return line.outcome === "sent" && line.tries >= 2 ? "T" : "S";
  return { did_not_go_out: "N", not_seen_may_be_live: "L", not_sure_now: "?", waiting: "W", cancelled: "C" }[box];
}
export const MARK_LEGEND = [
  ["S", "Sent"],
  ["T", "Sent after more than one try"],
  ["N", "Did not go out"],
  ["L", "Not seen, may be live"],
  ["?", "Not sure right now"],
  ["W", "Waiting"],
  ["C", "Cancelled by me"],
];
