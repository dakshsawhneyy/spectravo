// The words of an alert (title, body, link), as a PURE function: no network, no database, no env, no provider.
//
// Why this is its own file: the marketing site (website/) renders the app's real alert text at build
// time. It must build with only `cd website && npm install`, so it can only import modules that need
// nothing from the app's own dependencies. alerts.ts re-exports everything here, so the app's
// imports (`@/lib/alerts`) and behaviour are unchanged. The text below is the text that was in alerts.ts, moved, not
// rewritten (src/lib/split-equivalence.test.ts compares it with the frozen original, string by string).
// Allowed imports: pure modules only (src/lib/split-pure-imports.test.ts walks them and fails on anything else).
import { doublePostWarning, earlierLookWords } from "@/lib/check-by-hand-words";
import { lookByHandWords, loginEndedNextStep } from "@/lib/platform-name";
import { formatInZone, formatUtc } from "@/lib/schedule-time";

/** The same values as ALERT_KINDS in src/db/schema.ts (alerts.ts checks at compile time that they match). */
export type AlertMessageKind = "live" | "failed" | "missed" | "unknown_stuck" | "connection_expiring" | "connection_expired" | "check_needed";

export type AlertContext = {
  kind: AlertMessageKind;
  platformName: string; // "Bluesky"
  accountLabel: string;
  postBody: string;
  /** The user's chosen time and zone (for "missed"). */
  scheduledAt: Date | null;
  timeZone: string | null;
  /** The platform's link to the live post (for "live"). */
  externalUrl: string | null;
  /** The plain sentence stored on the newest attempt (for "failed"). */
  errorMessage: string | null;
  attemptsMade: number;
  /** The user's public profile page, to check by hand (for "unknown_stuck"). */
  profileUrl: string | null;
  /** S-159 F1: the platform has no automatic lookup (lookupPolicy "human-only"): "Spectravo has been checking" would be false, and the label is a display name, not a handle. */
  humanOnly?: boolean;
  /** Spectravo's own status page for the post. */
  statusUrl: string;
  graceMinutes: number;
  /** M5, account alerts: the date after which the login stops working (LinkedIn: 60 days after connecting). */
  hardExpiresAt?: Date | null;
  /** M5a A3, `connection_expired` only: how many posts of this login are paused right now (read when the alert is sent). */
  pausedCount?: number;
  /** S-165 F1, `missed` only: the post was PAUSED because its login ended and then became Missed, so the cause is the login (not the worker). */
  loginEnded?: boolean;
  /** S-168 G2, `missed` + loginEnded only: the login works again NOW (read when the alert is sent), so the words do not tell the person to reconnect. */
  loginActive?: boolean;
  /** S-178 N1, `missed` only: a person looked for this post on the platform and did not see it, and nothing newer was tried. "Nothing was posted" is NOT proven then. */
  lookedNotSeen?: boolean;
};

export type AlertMessage = { title: string; body: string; link: string; urgent: boolean };

/** "@handle" for a platform whose account label is a handle (Bluesky), the plain display name for one where it is a person's name (LinkedIn). */
const atLabel = (c: AlertContext) => (c.humanOnly ? c.accountLabel : `@${c.accountLabel}`);

