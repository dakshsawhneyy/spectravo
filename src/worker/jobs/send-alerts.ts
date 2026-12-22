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
import { LOGIN_ENDED_MISSED_SQL } from "@/lib/missed-cause";
import { missedGraceSeconds } from "@/lib/schedule-policy";
import { isHumanOnly } from "@/lib/human-only";
import { platformName } from "@/lib/platform-name";
import { ABSENT_BY_USER_CODE } from "@/lib/absent-by-user";
import { confirmedAbsentMessage, failedAfterEarlierLook } from "@/lib/check-by-hand-words";

export const ALERT_EVERY_MS = 10_000;
export const ALERT_LEASE_SECONDS = 120;
export const ALERT_MAX_TRIES = 8;
const BATCH = 10;
/** Wait after try 1, 2, ... 7 failed. */
export const ALERT_RETRY_DELAYS_S = [30, 120, 600, 1800, 3600, 10800, 21600] as const;

export type DispatchSummary = { sent: number; retrying: number; gaveUp: number };

type LeasedRow = {
  id: string;
  kind: AlertKind;
  channel: AlertChannel;
  tries: number;
  /** Set for an account-level alert (no post): the connection the alert is about. */
  connection_id: string | null;
  /** The alert's own key: `check_needed:<variant>:<attempt number>:<channel>` (S-174 L2 reads the attempt number from it). */
  dedupe_key: string;
  post_variant_id: string | null;
  /** The next five are NULL for an account-level alert. */
  post_id: string | null;
  body: string | null;
  status: string | null;
  scheduled_at: Date | null;
  scheduled_timezone: string | null;
  external_url: string | null;
  platform: string;
  account_label: string;
  hard_expires_at: Date | null;
  attempt_count: number | null;
  error_message: string | null;
  /** S-174 F1: the error code of the newest attempt (read when the alert is sent). */
  error_code: string | null;
  any_look: boolean | null;
  /** Only for an account alert: how many posts of this login are paused now. NULL for a post alert. */
  paused_count: number | null;
  /** Only for a `missed` alert: the post was paused for its login first (S-165 F1). */
  login_ended_missed: boolean | null;
  /** connections.status, read when the alert is sent (S-168 G2). */
  conn_status: string;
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
       returning a.id, a.kind, a.channel, a.tries, a.workspace_id, a.post_variant_id, a.connection_id, a.dedupe_key
     )
     select l.id, l.kind, l.channel, l.tries, l.connection_id, l.dedupe_key, l.post_variant_id,
            v.post_id, v.body, v.status, v.scheduled_at, v.scheduled_timezone, v.external_url,
            c.platform, c.account_label, c.hard_expires_at, c.status as conn_status,
            case when l.connection_id is null then null
                 else (select count(*)::int from post_variants p
                        where p.workspace_id = l.workspace_id and p.connection_id = l.connection_id and p.status = 'paused') end as paused_count,
            (select count(*)::int from publish_attempts x where x.post_variant_id = v.id) as attempt_count,
            case when l.kind = 'missed' and v.id is not null then ${LOGIN_ENDED_MISSED_SQL} else null end as login_ended_missed,
            (select x.error_message from publish_attempts x where x.post_variant_id = v.id
              order by x.attempt_number desc limit 1) as error_message,
            (select x.error_code from publish_attempts x where x.post_variant_id = v.id
              order by x.attempt_number desc limit 1) as error_code,
            -- S-178 N2: has a person EVER settled an attempt of this post with "It is not there" (not only the newest one)?
            exists (select 1 from publish_attempts z where z.post_variant_id = v.id and z.error_code = '${ABSENT_BY_USER_CODE}') as any_look
       from leased l
       -- M5: an alert is about a post (post_variant_id) OR about an account (connection_id), never both. Both shapes are scoped
       -- to the alert row's OWN workspace, so an alert can only ever be written from its own tenant's rows (test 61f).
       left join post_variants v on v.workspace_id = l.workspace_id and v.id = l.post_variant_id
       join connections c on c.workspace_id = l.workspace_id and c.id = coalesce(v.connection_id, l.connection_id)
      order by l.id`,
    [BATCH, ALERT_LEASE_SECONDS],
  );
  return r.rows as LeasedRow[];
}

function contextFor(row: LeasedRow, config: AlertConfig): AlertContext {
  return {
    kind: row.kind,
    platformName: platformName(row.platform),
    accountLabel: row.account_label,
    postBody: row.body ?? "",
    scheduledAt: row.scheduled_at ? new Date(row.scheduled_at) : null,
    timeZone: row.scheduled_timezone,
    externalUrl: row.external_url,
    errorMessage:
      row.error_code === ABSENT_BY_USER_CODE
        ? confirmedAbsentMessage(platformName(row.platform))
        : row.any_look === true
          ? failedAfterEarlierLook(row.error_message, platformName(row.platform)) // S-178 N2: a newer try failed after the person's look
          : row.error_message,
    attemptsMade: row.attempt_count ?? 0,
    humanOnly: isHumanOnly(row.platform),
    profileUrl: row.platform === "bluesky" ? `https://bsky.app/profile/${encodeURIComponent(row.account_label)}` : null,
    // A post alert opens the post; an account alert opens that platform's connect page.
    statusUrl: row.post_id ? `${config.appBaseUrl}/posts/${row.post_id}` : `${config.appBaseUrl}/connect/${encodeURIComponent(row.platform)}`,
    graceMinutes: Math.round(missedGraceSeconds() / 60),
    hardExpiresAt: row.hard_expires_at ? new Date(row.hard_expires_at) : null,
    pausedCount: row.paused_count ?? undefined,
    loginEnded: row.login_ended_missed === true,
    lookedNotSeen: row.error_code === ABSENT_BY_USER_CODE || row.any_look === true,
    loginActive: row.conn_status === "active",
  };
}

