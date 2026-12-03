import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AutoRefresh } from "@/components/auto-refresh";
import { ScheduleFields } from "@/components/schedule-fields";
import { Button } from "@/components/ui/button";
import { getCurrentUser } from "@/lib/auth";
import { getPool } from "@/lib/db";
import { MAX_ATTEMPTS } from "@/lib/retry-policy";
import { SCHEDULE_MESSAGES, SCHEDULE_OK_CODES, messageFor } from "@/lib/schedule-messages";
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
  searchParams: Promise<{ m?: string }>;
}) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const { id } = await params;
  const { m } = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();

  const pool = getPool();
  const r = await pool.query(
    `select p.body, v.id as variant_id, v.status, v.external_url, v.scheduled_at, v.scheduled_timezone, v.retry_at,
            c.account_label,
            a.status as attempt_status, a.error_message, a.attempt_number
       from posts p
       join post_variants v on v.workspace_id = p.workspace_id and v.post_id = p.id
       join connections c on c.workspace_id = v.workspace_id and c.id = v.connection_id
       left join lateral (
         select status, error_message, attempt_number from publish_attempts
          where post_variant_id = v.id order by attempt_number desc limit 1
       ) a on true
      where p.workspace_id = $1 and p.id = $2`,
    [user.workspaceId, id],
  );
  const row = r.rows[0];
  if (!row) notFound();

  const graceMinutes = Math.round(missedGraceSeconds() / 60);
  const shown = describeVariant({
    status: row.status,
    externalUrl: row.external_url,
    attempt: row.attempt_status ? { status: row.attempt_status, errorMessage: row.error_message } : null,
    scheduledAt: row.scheduled_at ? new Date(row.scheduled_at) : null,
    scheduledTimezone: row.scheduled_timezone,
    retryAt: row.retry_at ? new Date(row.retry_at) : null,
    attemptCount: row.attempt_number ?? 0,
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
    [user.workspaceId, row.variant_id],
  );

  const canCancel = row.status === "scheduled";
  const canReschedule = ["scheduled", "cancelled", "missed", "failed"].includes(row.status);
  const canPostNow = ["cancelled", "missed", "failed"].includes(row.status);

  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-6 px-6 py-16">
      <AutoRefresh active={shown.inFlight} />
      <Link href="/" className="text-sm text-muted-foreground underline-offset-4 hover:underline">
        &larr; Back
      </Link>
      <h1 className="text-2xl font-semibold tracking-tight">Post to Bluesky (@{row.account_label})</h1>
      {m && messageFor(SCHEDULE_MESSAGES, m) && bannerStillTrue ? (
        <p
          role={SCHEDULE_OK_CODES.has(m) ? "status" : "alert"}
          className={
            SCHEDULE_OK_CODES.has(m)
              ? "rounded-lg bg-muted px-3 py-2 text-sm"
              : "rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm"
          }
        >
          {messageFor(SCHEDULE_MESSAGES, m)}
        </p>
      ) : null}
      <blockquote className="whitespace-pre-wrap rounded-lg border px-4 py-3 text-sm">{row.body}</blockquote>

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
                <input type="hidden" name="variantId" value={row.variant_id} />
                <Button type="submit" variant="destructive">
                  Cancel this post
                </Button>
              </form>
            ) : null}
            {canPostNow ? (
              <form action={postItNowAction}>
                <input type="hidden" name="variantId" value={row.variant_id} />
                <Button type="submit">Post it now</Button>
              </form>
            ) : null}
          </div>
          {canReschedule ? (
            <form action={rescheduleAction} className="flex flex-col gap-3">
              <h2 className="text-base font-medium">{row.status === "scheduled" ? "Change the time" : "Schedule it again"}</h2>
              <input type="hidden" name="variantId" value={row.variant_id} />
              <ScheduleFields defaultTimeZone={row.scheduled_timezone ?? "UTC"} idPrefix="r" />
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
