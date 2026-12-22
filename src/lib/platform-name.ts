// The ONE place that turns a platform id into the name a person reads, and the sentences that used to say "Bluesky" no matter
// which platform the post was for (M5 design 1d, test 47). Before M5 only Bluesky could be posted to, so those sentences were
// hard-coded; an X post would have said it was being sent to the wrong platform.
//
// Rule for every sentence below: with "bluesky" the text is BYTE FOR BYTE what it was before (the old assertions run unedited);
// with any other platform the word "Bluesky" never appears. src/lib/platform-name.test.ts renders each one for x and linkedin.
import { PLATFORM_RULES, isPlatformId } from "@/platforms/rules";

/** "Bluesky", "X", "LinkedIn", "Threads". An id we do not know is shown as it is (never an empty string). */
export function platformName(platform: string): string {
  return isPlatformId(platform) ? PLATFORM_RULES[platform].label : platform;
}

/** status.ts: a published post. */
export const liveDetail = (platform: string) => `Your post is live on ${platformName(platform)}.`;

/** status.ts: the platform did not say whether the post went out. */
export const notSureDetail = (platform: string) =>
  `We're not sure yet whether this went out. ${platformName(platform)} didn't give us a clear answer, so we're checking. ` +
  "This page updates by itself. Please don't post it again until it says Live or Failed.";

/** status.ts: the request is on its way. */
export const sendingDetail = (platform: string) => `Sending it to ${platformName(platform)} now.`;

/** schedule.ts / schedule-messages.ts: the user tried to change a post that is in flight. */
export const alreadySendingMessage = (platform: string, stuckUnknown = false) =>
  stuckUnknown
    ? notSureCannotChangeMessage(platform)
    : `It is being sent to ${platformName(platform)} right now, so it can no longer be changed. This page will show whether it went out.`;

/** page.tsx: a post needs a connection that does not exist. */
export const connectFirstMessage = (platform: string) => `Connect ${platformName(platform)} first.`;

/** publish.ts: the saved login cannot be decrypted. Nothing was sent. */
export const cannotDecryptMessage = (platform: string) =>
  `Spectravo could not unlock the saved ${platformName(platform)} login (is ENCRYPTION_KEY the one used when you connected?). Reconnect ${platformName(platform)}. Nothing was posted.`;

/** resolve-unknown.ts: the platform has no such post. */
export const noRecordMessage = (platform: string) => `${platformName(platform)} has no record of this post. Nothing was posted.`;

/** publish.ts: nobody built a provider for this platform. Nothing was sent. (S-135 F7: it used to print the raw id, `"x"`, with quotes.) */
export const noProviderMessage = (platform: string) => `Spectravo cannot post to ${platformName(platform)} yet. Nothing was posted.`;

// ---- S-159 F1: the "unknown" sentences for a platform nobody can look up for us (lookupPolicy "human-only", src/lib/human-only.ts) ----
// For Bluesky the old sentences above stay exactly as they were ("we're checking", "this page updates by itself": true, the resolver
// looks). For LinkedIn they were false: nothing ever looks, nothing ever refreshes. These say what is true: the post may be live, Spectravo
// cannot look, a person must, and Spectravo will not send it again by itself. None of them says "checking", "updates by itself" or "Live or Failed".

/** What a person does, in plain words. Takes the DISPLAY name ("LinkedIn"). The alert text uses the same words. */
export const lookByHandWords = (name: string) =>
  `Spectravo cannot look up your ${name} posts, so please open ${name}, go to your profile and look at Posts. Spectravo will not send it again by itself.`;

/** status.ts, when no stored sentence exists for an unknown attempt of a human-only platform (normally the stored sentence is shown). */
export const notSureHumanDetail = (platform: string) =>
  `We're not sure yet whether this went out. ${platformName(platform)} didn't give us a clear answer. It may or may not be live. ${lookByHandWords(platformName(platform))}`;

/**
 * S-161 F1: the person tried to change a post of a human-only platform whose newest attempt is `unknown`. Nothing is being sent and no page
 * will ever show the outcome, so the "already_sending" sentences ("being sent right now", "this page will show", "reload to see") are false.
 * The same words serve cancelVariant, moveToScheduled and the post page's ?m=already_sending banner.
 */