export function excerpt(text: string, max = 100): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export function buildAlertMessage(c: AlertContext): AlertMessage {
  const quoted = `"${excerpt(c.postBody)}"`;
  switch (c.kind) {
    case "live":
      return {
        title: `Your post is live on ${c.platformName}`,
        body: [quoted, c.externalUrl ? `See it: ${c.externalUrl}` : "", `Details: ${c.statusUrl}`].filter(Boolean).join("\n"),
        link: c.externalUrl ?? c.statusUrl,
        urgent: false,
      };
    case "failed":
      return {
        title: `A post to ${c.platformName} did not go out`,
        body: [
          `${quoted} (to ${atLabel(c)})`,
          `What happened: ${c.errorMessage ?? "Spectravo could not publish it."}`,
          c.attemptsMade > 1 ? `Spectravo tried ${c.attemptsMade} times.` : "",
          // S-178 N2: a person looked for an earlier attempt: warn BEFORE the line that sends it again.
          c.lookedNotSeen ? doublePostWarning(c.platformName) : "",
          `Open it to fix or try again: ${c.statusUrl}`,
        ]
          .filter(Boolean)
          .join("\n"),
        link: c.statusUrl,
        urgent: true,
      };
    case "missed": {
      const when = c.scheduledAt ? `${formatInZone(c.scheduledAt, c.timeZone)} (${c.timeZone ?? "UTC"})` : "its scheduled time";
      return {
        title: c.lookedNotSeen ? `A scheduled ${c.platformName} post was not sent (missed)` : `A scheduled ${c.platformName} post was NOT posted (missed)`,
        body: [
          `${quoted} (to ${atLabel(c)})`,
          c.loginEnded
            ? // S-165 F1: the post was paused because its login ended. The cause is the login, never "the worker".
              `It was scheduled for ${when}, but your ${c.platformName} login had ended and was not reconnected within ${c.graceMinutes} minutes of that time, so it was NOT posted late.`
            : `It was scheduled for ${when}, but Spectravo could not send it within ${c.graceMinutes} minutes of that time (the worker was probably not running), so it was NOT posted late.`,
          // S-178 N1: a person looked for this post earlier. Say what is known, and warn BEFORE the line that sends it again.
          ...(c.lookedNotSeen ? [earlierLookWords(c.platformName), doublePostWarning(c.platformName)] : []),
          c.loginEnded ? `${loginEndedNextStep(c.platformName, c.loginActive)}: ${c.statusUrl}` : `Post it now or pick a new time: ${c.statusUrl}`,
        ].join("\n"),
        link: c.statusUrl,
        urgent: true,
      };
    }
    case "unknown_stuck":
      if (c.humanOnly) {
        // Nothing has been checking (it cannot), and the account label is a person's display name, so no "@". No profile link either: we
        // store no handle and have no verified address for "my posts" (LinkedIn's own address is only known for a post, LA-01), so the link is Spectravo's page.
        return {
          title: `Please check ${c.platformName}: Spectravo cannot tell if a post went out`,
          body: [
            `${quoted} (to ${c.accountLabel})`,
            `${c.platformName} never gave a clear answer, and it may or may not be live. ${lookByHandWords(c.platformName)} Do not post it again until you have looked.`,
            `Details: ${c.statusUrl}`,
          ].join("\n"),
          link: c.statusUrl,
          urgent: true,
        };
      }
      return {
        title: `Please check ${c.platformName}: Spectravo cannot tell if a post went out`,
        body: [
          `${quoted} (to @${c.accountLabel})`,
          `${c.platformName} never gave a clear answer and Spectravo has been checking for over an hour. It may or may not be live. Do not post it again until you have looked.`,
          c.profileUrl ? `Check your profile: ${c.profileUrl}` : "",
          `Details: ${c.statusUrl}`,
        ]
          .filter(Boolean)
          .join("\n"),
        link: c.profileUrl ?? c.statusUrl,
        urgent: true,
      };
    // M5: account-level kinds. They carry no post: the words come from the connection (platform, account, date) only.
    case "connection_expired": {
      // A3: how many posts are paused is read when the alert is SENT (send-alerts.ts), so it is true then. Undefined = not asked (older callers): the original sentence.
      const n = c.pausedCount;
      const who = atLabel(c); // a display name (LinkedIn) is not a handle: no "@"
      const posts =
        n === undefined
          ? `Posts that were waiting for ${c.platformName} are paused, not lost. Reconnect to resume them: ${c.statusUrl}`
          : n === 0
            ? `No posts were waiting for ${c.platformName}. Reconnect to post there again: ${c.statusUrl}`
            : `${n} ${n === 1 ? "post that was" : "posts that were"} waiting for ${c.platformName} ${n === 1 ? "is" : "are"} paused, not lost. Reconnect to resume ${n === 1 ? "it" : "them"}: ${c.statusUrl}`;
      return {
        title: `Your ${c.platformName} login ended`,
        body: [
          `The saved ${c.platformName} login for ${who} no longer works.`,
          posts,
          // S-165 F5.2: the truth about the grace. A post that is too late by the time of the reconnect is never posted late.
          n !== undefined && n > 0 ? `A post that is more than ${c.graceMinutes} minutes past its time by then becomes Missed: it is never posted late.` : "",
        ]
          .filter(Boolean)
          .join("\n"),
        link: c.statusUrl,
        urgent: true,
      };
    }
    case "connection_expiring":
      return {
        title: `Your ${c.platformName} login ends soon`,
        body: [
          `The saved ${c.platformName} login for @${c.accountLabel} stops working ${c.hardExpiresAt ? `on ${formatUtc(c.hardExpiresAt)}` : "soon"}.`,
          `Reconnecting before then takes one click: ${c.statusUrl}`,
        ].join("\n"),
        link: c.statusUrl,
        urgent: false,
      };
    case "check_needed":
      // M5a A5 (design 5d, 6b): sent when an `unknown` post of a platform nobody can look up has waited its minutes (LinkedIn: 5). Built HERE, at send
      // time, from the rows (no secret and no text are stored in the alert). A label that is a display name gets no "@".
      return {
        title: `${c.platformName} did not confirm your post; please check`,
        body: [
          `${quoted} (to ${atLabel(c)})`,
          `${c.platformName} did not confirm this post, so it may or may not be live. ${lookByHandWords(c.platformName)}`,
          `Then tell Spectravo what you found. Do not post it again until you have looked: ${c.statusUrl}`,
        ].join("\n"),
        link: c.statusUrl,
        urgent: true,
      };
  }
}
