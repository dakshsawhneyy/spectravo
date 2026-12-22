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
// S-210: this file is the PURE half. The words are here, exactly as they were in status.ts (moved, not rewritten); the two things
// that used to be imported from app code (isHumanOnly from the provider registry, scrub from the alert config) come in as `deps`.
// status.ts (the app) passes the real ones, so the app is unchanged; describeVariantPure (below) passes pure stand-ins, for the website.
// Allowed imports: pure modules only (src/lib/split-pure-imports.test.ts walks them and fails on anything else).
import { formatInZone, formatUtc } from "@/lib/schedule-time";
import { liveConfirmedByYouDetail, liveDetail, loginEndedNextStep, notSureDetail, notSureHumanDetail, platformName, sendingDetail } from "@/lib/platform-name";
import { scrubShapes } from "@/lib/scrub-shapes";
import { isHumanOnlyByTable } from "@/lib/human-only-table";
import { confirmedAbsentMessage, doublePostWarning, earlierLookWords, failedAfterEarlierLook } from "@/lib/check-by-hand-words";

/** The error code of an attempt a person settled with "It is not there". Same value as ABSENT_BY_USER_CODE in absent-by-user.ts (that file needs the database types, so it cannot be imported here; a test pins the two together). */
export const ABSENT_BY_USER_CODE_WORDS = "confirmed_absent_by_user";

/** What the words need from the rest of the app. */
export type WordsDeps = {
  /** Nobody can look this platform's posts up by itself (src/lib/human-only.ts). */
  isHumanOnly: (platform: string) => boolean;
  /** Blanks anything that looks like a login token before an error text is shown (alerts.ts scrub). */
  scrub: (text: string) => string;
};

export type ShownState = "scheduled" | "queued" | "retrying" | "publishing" | "unknown" | "live" | "failed" | "cancelled" | "missed" | "paused" | "other";

export type VariantView = {
  status: string;
  externalUrl: string | null;
  /** Newest attempt, if any. */
  attempt: { status: string; errorMessage: string | null; /** S-174 F1: the attempt's error code; `confirmed_absent_by_user` = a person looked and did not see the post. */ errorCode?: string | null } | null;
  // The fields below only matter for scheduled posts; all are optional so older callers keep working.
  scheduledAt?: Date | null;
  scheduledTimezone?: string | null;
  retryAt?: Date | null;
  /** Attempts made so far, and how many the retry policy allows in total. */
  attemptCount?: number;
  /** S-174 L1: `post_variants.attempts_at_schedule`: attempts that do not count against the budget of the current schedule. Missing = 0 (the old words). */
  attemptsAtSchedule?: number;
  maxAttempts?: number;
  /** How late a post may still go out, in minutes (the "missed" window). */
  graceMinutes?: number;
  /** Injectable clock for tests. */
  now?: Date;
  /** M5: the platform this tab is for, so the sentences name it. Missing = Bluesky, as before M5. */
  platform?: string;
  /** S-165 F1: a Missed post that was PAUSED for its login first (the login ended and was not reconnected in time). The Missed words then name the login, not the worker. */
  missedLoginEnded?: boolean;
  /** S-168 G2: the login of this tab's account works RIGHT NOW (connections.status = 'active'). Only used for the Missed-because-the-login-ended sentence, to say "Reconnect" only while that is still true. Missing = not known: the old words. */
  loginActive?: boolean;
  /** M5a A5: the post was marked live BY THE PERSON ("It is live", saved id `manual:...`): the words say "confirmed by you". */
  confirmedByUser?: boolean;
  /** S-178 N2: ANY attempt of this tab (not only the newest) was settled by a person with "It is not there". Missing = not known = no. */
  anyLookNotSeen?: boolean;
};

