// Resolving 'unknown' publish attempts (shared/decisions.md state machine; M2 step 6).
//
// An attempt is 'unknown' when we do not know whether the post went out: the platform
// timed out, the connection broke, or the worker died mid-call (an attempt still
// 'started' long after the 12 s call limit can only mean the worker is gone).
//
// For Bluesky we know EXACTLY what to look for, because we chose the record key
// BEFORE the call and saved it on the attempt row (publish_attempts.platform_key):
//   record exists  -> it went out        -> attempt succeeded, variant published, link saved
//   record missing -> it did not go out  -> attempt failed,    variant failed  (only after a grace period)
//   cannot tell    -> leave it 'unknown' and look again next round
//
// Why the grace period: a request that timed out on OUR side may still be running on
// Bluesky's side for a moment. "Not found" one second after the timeout proves nothing.
// We only call it "not posted" once the attempt is older than GRACE_MS.
import { getPool } from "@/lib/db";
import { getProvider } from "@/providers";
import type { Provider } from "@/providers/types";

// Longer than the provider timeout (12 s) + worker drain (20 s) + Docker grace (30 s).
export const STALE_STARTED_MS = 120_000;
export const NOT_FOUND_GRACE_MS = 120_000;

export type ResolveSummary = { markedUnknown: number; succeeded: number; failed: number; stillUnknown: number };

export async function resolveUnknownAttempts(
  providerFor: (platform: string) => Provider | null = getProvider,
  now: () => number = Date.now,
): Promise<ResolveSummary> {
  const pool = getPool();
  const summary: ResolveSummary = { markedUnknown: 0, succeeded: 0, failed: 0, stillUnknown: 0 };

  // 1. 'started' rows nobody finished (worker died) are 'unknown' now.
  const stale = await pool.query(
    `update publish_attempts
        set status = 'unknown', finished_at = now(),
            error_code = 'interrupted',
            error_message = 'Spectravo stopped before it heard back from the platform. The post may or may not have gone out. We are checking.'
      where status = 'started' and started_at < now() - ($1 || ' milliseconds')::interval`,
    [String(STALE_STARTED_MS)],
  );
  summary.markedUnknown = stale.rowCount ?? 0;

  // 2. Ask the platform about every 'unknown' attempt.
  const rows = await pool.query(
    `select a.id as attempt_id, a.post_variant_id, a.platform_key, a.started_at,
            c.platform, c.external_account_id, c.account_label
       from publish_attempts a
       join post_variants v on v.workspace_id = a.workspace_id and v.id = a.post_variant_id
       join connections c on c.workspace_id = v.workspace_id and c.id = v.connection_id
      where a.status = 'unknown'
      order by a.started_at`,
  );

  for (const r of rows.rows as Array<{
    attempt_id: string;
    post_variant_id: string;
    platform_key: string | null;
    started_at: Date;
    platform: string;
    external_account_id: string;
    account_label: string;
  }>) {
    const provider = providerFor(r.platform);
    if (!provider || !r.platform_key) {
      summary.stillUnknown += 1; // nothing exact to ask: needs a human (not reachable for Bluesky)
      continue;
    }
    let status;
    try {
      status = await provider.getStatus({
        accountId: r.external_account_id,
        accountLabel: r.account_label,
        platformKey: r.platform_key,
      });
    } catch (err) {
      console.error(`resolver: lookup failed for attempt ${r.attempt_id}: ${(err as Error).message}`);
      summary.stillUnknown += 1;
      continue;
    }

    if (status.state === "exists") {
      await finish(r.attempt_id, r.post_variant_id, {
        kind: "succeeded",
        externalPostId: status.externalPostId,
        externalUrl: status.externalUrl,
      });
      summary.succeeded += 1;
    } else if (status.state === "absent" && now() - new Date(r.started_at).getTime() >= NOT_FOUND_GRACE_MS) {
      await finish(r.attempt_id, r.post_variant_id, { kind: "failed" });
      summary.failed += 1;
    } else {
      summary.stillUnknown += 1;
    }
  }
  if (summary.markedUnknown + summary.succeeded + summary.failed > 0) {
    console.log(`resolver: ${JSON.stringify(summary)}`);
  }
  return summary;
}

async function finish(
  attemptId: string,
  variantId: string,
  result: { kind: "succeeded"; externalPostId: string; externalUrl: string } | { kind: "failed" },
): Promise<void> {
  const client = await getPool().connect();
  try {
    await client.query("begin");
    if (result.kind === "succeeded") {
      // compare-and-set on 'unknown': if something else resolved it first, change nothing.
      const a = await client.query(
        `update publish_attempts set status = 'succeeded', finished_at = now(),
                external_post_id = $2, external_url = $3,
                error_code = null, error_message = null
          where id = $1 and status = 'unknown'`,
        [attemptId, result.externalPostId, result.externalUrl],
      );
      if (a.rowCount === 1) {
        await client.query(
          `update post_variants set status = 'published', published_at = now(),
                  external_post_id = $2, external_url = $3, updated_at = now()
            where id = $1 and status = 'publishing'`,
          [variantId, result.externalPostId, result.externalUrl],
        );
      }
    } else {
      const a = await client.query(
        `update publish_attempts set status = 'failed', finished_at = now(),
                error_code = 'not_found_after_unknown',
                error_message = 'Bluesky has no record of this post, so it was not posted. It is safe to try again.'
          where id = $1 and status = 'unknown'`,
        [attemptId],
      );
      if (a.rowCount === 1) {
        await client.query(
          "update post_variants set status = 'failed', updated_at = now() where id = $1 and status = 'publishing'",
          [variantId],
        );
      }
    }
    await client.query("commit");
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
