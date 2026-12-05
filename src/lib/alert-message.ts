// The words of an alert (title, body, link), as a PURE function: no network, no database, no env.
//
// Why this is its own file: the marketing site (website/) renders the app's real alert text at build
// time. It must build with only `cd website && npm install`, so it can only import modules that need
// nothing from the app's own dependencies. alerts.ts re-exports everything here, so the app's
// imports (`@/lib/alerts`) and behaviour are unchanged.
import { formatInZone } from "@/lib/schedule-time";

/** Same four values as ALERT_KINDS in src/db/schema.ts (alerts.ts checks at compile time that they match). */
export type AlertMessageKind = "live" | "failed" | "missed" | "unknown_stuck";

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
  /** Spectravo's own status page for the post. */
  statusUrl: string;
  graceMinutes: number;
};

export type AlertMessage = { title: string; body: string; link: string; urgent: boolean };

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
          `${quoted} (to @${c.accountLabel})`,
          `What happened: ${c.errorMessage ?? "Spectravo could not publish it."}`,
          c.attemptsMade > 1 ? `Spectravo tried ${c.attemptsMade} times.` : "",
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
        title: `A scheduled ${c.platformName} post was NOT posted (missed)`,
        body: [
          `${quoted} (to @${c.accountLabel})`,
          `It was scheduled for ${when}, but Spectravo could not send it within ${c.graceMinutes} minutes of that time (the worker was probably not running), so it was NOT posted late.`,
          `Post it now or pick a new time: ${c.statusUrl}`,
        ].join("\n"),
        link: c.statusUrl,
        urgent: true,
      };
    }
    case "unknown_stuck":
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
  }
}