export type Shown = {
  state: ShownState;
  label: string;
  detail: string;
  link: string | null;
  /** Keep refreshing the page while this is true. */
  inFlight: boolean;
  /** True only for a scheduled post past the grace window: Spectravo will not post it, it turns into Missed (S-157). */
  late?: boolean;
  /** True only for a paused post whose time + the grace has passed: reconnecting would make it Missed, not send it (M5a A3). */
  pastGrace?: boolean;
  /** M5a A5: this is a post that only a person can settle (Not sure yet, on a platform nobody can look up): the post page shows the check-by-hand screen, /week points to it. */
  humanCheck?: boolean;
  /**
   * S-174 F1 / S-178 N1: a person looked on the platform and did not see this post, and nothing newer has been tried since (the newest attempt is the one they
   * settled with "It is not there"). It can still show up later. Set for Failed, Cancelled, Missed, Paused and Late: for those states "Nothing was posted"
   * is NOT proven, so no screen says it and the warning sits above "Post it now".
   */
  lookedNotSeen?: boolean;
};

const SOON_MS = 2 * 60_000;

/** "Fri, 4 Dec 2026, 22:00 (Asia/Kolkata) = 2026-12-04 16:30 UTC" */
export function describeWhen(at: Date, timeZone: string | null): string {
  const zone = timeZone ?? "UTC";
  return `${formatInZone(at, zone)} (${zone}) = ${formatUtc(at)}`;
}

