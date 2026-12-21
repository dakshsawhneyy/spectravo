// The health job (M5a A3, design 5c): once every 5 minutes, in the worker, beside the sweeper. It reads the DATABASE (not the queue), so it
// still works if the queue lost a job. Two jobs:
//
//   1. EXPIRE : an `active` login whose end date (hard_expires_at) has passed -> `expired` (status_reason `token_expired`), every
//               `scheduled` post of it -> `paused` (time kept), ONE `connection_expired` alert. Zero requests are made to the platform:
//               the date is a fact we already hold, so no post is sent with a login that cannot work.
//   2. AGE    : a `paused` post whose time passed more than 7 days ago -> `missed` + the usual `missed` alert, so the calendar never shows
//               "Paused" on a post due weeks ago. (7 days is the Builder's decision, design 5c "Paused for a long time"; overrule freely.)
//
// Only providers with `pausesOnExpiry` (LinkedIn) are touched; Bluesky's login behaves exactly as M3 approved (decision D8).
import { expireConnection, isPausingPlatform } from "@/lib/connection-expiry";
import { markPausedMissed } from "@/lib/connection-resume";
import { getPool } from "@/lib/db";
import { PLATFORM_IDS } from "@/platforms/rules";
import type { Provider } from "@/providers/types";
import { getProvider } from "@/providers";

export const HEALTH_EVERY_MS = 5 * 60_000;
/** A paused post more than this many days past its time becomes Missed. Strictly more: exactly 7 days still waits. */
export const PAUSED_MAX_AGE_DAYS = 7;
const MAX_PER_ROUND = 100;

export type HealthSummary = { expired: number; paused: number; aged: number };

/** Step 1. One transaction per login, so one broken row never blocks the others. */
export async function expireEndedLogins(providerFor: (platform: string) => Provider | null = getProvider): Promise<{ expired: number; paused: number }> {
  const pool = getPool();
  const due = await pool.query(
    `select id, workspace_id, platform from connections
      where status = 'active' and hard_expires_at is not null and hard_expires_at <= now()
      order by hard_expires_at limit $1`,
    [MAX_PER_ROUND],
  );
  let expired = 0;
  let paused = 0;
  for (const row of due.rows as Array<{ id: string; workspace_id: string; platform: string }>) {
    if (!isPausingPlatform(row.platform, providerFor)) continue; // Bluesky and anything that does not ask for pausing: untouched
    const client = await pool.connect();
    try {
      await client.query("begin");
      const r = await expireConnection(client, { workspaceId: row.workspace_id, connectionId: row.id, reason: "token_expired", onlyIfEndDatePassed: true });
      await client.query("commit");
      if (r.flipped) {
        expired += 1;
        paused += r.paused;
        console.warn(`health: the ${row.platform} login ${row.id} passed its end date: marked expired, ${r.paused} post(s) paused (not lost)`);
      }
    } catch (err) {
      await client.query("rollback").catch(() => {});
      console.error(`health: expiring ${row.id} failed: ${(err as Error).message}`); // message only: never the error object
    } finally {
      client.release();
    }
  }
  return { expired, paused };
}

/**
 * Step 2. `at` is for tests (the cut-off is `at - 7 days`, compared strictly); the worker never passes it and the database clock decides.
 */
export async function ageOutPausedPosts(opts: { at?: Date; providerFor?: (platform: string) => Provider | null } = {}): Promise<number> {
  const providerFor = opts.providerFor ?? getProvider;
  const platforms = PLATFORM_IDS.filter((p) => isPausingPlatform(p, providerFor));
  if (platforms.length === 0) return 0;
  const client = await getPool().connect();
  try {
    await client.query("begin");
    const r = await client.query(
      `update post_variants v set status = 'missed', retry_at = null, updated_at = now()
         from connections c
        where c.id = v.connection_id and c.workspace_id = v.workspace_id and c.platform = any($1::text[])
          and v.status = 'paused'
          and v.scheduled_at < coalesce($2::timestamptz, now()) - make_interval(days => $3::int)
        returning v.id, v.workspace_id, v.scheduled_at, c.platform`,
      [platforms, opts.at ?? null, PAUSED_MAX_AGE_DAYS],
    );
    for (const row of r.rows as Array<{ id: string; workspace_id: string; scheduled_at: Date; platform: string }>) {
      // The cause (the login ended) and the alert, written the same way as by the reconnect; the alert key is the sweeper's, so one missed post never gets two.
      await markPausedMissed(client, { workspaceId: row.workspace_id, variantId: row.id, platform: row.platform, scheduledAt: row.scheduled_at });
      console.warn(`health: paused variant ${row.id} was due more than ${PAUSED_MAX_AGE_DAYS} days ago: marked missed, NOT posted`);
    }
    await client.query("commit");
    return r.rows.length;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function runHealth(providerFor: (platform: string) => Provider | null = getProvider): Promise<HealthSummary> {
  const e = await expireEndedLogins(providerFor);
  const aged = await ageOutPausedPosts({ providerFor });
  const summary: HealthSummary = { expired: e.expired, paused: e.paused, aged };
  if (e.expired + aged > 0) console.log(`health: ${JSON.stringify(summary)}`);
  return summary;
}
