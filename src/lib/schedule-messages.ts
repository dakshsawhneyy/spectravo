import { PLATFORM_IDS, PLATFORM_RULES, isPlatformId, type PlatformId } from "@/platforms/rules";
import { isStuckUnknown } from "@/lib/human-only";
import { alreadySendingMessage } from "@/lib/platform-name";

// Plain-language sentences for the short codes that travel in the URL after a schedule / cancel /
// reschedule (?p=... on the dashboard, ?m=... on a post page). Only a fixed code ever goes in a URL,
// never a sentence, so a crafted link cannot put words in Spectravo's mouth.
export const SCHEDULE_MESSAGES: Record<string, string> = {
  // problems
  in_the_past: "That time has already passed. Pick a time in the future, or use Post now.",
  too_far: "That is more than 366 days away. Check the year.",
  bad_time: "Pick a date and a time.",
  bad_zone: "That time zone name is not one Spectravo knows. Use a name like Asia/Kolkata or America/New_York.",
  not_found: "That post does not exist.",
  // M4: refusals of moveToScheduled (the one scheduling function). Wording is fixed here; the platform(s) the
  // refusal is about travel as a second short code list (?pl=bluesky,x) and are named by `withPlatforms`.
  empty: "That tab is empty. Write something first. Nothing was scheduled.",
  over_limit: "The text is longer than the platform allows, so nothing was scheduled. Shorten it.",
  nothing_to_schedule: "Nothing to schedule: Bluesky is not connected or is switched off, and Spectravo cannot post to X, LinkedIn or Threads yet. Connect Bluesky or switch it on, then try again.",
  already_scheduled: "Already scheduled. Nothing was changed.",
  already_scheduled_different_text: "This post is already scheduled with different text. Nothing was changed. Open it to see what will go out.",
  state_changed: "Nothing was scheduled because the post changed meanwhile. Reload it and look at each tab.",
  text_changed: "The text is not what you saw (it changed somewhere else), so nothing was scheduled. Reload it and check the text.",
  text_differs: "This tab would post OLD text: it follows the main text, but the main text changed since. Use the main text, or keep this tab's text.",
  frozen: "This text can no longer be changed: an attempt to send it may already be live. Copy it into a new post instead.",
  connection_inactive: "The account needs to be reconnected before scheduling. Nothing was scheduled.",
  unavailable: "Nothing was scheduled. The database did not answer. Try again in a moment.",
  bad_request: "That request was not valid. Reload the page and try again.",
  already_sending: alreadySendingMessage("bluesky"),
  already_live: "It already went out, so it can no longer be changed.",
  already_cancelled: "It is already cancelled.",
  not_changeable: "It cannot be changed in its current state.",
  // good news
  scheduled: "Scheduled. It will go out at the time below.",
  scheduled_gap:
    "Scheduled. The time you picked does not exist on that day in your time zone (the clocks jump forward), so it was moved forward to the next real time. The time below is the one that will be used.",
  scheduled_overlap:
    "Scheduled. The time you picked happens twice on that day in your time zone (the clocks go back). Spectravo uses the first one. The time below is the one that will be used.",
  cancelled: "Cancelled. Nothing will be posted.",
};

/** Codes that are good news (shown without the red "alert" styling). */
export const SCHEDULE_OK_CODES = new Set(["scheduled", "scheduled_gap", "scheduled_overlap", "cancelled"]);

/**
 * "?pl=bluesky,x" -> the platform ids the refusal is about. The value comes from the URL, so only ids from the
 * closed list survive (nothing the visitor typed is ever shown).
 */
export function platformsFromParam(param: string | undefined): PlatformId[] {
  if (!param) return [];
  return [...new Set(param.split(",").map((s) => s.trim()))].filter((s): s is PlatformId => isPlatformId(s)).slice(0, PLATFORM_IDS.length);
}

/** Append the names of the platforms a refusal is about: "... Platform: Bluesky, X." */
export function withPlatforms(message: string, platforms: PlatformId[]): string {
  if (platforms.length === 0) return message;
  return `${message} Platform: ${platforms.map((p) => PLATFORM_RULES[p].label).join(", ")}.`;
}

/**
 * Look a code up in a message table. Codes come from the URL, so they are attacker-chosen:
 * a plain `table[code]` would also answer for `constructor`, `toString`, `__proto__` ... and the
 * page would show an empty alert box. Only the table's OWN keys count.
 *
 * `platform` (M5): the one sentence that names a platform (the "it is being sent" one) says the name of the
 * platform of the post the page is about. Without it the Bluesky text is returned, exactly as before.
 * `stuckUnknown` (S-161 F1): the tab is a human-only platform's `unknown` attempt: nothing is being sent, so the sentence says it is not sure.
 */
export function messageFor(table: Record<string, string>, code: string | undefined, platform?: string, stuckUnknown = false): string | undefined {
  if (code === "already_sending" && platform && Object.hasOwn(table, code)) return alreadySendingMessage(platform, stuckUnknown);
  return code !== undefined && Object.hasOwn(table, code) ? table[code] : undefined;
}

/**
 * S-161 F1: which tab the post page's ?m=already_sending banner is about, and is it stuck. The ?m= code carries no tab, so this is the page's best
 * reading: the first tab that REALLY is in flight (so "being sent" is true), else the first publishing tab (every publishing tab is then stuck
 * `unknown` on a platform nobody can look up: "Spectravo is not sure"), else the first connected tab, as before.
 */
export function bannerTabOf<T extends { status: string; platform: string | null; connected: boolean; attemptStatus: string | null }>(tabs: readonly T[]): { platform: string | undefined; stuckUnknown: boolean } {
  const publishing = tabs.filter((t) => t.status === "publishing");
  const stuck = (t: T) => isStuckUnknown(t.platform, t.attemptStatus);
  const tab = publishing.find((t) => !stuck(t)) ?? publishing[0] ?? tabs.find((t) => t.connected);
  return { platform: tab?.platform ?? undefined, stuckUnknown: !!tab && tab.status === "publishing" && stuck(tab) };
}
