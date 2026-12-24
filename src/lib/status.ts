// Turns database state into the words (and the one link) the user sees.
// Pure functions, no database: easy to test, and the ONLY place that decides what
// each state is called, so the wording cannot drift between the dashboard and the status page.
//
//   scheduled, due in the future    -> scheduled  ("Goes out Fri 4 Dec, 22:00 (Asia/Kolkata) = 16:30 UTC")
//   scheduled, due now or overdue   -> queued     (waiting for the worker)
//   scheduled + retry_at            -> retrying   ("did not go out because ..., trying again at ...")
//   publishing                      -> publishing
//   publishing + attempt 'unknown'  -> unknown    ("we're not sure yet, checking..."; for a platform nobody can look up (human-only) the stored
//                                              sentence instead: "please open LinkedIn and look at Posts", and the page stops refreshing)
//   published                       -> live       (with the link)
//   failed                          -> failed     (plain reason)
//   cancelled                       -> cancelled  (the user cancelled; nothing was posted)
//   paused                          -> paused     (a login stopped working; nothing was posted, nothing was lost)
//   missed                          -> missed     (was due, not sent within the grace window; NOT posted late)
//
// S-210: the words themselves now live in status-words.ts (pure, so the website can use them). This file is the app's door: it hands those words
// the real isHumanOnly (provider registry) and the real scrub (alert config), and re-exports everything, so every import of `@/lib/status` is unchanged.
import { describeVariantWith, type Shown, type VariantView } from "@/lib/status-words";
import { isHumanOnly } from "@/lib/human-only";
import { scrub } from "@/lib/alerts";

export { describeWhen } from "@/lib/status-words";
export type { Shown, ShownState, VariantView } from "@/lib/status-words";

export function describeVariant(v: VariantView): Shown {
  return describeVariantWith(v, { isHumanOnly: (platform) => isHumanOnly(platform), scrub: (text) => scrub(text) });
}
