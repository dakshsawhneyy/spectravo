// The words of the check-by-hand screen (M5a A5, design 6b). ONE module, platform-neutral: every sentence takes the display name ("LinkedIn")
// as a parameter, so X (B1) reuses the screen with its own name and its own minutes without a single word of this file changing.
// Plain words for a person who is not technical: no "API", "token", "status code", "CAS". Nothing here says "confirmed by LinkedIn": what a person
// tells Spectravo is "confirmed by you".

export type CheckWords = {
  heading: string;
  lines: string[];
  linkLabel: string;
  linkHint: string;
  liveButton: string;
  againSummary: string;
  againWarning: string;
  againConfirm: string;
  editButton: string;
  editNote: string;
  /** Why "Let me edit" is not offered (another attempt of this tab may still be live). */
  editBlocked: string;
  /** Shown instead of the two "not there" buttons while the gate is closed. `minutesLeft` is rounded up, at least 1. */
  gateNote: string;
};

/** Why Spectravo cannot look the post up, per platform (A0 F21 for LinkedIn: reading your own posts is refused). A platform with no entry says nothing about why. */
const WHY_NO_LOOKUP: Record<string, string> = { linkedin: "LinkedIn does not let Spectravo read your posts." };

export function checkByHandWords(name: string, input: { afterMinutes: number; minutesLeft: number; platform?: string }): CheckWords {
  const why = input.platform && Object.hasOwn(WHY_NO_LOOKUP, input.platform) ? `${WHY_NO_LOOKUP[input.platform]} ` : "";
  const after = Math.max(1, Math.round(input.afterMinutes));
  const left = Math.max(1, Math.ceil(input.minutesLeft));
  return {
    heading: `${name} did not confirm this post`,
    lines: [
      `${name} did not give Spectravo a clear answer, so this post may or may not be live.`,
      `${why}Please open ${name}, go to your profile and look at Posts.`,
      "Then tell Spectravo what you found. Spectravo will not send it again by itself.",
    ],
    linkLabel: "Link to the post (optional)",
    linkHint: `Paste the address of the post from ${name}. Spectravo keeps it only if it really is a link to a post on ${name}; otherwise the post is still marked live, without the link.`,
    liveButton: "It is live",
    againSummary: "It is not there: send it again",
    againWarning: `Spectravo will send the same text again, as a new try that you started. If the first one shows up on ${name} later, you will have the same post twice. When you are not sure, wait 10 minutes and look again.`,
    againConfirm: "Yes, send it again",
    editButton: "It is not there: let me edit",
    editNote: "Nothing is sent. The post goes back to Failed so you can change the words, then schedule it again.",
    editBlocked: "The words of this post cannot be changed here: an earlier try of it may still be live. You can send it again, or copy it into a new post.",
    gateNote:
      `${name} can be slow to show a post, so sending it again or changing it opens ${after} ${after === 1 ? "minute" : "minutes"} after Spectravo sent it (in about ${left} ${left === 1 ? "minute" : "minutes"}). ` +
      `If you can already see the post on ${name}, press "It is live".`,
  };
}

/** Stored on the attempt a person settled with "It is not there" (publish_attempts.error_message). Nothing was posted by THAT attempt as far as the person could see. */
export const confirmedAbsentMessage = (name: string) => `You looked on ${name} and the post was not there. Nothing was posted.`;

/** The words for the post page's ?m= banner after each action. `{platform}` is replaced by the display name (messageFor). */
export const CHECK_MESSAGES: Record<string, string> = {
  checked_live: "Marked as live. This is confirmed by you: Spectravo could not check it with {platform}.",
  checked_live_no_link: "Marked as live. This is confirmed by you. The link was not saved: it does not look like a link to a post on {platform}.",
  checked_again: "Sending it again now. This is a new try that you started.",
  checked_edit: "Nothing was sent. The post is back to Failed, and you can change the words now.",
  check_too_early: "It is too early for that. {platform} can be slow to show a post, so Spectravo opens this a few minutes after it sent the post. Nothing was changed.",
  check_changed: "This post changed since you opened the page (it may already be settled). Nothing was changed. Look at the card below.",
  check_confirm: "Nothing was sent. Press \"Yes, send it again\" to confirm.",
  check_reconnect: "Reconnect {platform} first. Nothing was sent.",
  check_cannot_edit: "The words of this post cannot be changed: an earlier try of it may still be live. Nothing was changed.",
  check_not_available: "Spectravo cannot settle this post by hand. Nothing was changed.",
  check_not_found: "That post does not exist.",
  check_empty: "The text is empty. Nothing was changed.",
  check_over_limit: "The new text is longer than {platform} allows. Nothing was changed.",
  check_edited: "Saved. The words are changed. Nothing was sent: schedule it again when you are ready.",
};

/** The codes above that are good news (the banner is drawn green). */
export const CHECK_OK_CODES = new Set(["checked_live", "checked_live_no_link", "checked_again", "checked_edit", "check_edited"]);
