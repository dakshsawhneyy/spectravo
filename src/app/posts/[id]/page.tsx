import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AutoRefresh } from "@/components/auto-refresh";
import { ScheduleFields } from "@/components/schedule-fields";
import { Button } from "@/components/ui/button";
import { getCurrentUser } from "@/lib/auth";
import { getPool } from "@/lib/db";
import { leftoverChips, loadPostView, scheduleSetOf } from "@/lib/post-view";
import { MAX_ATTEMPTS } from "@/lib/retry-policy";
import { SCHEDULE_MESSAGES, SCHEDULE_OK_CODES, messageFor, platformsFromParam, withPlatforms } from "@/lib/schedule-messages";
import { missedGraceSeconds } from "@/lib/schedule-policy";
import { describeVariant } from "@/lib/status";
import { cancelAction, postItNowAction, rescheduleAction } from "../../actions";

export const dynamic = "force-dynamic";

// The status page for one post:
//   scheduled / retrying / queued -> publishing -> live (with link) / failed / not sure yet / cancelled / missed
// It re-draws itself every 2 seconds while the post is about to go out or in flight (AutoRefresh).
export default async function PostStatusPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ m?: string; pl?: string }>;
}) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const { id } = await params;
  const { m, pl } = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();

  const pool = getPool();
  const view = await loadPostView(user.workspaceId, id);
  if (!view) notFound();
  // The tab this page is about: the first one that is on the calendar (connected AND included). The other
  // tabs of a mixed post show as chips ("X: not sent (copy only)"). The full per-tab view is slice S3b-safety.
  const row = scheduleSetOf(view.tabs)[0];
  const chips = leftoverChips(view.tabs);
  if (!row) {
    return (
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-6 px-6 py-16">
        <Link href="/" className="text-sm text-muted-foreground underline-offset-4 hover:underline">
          &larr; Back
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">Draft</h1>
        <blockquote className="whitespace-pre-wrap rounded-lg border px-4 py-3 text-sm">{view.main}</blockquote>
        <p className="text-sm text-muted-foreground">Nothing here is connected to an account, so nothing can be scheduled yet.</p>
        {chips.map((c) => (
          <p key={c} className="text-sm text-muted-foreground">{c}</p>
        ))}
      </main>
    );
  }

  const graceMinutes = Math.round(missedGraceSeconds() / 60);
  const shown = describeVariant({
    status: row.status,
    externalUrl: row.externalUrl,
    attempt: row.attemptStatus ? { status: row.attemptStatus, errorMessage: row.attemptError } : null,
    scheduledAt: row.scheduledAt,
    scheduledTimezone: row.scheduledTimezone,
    retryAt: row.retryAt,
    attemptCount: row.attemptNumber ?? 0,
    maxAttempts: MAX_ATTEMPTS,
    graceMinutes,
  });

  // The ?m= banner travels in the URL and survives auto-refresh, so hide it once the post has moved on
  // (a green "Scheduled." above a "Missed" box would be a lie).
  const bannerStillTrue =
    !m ||
    (m.startsWith("scheduled") ? ["scheduled", "queued", "retrying"].includes(shown.state) : m === "cancelled" ? shown.state === "cancelled" : true);

  // Alerts that could not be delivered (yet): say so, so a silent Discord never looks like "nothing happened".
  const alerts = await pool.query(
    "select channel, status, last_error from alerts where workspace_id = $1 and post_variant_id = $2 and status <> 'sent' order by created_at",
    [user.workspaceId, row.variantId],
  );

  const canCancel = row.status === "scheduled";
  const canReschedule = ["scheduled", "cancelled", "missed", "failed"].includes(row.status);
  const canPostNow = ["cancelled", "missed", "failed"].includes(row.status);
  // The text the user is looking at right now. The server refuses to schedule anything else (design 1b).
  const seenFields = (
    <>
      <input type="hidden" name="variantId" value={row.variantId} />
      <input type="hidden" name="seenRevision" value={view.revision} />
      <input type="hidden" name="seenText" value={row.body} />
      <input type="hidden" name="seenMain" value={view.main} />
    </>
  );
  // F2: a tab that follows the main text but holds OLDER text asks before it moves.
  const olderText = row.linked && row.body !== view.main && canReschedule;
  const choiceFields = olderText ? (
    <fieldset className="flex flex-col gap-1 text-sm">
      <legend className="font-medium">This tab would post OLD text. Which text should go out?</legend>
      <label>
        <input type="radio" name="choice" value="use_main" required /> The main text now: {view.main.slice(0, 120)}
      </label>
      <label>
        <input type="radio" name="choice" value="keep" required /> Keep this tab&apos;s text: {row.body.slice(0, 120)}
      </label>
    </fieldset>
  ) : null;

  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-6 px-6 py-16">
      <AutoRefresh active={shown.inFlight} />
      <Link href="/" className="text-sm text-muted-foreground underline-offset-4 hover:underline">
        &larr; Back
      </Link>
      <h1 className="text-2xl font-semibold tracking-tight">Post to Bluesky (@{row.accountLabel})</h1>
      {m && messageFor(SCHEDULE_MESSAGES, m) && bannerStillTrue ? (
        <p
          role={SCHEDULE_OK_CODES.has(m) ? "status" : "alert"}
          className={
            SCHEDULE_OK_CODES.has(m)
              ? "rounded-lg bg-muted px-3 py-2 text-sm"
              : "rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm"
          }
        >
          {SCHEDULE_OK_CODES.has(m) ? messageFor(SCHEDULE_MESSAGES, m) : withPlatforms(messageFor(SCHEDULE_MESSAGES, m) ?? "", platformsFromParam(pl))}
        </p>
      ) : null}
      <blockquote className="whitespace-pre-wrap rounded-lg border px-4 py-3 text-sm">{row.body}</blockquote>
      {chips.length > 0 ? (
        <ul className="flex flex-wrap gap-2 text-xs text-muted-foreground" data-testid="tab-chips">
          {chips.map((c) => (
            <li key={c} className="rounded-full border px-2 py-0.5">
              {c}
            </li>
          ))}
        </ul>
      ) : null}

      <section data-state={shown.state} aria-live="polite" className="flex flex-col gap-2 rounded-lg bg-muted px-4 py-3">
        <p className="text-lg font-medium">{shown.label}</p>
        <p className="text-sm">{shown.detail}</p>
        {shown.link ? (
          <p>
            <a href={shown.link} target="_blank" rel="noopener noreferrer" className="font-medium underline underline-offset-4">
              View it on Bluesky
            </a>
          </p>
        ) : null}
      </section>

      {alerts.rows.length > 0 ? (
        <p className="text-sm text-muted-foreground" data-testid="alert-undelivered">
          {alerts.rows.some((a) => a.status === "gave_up")
            ? "Spectravo could not deliver the alert about this post to your alert channel and has stopped trying. The status above is still correct."
            : "The alert about this post has not been delivered yet. Spectravo keeps trying; the status above is still correct."}
        </p>
      ) : null}

      {canCancel || canPostNow || canReschedule ? (
        <section className="flex flex-col gap-4">
          <div className="flex flex-wrap gap-2">
            {canCancel ? (
              <form action={cancelAction}>
                <input type="hidden" name="variantId" value={row.variantId} />
                <Button type="submit" variant="destructive">
                  Cancel this post
                </Button>
              </form>
            ) : null}
            {canPostNow ? (
              <form action={postItNowAction} className="flex flex-col gap-2">
                {seenFields}
                {choiceFields}
                <Button type="submit">Post it now</Button>
              </form>
            ) : null}
          </div>
          {canReschedule ? (
            <form action={rescheduleAction} className="flex flex-col gap-3">
              <h2 className="text-base font-medium">{row.status === "scheduled" ? "Change the time" : "Schedule it again"}</h2>
              {seenFields}
              {choiceFields}
              <ScheduleFields defaultTimeZone={row.scheduledTimezone ?? "UTC"} idPrefix="r" />
              <Button type="submit" variant="outline">
                {row.status === "scheduled" ? "Move it" : "Schedule it"}
              </Button>
            </form>
          ) : null}
        </section>
      ) : null}
    </main>
  );
}
