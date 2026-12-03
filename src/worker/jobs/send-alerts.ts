// The alert dispatcher: sends the rows of the `alerts` outbox to Discord / ntfy.
//
// It runs in the worker, on its own timer, and shares NOTHING with publishing except the
// database: an alert endpoint that is down, slow or returning errors can only delay an alert,
// it can never fail, block or repeat a post (src/lib/alerts.ts, work/builder/m3-design.md section 6).
//
// Each round:
//   1. LEASE up to 10 due rows (FOR UPDATE SKIP LOCKED, tries + 1, next_try_at pushed 2 minutes out),
//      so two workers never send the same alert at the same moment, and a worker that dies mid-send
//      only delays that alert by the lease.
//   2. For each row: build the text from the database, send it.
//        ok      -> status 'sent'
//        failed  -> remember a sanitized reason, try again later (30 s, 2 min, 10 min, 30 min, 1 h, 3 h, 6 h)
//        8th failure -> status 'gave_up' (the reason stays on the row; the post page shows it)
// Delivery is at-least-once: a crash between "sent" and "marked sent" may repeat a message. Never a post.
import { buildAlertMessage, readAlertConfig, sendToChannel, type AlertConfig, type AlertContext, type AlertMessage, type SendResult } from "@/lib/alerts";
import type { AlertChannel, AlertKind } from "@/db/schema";
import { getPool } from "@/lib/db";
import { missedGraceSeconds } from "@/lib/schedule-policy";

export const ALERT_EVERY_MS = 10_000;
export const ALERT_LEASE_SECONDS = 120;
export const ALERT_MAX_TRIES = 8;
const BATCH = 10;
/** Wait after try 1, 2, ... 7 failed. */
export const ALERT_RETRY_DELAYS_S = [30, 120, 600, 1800, 3600, 10800, 21600] as const;

export type DispatchSummary = { sent: number; retrying: number; gaveUp: number };

const PLATFORM_NAMES: Record<string, string> = { bluesky: "Bluesky" };

type LeasedRow = {
  id: string;
  kind: AlertKind;
  channel: AlertChannel;
  tries: number;
  post_id: string;
  body: string;
  status: string;
  scheduled_at: Date | null;
  scheduled_timezone: string | null;
  external_url: string | null;
  platform: string;
  account_label: string;
  attempt_count: number;
  error_message: string | null;
};

async function lease(): Promise<LeasedRow[]> {
  const r = await getPool().query(
    `with picked as (
       select id from alerts
        where status = 'pending' and next_try_at <= now()
        order by next_try_at
        limit $1
        for update skip locked
     ), leased as (
       update alerts a
          set tries = a.tries + 1, next_try_at = now() + make_interval(secs => $2::double precision)
         from picked
        where a.id = picked.id
       returning a.id, a.kind, a.channel, a.tries, a.workspace_id, a.post_variant_id
     )
     select l.id, l.kind, l.channel, l.tries,
            v.post_id, v.body, v.status, v.scheduled_at, v.scheduled_timezone, v.external_url,
            c.platform, c.account_label,
            (select count(*)::int from publish_attempts x where x.post_variant_id = v.id) as attempt_count,
            (select x.error_message from publish_attempts x where x.post_variant_id = v.id
              order by x.attempt_number desc limit 1) as error_message
       from leased l
       join post_variants v on v.workspace_id = l.workspace_id and v.id = l.post_variant_id
       join connections c on c.workspace_id = v.workspace_id and c.id = v.connection_id
      order by l.id`,
    [BATCH, ALERT_LEASE_SECONDS],
  );
  return r.rows as LeasedRow[];
}

function contextFor(row: LeasedRow, config: AlertConfig): AlertContext {
  return {
    kind: row.kind,
    platformName: PLATFORM_NAMES[row.platform] ?? row.platform,
    accountLabel: row.account_label,
    postBody: row.body,
    scheduledAt: row.scheduled_at ? new Date(row.scheduled_at) : null,
    timeZone: row.scheduled_timezone,
    externalUrl: row.external_url,
    errorMessage: row.error_message,
    attemptsMade: row.attempt_count,
    profileUrl: row.platform === "bluesky" ? `https://bsky.app/profile/${encodeURIComponent(row.account_label)}` : null,
    statusUrl: `${config.appBaseUrl}/posts/${row.post_id}`,
    graceMinutes: Math.round(missedGraceSeconds() / 60),
  };
}

export async function dispatchAlerts(
  send: (channel: AlertChannel, message: AlertMessage, config: AlertConfig) => Promise<SendResult> = sendToChannel,
  config: AlertConfig = readAlertConfig(),
): Promise<DispatchSummary> {
  const summary: DispatchSummary = { sent: 0, retrying: 0, gaveUp: 0 };
  const rows = await lease();
  const pool = getPool();
  for (const row of rows) {
    let result: SendResult;
    try {
      result = await send(row.channel, buildAlertMessage(contextFor(row, config)), config);
    } catch {
      // sendToChannel never throws; a custom sender might. Keep only a fixed phrase, never the error text.
      result = { ok: false, error: "unexpected error" };
    }
    if (result.ok) {
      await pool.query("update alerts set status = 'sent', sent_at = now(), last_error = null where id = $1", [row.id]);
      summary.sent += 1;
      console.log(`alerts: sent a "${row.kind}" alert via ${row.channel}`);
    } else if (row.tries >= ALERT_MAX_TRIES) {
      await pool.query("update alerts set status = 'gave_up', last_error = $2 where id = $1", [row.id, result.error]);
      summary.gaveUp += 1;
      console.error(`alerts: gave up on a "${row.kind}" alert via ${row.channel} after ${row.tries} tries (${result.error})`);
    } else {
      const wait = ALERT_RETRY_DELAYS_S[Math.min(row.tries, ALERT_RETRY_DELAYS_S.length) - 1];
      await pool.query(
        "update alerts set last_error = $2, next_try_at = now() + make_interval(secs => $3::double precision) where id = $1",
        [row.id, result.error, wait],
      );
      summary.retrying += 1;
      console.warn(`alerts: ${row.channel} delivery failed (${result.error}); will try again in ${wait} s`);
    }
  }
  return summary;
}
