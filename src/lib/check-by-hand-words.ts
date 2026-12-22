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

/**
 * The design-6b warning (S-174 F1). It goes wherever a person can send the post again: inside the "send it again" box AND next to "let me edit",
 * the words form and "Post it now" / "Schedule it again" of a tab that was settled with "It is not there". Looking once at minute 5 is not proof:
 * LinkedIn may still show the first post later (whether it refuses an identical second one is UNKNOWN, a0-facts), and then there are two.
 */
export const doublePostWarning = (name: string) =>
  `If the first one shows up on ${name} later, you will have the same post twice. When you are not sure, wait 10 minutes and look again.`;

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
    againWarning: `Spectravo will send the same text again, as a new try that you started. ${doublePostWarning(name)}`,
    againConfirm: "Yes, send it again",
    editButton: "It is not there: let me edit",
    editNote: `Nothing is sent by this button. The post goes back to Failed so you can change the words, then schedule it again. ${doublePostWarning(name)}`,
    editBlocked: "The words of this post cannot be changed here: an earlier try of it may still be live. You can send it again, or copy it into a new post.",
    gateNote:
      `${name} can be slow to show a post, so sending it again or changing it opens ${after} ${after === 1 ? "minute" : "minutes"} after Spectravo stopped waiting for ${name}'s answer (in about ${left} ${left === 1 ? "minute" : "minutes"}). ` +
      `If you can already see the post on ${name}, press "It is live".`,
  };
}

/**
 * Stored on the attempt a person settled with "It is not there" (publish_attempts.error_message), and shown WORD FOR WORD by the post page, /week,
 * the alerts and the export (the screens read it again from the attempt's code, see describeVariant). S-174 F1: it says only what is KNOWN: the
 * person looked and did not see the post. It never says "Nothing was posted": the post can still show up later, and Spectravo cannot check.
 */
export const confirmedAbsentMessage = (name: string) =>
  `You looked on ${name} and did not see this post. It can still show up later, and Spectravo cannot check ${name} for you.`;

/**
 * S-178 N1: the same fact for a post that is NOT in the "It is not there" state any more but whose newest attempt still is the one a person looked for
 * (Cancelled, Missed, Paused after "Schedule it again"): nothing new was tried, so the old look is all anyone knows. Used INSTEAD of "Nothing was posted".
 */
export const earlierLookWords = (name: string) =>
  `Earlier you looked on ${name} and did not see this post. It can still show up later, and Spectravo cannot check ${name} for you.`;

/**
 * S-178 N2: a NEW try failed for good AFTER a person looked for an older attempt of this tab. The stored sentence of the new try says "Nothing was posted." and
 * that is true only about THAT try: the older one can still show up. So the sentence is scoped to the try, and the look is said next to it.
 */
export function scopeToThisAttempt(message: string): string {
  return message.replace(/Nothing was posted(?! by this attempt)/g, "Nothing was posted by this attempt");
}
export function failedAfterEarlierLook(message: string | null | undefined, name: string): string {
  const base = message ? scopeToThisAttempt(message) : "This post could not be published by this attempt.";
  return `${base} ${earlierLookWords(name)}`;
}

/** The note above the words form of such a tab (the form saves words only; the person then presses "Post it now" or "Schedule it again"). */
export const editWordsNote = (name: string) => `Nothing is sent when you save. Then press "Post it now" or "Schedule it again" below. ${doublePostWarning(name)}`;

/** Next to "Post it now" and "Schedule it again" of such a tab: the same warning, where the person actually presses the button. */
export const postAgainNote = (name: string) => `Before you send it again: ${doublePostWarning(name)}`;

/** The words for the post page's ?m= banner after each action. `{platform}` is replaced by the display name (messageFor). */
export const CHECK_MESSAGES: Record<string, string> = {
  checked_live: "Marked as live. This is confirmed by you: Spectravo could not check it with {platform}.",
  checked_live_no_link: "Marked as live. This is confirmed by you. The link was not saved: it does not look like a link to a post on {platform}.",
  checked_again: "Sending it again now. This is a new try that you started.",
  checked_edit: "Nothing was sent. The post is back to Failed, and you can change the words now. If the first one shows up on {platform} later, you will have the same post twice.",
  check_too_early: "It is too early for that. {platform} can be slow to show a post, so Spectravo opens this a few minutes after it stopped waiting for the answer. Nothing was changed.",
  check_changed: "This post changed since you opened the page (it may already be settled). Nothing was changed. Look at the card below.",
  check_confirm: "Nothing was sent. Press \"Yes, send it again\" to confirm.",
  check_reconnect: "Reconnect {platform} first. Nothing was sent.",
  check_cannot_edit: "The words of this post cannot be changed: an earlier try of it may still be live. Nothing was changed.",
  check_not_available: "Spectravo cannot settle this post by hand. Nothing was changed.",
  check_not_found: "That post does not exist.",
  check_empty: "The text is empty. Nothing was changed.",
  check_over_limit: "The new text is longer than {platform} allows. Nothing was changed.",
  check_edited: "Saved. The words are changed. Nothing was sent: schedule it again when you are ready. If the first one shows up on {platform} later, you will have the same post twice.",
};

/** The codes above that are good news (the banner is drawn green). */
export const CHECK_OK_CODES = new Set(["checked_live", "checked_live_no_link", "checked_again", "checked_edit", "check_edited"]);
