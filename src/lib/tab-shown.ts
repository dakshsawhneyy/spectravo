// The ONE reading of a post-page tab into the words it shows (status.ts describeVariant). The post page uses it for every tab, and the tests use the same
// function, so a test of "what the page says" cannot drift from the page (S-168: G2 needed the login's current state here, and A5 the check-by-hand fields).
import { MAX_ATTEMPTS } from "@/lib/retry-policy";
import { describeVariant, type Shown } from "@/lib/status";
import type { PostTab } from "@/lib/post-view";

export function shownOfTab(t: PostTab, graceMinutes: number, now?: Date): Shown {
  return describeVariant({
    status: t.status,
    externalUrl: t.externalUrl,
    attempt: t.attemptStatus ? { status: t.attemptStatus, errorMessage: t.attemptError, errorCode: t.lastAttemptCode } : null,
    scheduledAt: t.scheduledAt,
    scheduledTimezone: t.scheduledTimezone,
    retryAt: t.retryAt,
    attemptCount: t.attemptNumber ?? 0,
    attemptsAtSchedule: t.attemptsAtSchedule,
    maxAttempts: MAX_ATTEMPTS,
    graceMinutes,
    platform: t.platform ?? undefined,
    missedLoginEnded: t.missedLoginEnded,
    loginActive: t.loginActive ?? undefined,
    confirmedByUser: t.confirmedByYou,
    anyLookNotSeen: t.anyLookNotSeen,
    now,
  });
}
