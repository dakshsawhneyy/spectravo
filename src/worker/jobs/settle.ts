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
import { MAX_ATTEMPTS, retryDelayMs } from "@/lib/retry-policy";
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