/**
 * S-174 L2: is the attempt a `check_needed` alert was written for still the newest attempt of its post, and still `unknown`? Read when the alert is SENT.
 * The attempt number is in the alert's key (`check_needed:<variant>:<attempt>:<channel>`); a key that does not look like that is never sent.
 */
async function stillWaitingForTheCheck(pool: ReturnType<typeof getPool>, row: LeasedRow): Promise<boolean> {
  const m = /^check_needed:[0-9a-f-]{36}:(\d{1,9}):[a-z]+$/.exec(row.dedupe_key);
  if (!m || !row.post_variant_id) return false;
  const r = await pool.query(
    `select 1 from publish_attempts a
      where a.post_variant_id = $1 and a.attempt_number = $2 and a.status = 'unknown'
        and a.attempt_number = (select max(attempt_number) from publish_attempts where post_variant_id = a.post_variant_id)`,
    [row.post_variant_id, Number(m[1])],
  );
  return (r.rowCount ?? 0) > 0;
}

export async function dispatchAlerts(
  send: (channel: AlertChannel, message: AlertMessage, config: AlertConfig) => Promise<SendResult> = sendToChannel,
  config: AlertConfig = readAlertConfig(),
): Promise<DispatchSummary> {
  const summary: DispatchSummary = { sent: 0, retrying: 0, gaveUp: 0 };
  const rows = await lease();
  const pool = getPool();
  for (const row of rows) {
    // M5a A5: "please check" is only worth sending while the post is still waiting for the person (`publishing`). If they already looked (It is live /
    // Send again / Let me edit) before the alert went out, it would be noise that contradicts the page. Nothing is sent; the row is closed (`sent`
    // with a plain reason, so the post page does not claim an undelivered alert).
    // S-174 L2: and only while the attempt this alert was written FOR is still the post's newest attempt AND still `unknown`. After "Send again" the post
    // is `publishing` again (the new try is in flight, or lost again), so the status alone would let the old alert out. The key holds the attempt number.
    if (row.kind === "check_needed" && (row.status !== "publishing" || !(await stillWaitingForTheCheck(pool, row)))) {
      await pool.query("update alerts set status = 'sent', last_error = 'not needed any more: the post was settled first' where id = $1", [row.id]);
      continue;
    }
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