export const notSureCannotChangeMessage = (platform: string) =>
  `Spectravo is not sure whether this went out, so it cannot be changed. Open ${platformName(platform)}, go to your profile and look at Posts.`;

/** resolve-unknown.ts: the worker died before the platform answered. The Bluesky sentence is the old one, byte for byte. */
export const interruptedMessage = (platform: string | null, humanOnly: boolean) =>
  humanOnly && platform
    ? `Spectravo stopped before it heard back from ${platformName(platform)}. The post may or may not have gone out. ${lookByHandWords(platformName(platform))}`
    : "Spectravo stopped before it heard back from the platform. The post may or may not have gone out. We are checking.";

/** publish.ts: something unexpected happened after the call started. The Bluesky sentence is the old one, byte for byte. */
export const unexpectedErrorMessage = (platform: string | null, humanOnly: boolean) =>
  humanOnly && platform
    ? `Spectravo hit an unexpected error while posting. The post may or may not have gone out. ${lookByHandWords(platformName(platform))}`
    : "Spectravo hit an unexpected error while posting. The post may or may not have gone out. We are checking.";

// ---- M5a A3: a login that ended. Same rule as above: the platform's name comes from platformName, never a hard-coded word. ----

/** publish.ts: the post was claimed, then its login was found ended. Stored on the attempt that was refused before sending. Nothing was sent. */
export const loginEndedPausedMessage = (platform: string) =>
  `Your ${platformName(platform)} login ended before this was sent. Nothing was posted. The post is paused, not lost: reconnect ${platformName(platform)} to resume it.`;

/**
 * S-165 F1: a post that was paused because its login ended and then became Missed (the reconnect came too late, or it waited more than 7
 * days). The TRUE cause is the login, never "the worker was probably not running". Stored on the attempt row (error_code login_ended_missed)
 * and used word for word by the post page, /week and the alert.
 */
export const loginEndedMissedMessage = (platform: string, graceMinutes: number) =>
  `Your ${platformName(platform)} login had ended and was not reconnected within ${graceMinutes} minutes of this post's time, so it was NOT posted late. Nothing was posted.`;

/**
 * S-165 F2: LinkedIn refused a post because of a login that the person REPLACED (reconnected) while the post was on its way. Nothing was
 * posted, the new login is fine, and Spectravo tries again with it. Stored on that attempt; the retry sentence on screen quotes it.
 */
export const loginReplacedMessage = (platform: string) =>
  `Your ${platformName(platform)} login was replaced while this post was being sent, so ${platformName(platform)} refused the old one. Nothing was posted. Spectravo will try again with the new login.`;

/**
 * S-168 G2 (Skeptic S-166): the last sentence of a post that became Missed because its login ended. "Reconnect LinkedIn" is only the right
 * instruction while the login is STILL ended; the commonest road to this Missed is a reconnect that came too late, and telling a person who
 * just reconnected to reconnect suggests it failed. No final full stop: the page adds "." and the alert adds ": <link>".
 * `loginActive` undefined = not known by the caller: the old words, so an older caller changes nothing.
 */
export const loginEndedNextStep = (name: string, loginActive?: boolean) =>
  loginActive === true ? `${name} is connected again, so you can post it now or pick a new time` : `Reconnect ${name}, then post it now or pick a new time`;

/**
 * M5a A5: a post a PERSON settled with "It is live" (design 6b: labelled "confirmed by you", never "confirmed by LinkedIn"). Spectravo could not
 * check it with the platform, and the sentence says so, so nobody mistakes it for the platform's own confirmation.
 */
export const liveConfirmedByYouDetail = (platform: string) => `Your post is live on ${platformName(platform)}. This is confirmed by you: Spectravo could not check it with ${platformName(platform)}.`;

/** week-view.ts: the one line added to the "not sure yet" row of a platform nobody can look up, so /week and the post page lead to the same place. */
export const openToCheckLine = "Open the post and tell Spectravo what you found.";
