// M5a slice A3: a login that ends does not lose posts. They are PAUSED (here), and come back or become Missed when the person reconnects
// (src/lib/connection-resume.ts). design 5c, "PAUSED, not lost".
//
//   expireConnection : active -> expired, and every `scheduled` post of that login -> `paused` (time kept, retry time cleared), and ONE
//                      account-level `connection_expired` alert. Called by the health job (the login's end date passed) and by the publish
//                      worker (the platform said 401, or its own date had passed), inside THEIR transaction, and nowhere else.
//
// Only a provider that says `pausesOnExpiry` ever gets here (capabilities.ts). Bluesky does not: its expired login keeps failing loudly,
// exactly as M3 approved (decision D8). The callers check that; `isPausingPlatform` is the one place that answers it.
//
// Lock order everywhere is: the connection row first, then its post rows. (The health job, the publish worker and the reconnect all
// follow it, so two of them can never wait for each other.)
import { enqueueConnectionAlerts } from "@/lib/alerts";
import { getProvider } from "@/providers";
import { capabilitiesOf } from "@/providers/capabilities";
import type { Provider } from "@/providers/types";
import type { Tx } from "@/worker/jobs/settle";

/** True when this platform's provider pauses posts on expiry (LinkedIn). False for Bluesky, for an unknown platform and for a typo. */
export function isPausingPlatform(platform: string, providerFor: (platform: string) => Provider | null = getProvider): boolean {
  return capabilitiesOf(providerFor(platform)).pausesOnExpiry;
}

/** Why a login is not active (connections.status_reason). */
export type ExpiryReason = "token_expired" | "token_rejected";

/** publish_attempts.error_code of an attempt whose refusal (401) was for a login that has been REPLACED by a reconnect since (S-165 F2). Proven not sent; retried. */
export const LOGIN_REPLACED_CODE = "login_replaced";

export type ExpireResult = {
  flipped: boolean;
  paused: number;
  /** Only when `onlyIfLoginKey` was given: the login is still `active` but is a DIFFERENT one now (a reconnect landed). Nothing was expired. */
  loginChanged?: boolean;
};

/**
 * `active -> expired` as a compare-and-set, then (only if THIS call flipped it) pause the login's scheduled posts and write the alert.
 * `onlyIfEndDatePassed`: the health job's rule, checked in the same UPDATE (`hard_expires_at <= now()`), so a reconnect that landed a
 * moment earlier (new end date) makes this do nothing. A second caller finds the login already `expired` and changes nothing: one
 * flip, one alert, however many places notice the same ending.
 * `onlyIfLoginKey` (S-165 F2): the identity of the login the CALLER used (connections.access_token_enc as it read it). The ending is about
 * THAT login: if the person reconnected meanwhile the row holds a new one, which must not be expired by a 401 (or an end date) of the old
 * one. Then nothing changes and the result says `loginChanged`, so the caller treats its refusal as stale instead of pausing.
 */
export async function expireConnection(
  client: Tx,
  input: { workspaceId: string; connectionId: string; reason: ExpiryReason; onlyIfEndDatePassed?: boolean; onlyIfLoginKey?: string },
): Promise<ExpireResult> {
  const flip = await client.query(
    `update connections set status = 'expired', status_reason = $3, updated_at = now()
      where id = $1 and workspace_id = $2 and status = 'active'
        and ($4::boolean = false or (hard_expires_at is not null and hard_expires_at <= now()))
        and ($5::text is null or access_token_enc = $5::text)
      returning hard_expires_at`,
    [input.connectionId, input.workspaceId, input.reason, input.onlyIfEndDatePassed === true, input.onlyIfLoginKey ?? null],
  );
  if (flip.rowCount !== 1) {
    if (input.onlyIfLoginKey !== undefined) {
      // Why did it not flip? Already expired/revoked by someone else (the caller pauses, as before) or a DIFFERENT login is active now.
      const still = await client.query("select 1 from connections where id = $1 and workspace_id = $2 and status = 'active'", [input.connectionId, input.workspaceId]);
      if (still.rowCount === 1) return { flipped: false, paused: 0, loginChanged: true };
    }
    return { flipped: false, paused: 0 };
  }
  const endedAt = (flip.rows[0] as { hard_expires_at: Date | null }).hard_expires_at;
  // A post in its 1 / 5 / 15 minute retry chain is `scheduled` with a retry_at: it is paused too, and the retry time is dropped.
  // It will be judged later by its ORIGINAL time (design 5c, "Retry chain note").
  const paused = await client.query(
    `update post_variants set status = 'paused', retry_at = null, updated_at = now()
      where workspace_id = $1 and connection_id = $2 and status = 'scheduled'
      returning id`,
    [input.workspaceId, input.connectionId],
  );
  await enqueueConnectionAlerts(client, {
    workspaceId: input.workspaceId,
    connectionId: input.connectionId,
    kind: "connection_expired",
    // One real-world ending = one key: this login's end date (a reconnect brings a new one). Whoever notices it second writes the same key.
    discriminator: endedAt ? Math.floor(new Date(endedAt).getTime() / 1000) : 0,
  });
  return { flipped: true, paused: paused.rows.length };
}