export function describeVariantWith(v: VariantView, deps: WordsDeps): Shown {
  const now = v.now ?? new Date();
  const platform = v.platform ?? "bluesky";
  // S-178 N1: ONE reading for every state that can say "Nothing was posted": the NEWEST attempt is the one a person looked for. (Before, only the failed branch read it,
  // so after "Schedule it again" a Cancelled or Missed post claimed "Nothing was posted" again, with no warning above "Post it now".)
  const lookedNewest = v.attempt?.errorCode === ABSENT_BY_USER_CODE_WORDS;
  // S-178 N2: the look is not forgotten when a NEWER try fails for good: an older attempt that was only looked for can still show up.
  const lookedNotSeen = lookedNewest || v.anyLookNotSeen === true;
  if (v.status === "published") {
    // M5a A5: a post that the person settled by hand says so, in its label and its sentence; the platform never "confirmed" it.
    if (v.confirmedByUser) {
      return { state: "live", label: "Live, confirmed by you", detail: liveConfirmedByYouDetail(platform), link: v.externalUrl, inFlight: false };
    }
    return {
      state: "live",
      label: "Live",
      detail: liveDetail(platform),
      link: v.externalUrl,
      inFlight: false,
    };
  }
  if (v.status === "failed") {
    // S-174 F1: a tab a PERSON settled with "It is not there". Said word for word from the attempt's code (not from the stored text), so the page, /week,
    // the alerts and the export cannot drift, and it never says "Nothing was posted": the post can still show up later, and Spectravo cannot check.
    // S-178 N2: a NEWER try failed for good after the look: its own sentence is scoped to that try, and the look is said next to it.
    const base = lookedNewest
      ? confirmedAbsentMessage(platformName(platform))
      : lookedNotSeen
        ? failedAfterEarlierLook(v.attempt?.errorMessage ? deps.scrub(v.attempt.errorMessage) : null, platformName(platform))
        : v.attempt?.errorMessage
          ? deps.scrub(v.attempt.errorMessage)
          : "This post could not be published. Nothing was posted.";
    return {
      state: "failed",
      label: "Failed",
      detail: v.attemptCount && v.attemptCount > 1 ? `${base} Spectravo tried ${v.attemptCount} times.` : base,
      link: null,
      inFlight: false,
      ...(lookedNotSeen ? { lookedNotSeen: true } : {}),
    };
  }
  if (v.status === "cancelled") {
    if (lookedNotSeen) {
      return { state: "cancelled", label: "Cancelled", detail: `You cancelled this post, so Spectravo will not send it. ${earlierLookWords(platformName(platform))}`, link: null, inFlight: false, lookedNotSeen: true };
    }
    return { state: "cancelled", label: "Cancelled", detail: "You cancelled this post. Nothing was posted.", link: null, inFlight: false };
  }
  if (v.status === "missed") {
    const due = v.scheduledAt ? ` It was due ${describeWhen(v.scheduledAt, v.scheduledTimezone ?? null)},` : " It was due earlier,";
    // S-178 N1: "Nothing was posted." only when it is proven; after a person's look (and no newer try) the true sentence is what is known.
    const sure = lookedNotSeen ? earlierLookWords(platformName(platform)) : "Nothing was posted.";
    if (v.missedLoginEnded) {
      // S-165 F1: the post was PAUSED because its login ended, then became Missed. The cause is the login, not the worker. Same words on /week and in the alert.
      const name = platformName(platform);
      return {
        state: "missed",
        label: "Missed",
        detail:
          `${due} but your ${name} login had ended and was not reconnected within ${v.graceMinutes ?? 15} minutes of that time, so it was NOT posted late. ` +
          `${sure} ${loginEndedNextStep(name, v.loginActive)}.`,
        link: null,
        inFlight: false,
        ...(lookedNotSeen ? { lookedNotSeen: true } : {}),
      };
    }
    return {
      state: "missed",
      label: "Missed",
      detail:
        `${due} but Spectravo could not send it within ${v.graceMinutes ?? 15} minutes of that time (the worker was probably not running), so it was NOT posted late. ` +
        `${sure} Post it now, or pick a new time.`,
      link: null,
      inFlight: false,
      ...(lookedNotSeen ? { lookedNotSeen: true } : {}),
    };
  }
  if (v.status === "paused") {
    // M5a A3 (design 5c, "While paused"): says what happened, when it was due, what reconnecting does, and the truth about the grace.
    // Never "we will retry" (nothing retries a paused post), never a platform's own words. Platform-neutral: only the display name changes.
    const name = platformName(platform);
    const grace = v.graceMinutes ?? 15;
    const when = v.scheduledAt ? describeWhen(v.scheduledAt, v.scheduledTimezone ?? null) : null;
    const overdueMs = v.scheduledAt ? now.getTime() - v.scheduledAt.getTime() : 0;
    // S-178 N1: a paused post that a person looked for earlier says so instead of "Nothing was posted", and it warns that reconnecting SENDS it.
    const sureLost = lookedNotSeen ? `Nothing was lost. ${earlierLookWords(name)} ${doublePostWarning(name)}` : "Nothing was posted and nothing was lost.";
    if (v.scheduledAt && overdueMs > grace * 60_000) {
      // Same rule the reconnect uses (connection-expiry.ts resumePaused: due earlier than now - grace -> Missed). Computed here, no job.
      return {
        state: "paused",
        label: "Paused, would now be missed",
        detail:
          `Paused: your ${name} login ended. It was due ${when}, more than ${grace} minutes ago, so when you reconnect ${name} it becomes Missed. ` +
          `It is never posted late. ${lookedNotSeen ? sureLost : "Nothing was posted."} After reconnecting you can post it now or pick a new time.`,
        link: null,
        inFlight: false,
        pastGrace: true,
        ...(lookedNotSeen ? { lookedNotSeen: true } : {}),
      };
    }
    return {
      state: "paused",
      label: "Paused",
      detail:
        `Paused: your ${name} login ended. ${when ? `It ${overdueMs > 0 ? "was" : "is"} due ${when}. ` : ""}Reconnect ${name} to resume it. ` +
        `If it is more than ${grace} minutes past its time by then, it becomes Missed instead: it is never posted late. ${sureLost}`,
      link: null,
      inFlight: false,
      ...(lookedNotSeen ? { lookedNotSeen: true } : {}),
    };
  }
  if (v.status === "publishing" && v.attempt?.status === "unknown") {
    if (deps.isHumanOnly(platform)) {
      // S-159 F1: nothing will ever look this post up or move it, so "we're checking / this page updates by itself" would be false.
      // Show the sentence the provider stored (our own words, never the platform's), and stop refreshing: there is nothing to wait for.
      // S-161 F2: through scrub() like the failed and retrying texts above: error text on screen never carries a login-token shape.
      const stored = v.attempt.errorMessage?.trim();
      return { state: "unknown", label: "Not sure yet", detail: stored ? deps.scrub(stored) : notSureHumanDetail(platform), link: null, inFlight: false, humanCheck: true };
    }
    return {
      state: "unknown",
      label: "Not sure yet",
      detail: notSureDetail(platform),
      link: null,
      inFlight: true,
    };
  }
  if (v.status === "publishing") {
    return { state: "publishing", label: "Publishing", detail: sendingDetail(platform), link: null, inFlight: true };
  }
  if (v.status === "scheduled") {
    const due = v.retryAt ?? v.scheduledAt ?? null;
    if (v.retryAt) {
      const made = v.attemptCount ?? 1;
      const max = v.maxAttempts ?? 4;
      // S-174 L1: the budget counts from `attempts_at_schedule` (a re-schedule, a "Send again" and G1's refusal that was not counted all move it up),
      // so the NEXT attempt is number `made + 1` but only try `made + 1 - base` of the budget. With base 0 (the normal case) the two are the same
      // number and the words are exactly what they were: "(attempt 2 of 4)".
      const base = Math.max(0, v.attemptsAtSchedule ?? 0);
      const next = made + 1;
      const counted = Math.min(next - base, max);
      const nextWords = base === 0 ? `attempt ${Math.min(next, max)} of ${max}` : `attempt ${next}, which is try ${counted} of the ${max} Spectravo allows`;
      return {
        state: "retrying",
        label: "Retrying",
        detail:
          `Attempt ${made} did not go out${v.attempt?.errorMessage ? `: ${deps.scrub(v.attempt.errorMessage)}` : "."} ` +
          `Spectravo will try again at ${formatInZone(v.retryAt, v.scheduledTimezone ?? null)} (${nextWords}).`,
        link: null,
        inFlight: v.retryAt.getTime() - now.getTime() < SOON_MS,
      };
    }
    if (due && due.getTime() > now.getTime()) {
      return {
        state: "scheduled",
        label: "Scheduled",
        detail: `Goes out ${describeWhen(due, v.scheduledTimezone ?? null)}.`,
        link: null,
        inFlight: due.getTime() - now.getTime() < SOON_MS,
      };
    }
    const overdueMs = due ? now.getTime() - due.getTime() : 0;
    const grace = v.graceMinutes ?? 15;
    if (overdueMs > grace * 60_000) {
      // Past the grace window the post will never go out: say so now instead of promising a send that cannot happen (S-156 finding 1).
      return {
        state: "queued",
        label: "Overdue",
        detail: `This will not be posted (it is more than ${grace} minutes late) and will show as Missed. Is Spectravo running?`,
        link: null,
        inFlight: false,
        late: true,
        ...(lookedNotSeen ? { lookedNotSeen: true } : {}),
      };
    }
    return {
      state: "queued",
      label: "Queued",
      detail:
        overdueMs > SOON_MS
          ? `This was due ${Math.round(overdueMs / 60_000)} minutes ago and has not been sent yet. Is Spectravo running? ` +
            `It will not be posted if it is more than ${grace} minutes late.`
          : "Waiting for the worker to pick it up.",
      link: null,
      inFlight: true,
    };
  }
  return { state: "other", label: v.status, detail: "", link: null, inFlight: false };
}

/** The words with pure stand-ins (a table instead of the provider registry, token shapes only): for the website, which has no providers and no env. */
export function describeVariantPure(v: VariantView): Shown {
  return describeVariantWith(v, { isHumanOnly: isHumanOnlyByTable, scrub: scrubShapes });
}
