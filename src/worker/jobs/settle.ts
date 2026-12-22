// What happens to a variant once an attempt is SETTLED (proven succeeded or proven not posted).
// Shared by the publish job and the unknown-resolver, so both apply exactly the same rules:
//
//   succeeded                     -> variant 'published'                       + "live" alert
//   failed, and a retry is allowed -> variant back to 'scheduled' with retry_at (no alert yet)
//   failed, no retry left/allowed  -> variant 'failed'                          + "failed" alert
//
// Every function here runs INSIDE the caller's transaction (the attempt row and the variant move
// together, and so does the alert row), and every UPDATE is a compare-and-set on the variant's
// current status, so a second writer that arrives late changes nothing.
import { enqueueAlerts } from "@/lib/alerts";
import { MAX_ATTEMPTS, RETRY_DELAYS_MS, retryDelayMs } from "@/lib/retry-policy";
/** A pg client inside an open transaction (a PoolClient fits). */
export type Tx = { query(text: string, values?: unknown[]): Promise<{ rows: unknown[]; rowCount?: number | null }> };

export type Settled = "applied" | "ignored";

export async function settleSucceeded(
  client: Tx,
  v: { workspaceId: string; variantId: string; attemptNumber: number; externalPostId: string; externalUrl: string },
): Promise<Settled> {
  const r = await client.query(
    `update post_variants set status = 'published', published_at = now(), retry_at = null,
            external_post_id = $2, external_url = $3, updated_at = now()
      where id = $1 and status = 'publishing'`,
    [v.variantId, v.externalPostId, v.externalUrl],
  );
  if (r.rowCount !== 1) return "ignored";
  await enqueueAlerts(client, { workspaceId: v.workspaceId, variantId: v.variantId, kind: "live", discriminator: v.attemptNumber });
  return "applied";
}

/**
 * M5a A3: the login of this variant's account has ended (design 5c, "Claim races the health job" and "Platform says the token is dead").
 * Nothing was sent (the caller has proven that), so the variant is HELD, not failed: `publishing -> paused`, the user's time kept, no retry
 * time, no "failed" alert (the account-level `connection_expired` alert, written once by the expiry, says what to do). A compare-and-set
 * on `publishing`, like every other settle: a second writer that arrives late changes nothing. Only providers with `pausesOnExpiry` get here.
 */
export async function settlePaused(client: Tx, v: { workspaceId: string; variantId: string }): Promise<Settled> {
  const r = await client.query(
    `update post_variants set status = 'paused', retry_at = null, updated_at = now()
      where id = $1 and workspace_id = $2 and status = 'publishing'`,
    [v.variantId, v.workspaceId],
  );
  return r.rowCount === 1 ? "applied" : "ignored";
}

/**
 * S-168 G1 (Skeptic S-166): a refusal that Spectravo ITSELF caused, so it must not use up the retry budget. LinkedIn refused the OLD login after the
 * person reconnected (code `login_replaced`): nothing was posted, the new login is fine, and the stored sentence promises "Spectravo will try again
 * with the new login". With `settleFailed(retryable: true)` that promise was false on the LAST attempt of the budget (the post ended Failed).
 * Here the refused attempt is simply not counted: `attempts_at_schedule` moves up by one, so the budget a person sees (4 tries) is spent only on
 * refusals that were not our own doing. Compare-and-set on `publishing`, like every settle. A loop would need a new reconnect between every two
 * tries (a refusal for the CURRENT login pauses the post instead), so it cannot run by itself.
 */
export async function settleRetryNotCounted(client: Tx, v: { workspaceId: string; variantId: string }, delayMs: number = RETRY_DELAYS_MS[0]): Promise<Settled | "retry-scheduled"> {
  const r = await client.query(
    `update post_variants
        set status = 'scheduled', retry_at = now() + make_interval(secs => $3::double precision),
            attempts_at_schedule = attempts_at_schedule + 1, updated_at = now()
      where id = $1 and workspace_id = $2 and status = 'publishing'`,
    [v.variantId, v.workspaceId, delayMs / 1000],
  );
  return r.rowCount === 1 ? "retry-scheduled" : "ignored";
}

export async function settleFailed(
  client: Tx,
  v: { workspaceId: string; variantId: string; attemptNumber: number; retryable: boolean },
  maxAttempts: number = MAX_ATTEMPTS,
): Promise<Settled | "retry-scheduled"> {
  // The retry budget counts attempts since the user last (re)scheduled the variant.
  const base = await client.query("select attempts_at_schedule from post_variants where id = $1", [v.variantId]);
  const used = v.attemptNumber - Number((base.rows[0] as { attempts_at_schedule?: number } | undefined)?.attempts_at_schedule ?? 0);
  const delay = v.retryable ? retryDelayMs(Math.max(used, 1), maxAttempts) : null;
  if (delay !== null) {
    const r = await client.query(
      `update post_variants
          set status = 'scheduled', retry_at = now() + make_interval(secs => $2::double precision), updated_at = now()
        where id = $1 and status = 'publishing'`,
      [v.variantId, delay / 1000],
    );
    return r.rowCount === 1 ? "retry-scheduled" : "ignored";
  }
  const r = await client.query(
    "update post_variants set status = 'failed', retry_at = null, updated_at = now() where id = $1 and status = 'publishing'",
    [v.variantId],
  );
  if (r.rowCount !== 1) return "ignored";
  await enqueueAlerts(client, { workspaceId: v.workspaceId, variantId: v.variantId, kind: "failed", discriminator: v.attemptNumber });
  return "applied";
}
