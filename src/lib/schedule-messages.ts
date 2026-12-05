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
  is_draft: "That post is a saved draft, not a sent or scheduled post. Nothing was posted. Open the draft to schedule it.",
  already_sending: "It is being sent to Bluesky right now, so it can no longer be changed. This page will show whether it went out.",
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
 * Look a code up in a message table. Codes come from the URL, so they are attacker-chosen:
 * a plain `table[code]` would also answer for `constructor`, `toString`, `__proto__` ... and the
 * page would show an empty alert box. Only the table's OWN keys count.
 */
export function messageFor(table: Record<string, string>, code: string | undefined): string | undefined {
  return code !== undefined && Object.hasOwn(table, code) ? table[code] : undefined;
}
