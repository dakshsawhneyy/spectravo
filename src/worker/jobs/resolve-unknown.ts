// Resolving 'unknown' publish attempts (shared/decisions.md state machine; M2 step 6, M3 step 2).
//
// An attempt is 'unknown' when we do not know whether the post went out: the platform
// timed out, the connection broke, or the worker died mid-call (an attempt still
// 'started' long after the 12 s call limit can only mean the worker is gone).
//
// For Bluesky we know EXACTLY what to look for, because we chose the record key
// BEFORE the call and saved it on the attempt row (publish_attempts.platform_key):
//   record exists  -> it went out        -> attempt succeeded, variant published, link saved, "live" alert
//   record missing -> it did not go out  -> attempt failed; then the retry policy decides: a retry is
//                                           scheduled (retry_at) or the variant fails + "failed" alert
//                                           (only after a grace period)
//   cannot tell    -> leave it 'unknown' and look again next round; after 1 hour tell the user to
//                     check by hand ("unknown_stuck" alert) instead of waiting silently forever
//
// Why the grace period: a request that timed out on OUR side may still be running on
// Bluesky's side for a moment. "Not found" one second after the timeout proves nothing.
// We only call it "not posted" once the attempt is older than GRACE_MS.
import { enqueueAlerts } from "@/lib/alerts";
import { getPool } from "@/lib/db";
import { RESOLVED_ABSENT_CODE } from "@/lib/retry-policy";
import { canCheckByHand, humanCheckAfterMsOf, isHumanOnly } from "@/lib/human-only";
import { interruptedMessage, noRecordMessage } from "@/lib/platform-name";
import { UNKNOWN_ESCALATE_AFTER_MS } from "@/lib/schedule-policy";
import { getProvider } from "@/providers";
import type { Provider } from "@/providers/types";
import { settleFailed, settleSucceeded } from "@/worker/jobs/settle";

// Longer than the provider timeout (12 s) + worker drain (20 s) + Docker grace (30 s).
export const STALE_STARTED_MS = 120_000;
export const NOT_FOUND_GRACE_MS = 120_000;

export type ResolveSummary = {
  markedUnknown: number;
  succeeded: number;
  failed: number;
  stillUnknown: number;
  escalated: number;
};

type Row = {
  attempt_id: string;
  attempt_number: number;
  workspace_id: string;
  post_variant_id: string;
  platform_key: string | null;
  /** How old the attempt is, in ms, by the DATABASE's clock (see the query). */
  age_ms: number;
  /** M5a A5: how long the attempt has been `unknown` (since it finished; since it started when it never finished), by the database clock. The human-check gate reads THIS. */
  unknown_age_ms: number;
  platform: string;
  external_account_id: string;
  account_label: string;
};

export async function resolveUnknownAttempts(
  providerFor: (platform: string) => Provider | null = getProvider,
  /** TEST HOOK ONLY: pretend this many extra ms have passed. Real age always comes from the database clock. */
  extraAgeMs = 0,
): Promise<ResolveSummary> {
  const pool = getPool();
  const summary: ResolveSummary = { markedUnknown: 0, succeeded: 0, failed: 0, stillUnknown: 0, escalated: 0 };

  // 1. 'started' rows nobody finished (worker died) are 'unknown' now.
  // The sentence depends on the platform (S-159 F1): for one that is looked up every round it says "we are checking" (true); for one
  // nobody can look up (LinkedIn) it says a person has to look. So the platform is read first, then each row is marked with its own words.
  const staleRows = await pool.query(
    `select a.id, c.platform
       from publish_attempts a
       left join post_variants v on v.workspace_id = a.workspace_id and v.id = a.post_variant_id
       left join connections c on c.workspace_id = v.workspace_id and c.id = v.connection_id
      where a.status = 'started' and a.started_at < now() - ($1 || ' milliseconds')::interval`,
    [String(STALE_STARTED_MS)],
  );
  for (const s of staleRows.rows as Array<{ id: string; platform: string | null }>) {
    const stale = await pool.query(
      `update publish_attempts
          set status = 'unknown', finished_at = now(),
              error_code = 'interrupted',
              error_message = $3
        where id = $1 and status = 'started' and started_at < now() - ($2 || ' milliseconds')::interval`,
      [s.id, String(STALE_STARTED_MS), interruptedMessage(s.platform, s.platform ? isHumanOnly(s.platform, providerFor) : false)],
    );
    summary.markedUnknown += stale.rowCount ?? 0;
  }

  // 2. Ask the platform about every 'unknown' attempt.
  const rows = await pool.query(
    `select a.id as attempt_id, a.attempt_number, a.workspace_id, a.post_variant_id, a.platform_key,
            -- the age is judged by the DATABASE clock (the same one that wrote started_at and that
            -- STALE_STARTED_MS above uses), never by this worker's own clock: a worker with a fast
            -- clock must not shorten the grace period.
            floor(extract(epoch from (now() - a.started_at)) * 1000)::bigint as age_ms,
            floor(extract(epoch from (now() - coalesce(a.finished_at, a.started_at))) * 1000)::bigint as unknown_age_ms,
            c.platform, c.external_account_id, c.account_label
       from publish_attempts a
       join post_variants v on v.workspace_id = a.workspace_id and v.id = a.post_variant_id
       join connections c on c.workspace_id = v.workspace_id and c.id = v.connection_id
      where a.status = 'unknown'
      order by a.started_at`,
  );

  for (const r of rows.rows as Row[]) {
    const provider = providerFor(r.platform);
    let status;
    if (!provider || !r.platform_key) {
      status = null; // nothing exact to ask: needs a human (not reachable for Bluesky)
    } else {
      try {
        status = await provider.getStatus({
          accountId: r.external_account_id,
          accountLabel: r.account_label,
          platformKey: r.platform_key,
        });
      } catch (err) {
        console.error(`resolver: lookup failed for attempt ${r.attempt_id}: ${(err as Error).message}`);
        status = null;
      }
    }

    const age = Number(r.age_ms) + extraAgeMs;
    if (status?.state === "exists") {
      if (await finish(r, { kind: "succeeded", externalPostId: status.externalPostId, externalUrl: status.externalUrl })) {
        summary.succeeded += 1;
      }
    } else if (status?.state === "absent" && age >= NOT_FOUND_GRACE_MS) {
      if (await finish(r, { kind: "failed" })) summary.failed += 1;
    } else {
      summary.stillUnknown += 1;
      // M5a A5 (design 5d, 6b): a platform nobody can look up (LinkedIn) never settles by itself, so after its waiting time (5 minutes) the person
      // is asked to look. ONE alert per stuck attempt (the key holds the attempt number, so the 30-second rounds cannot make a second one); a post
      // that is lost again after a "Send again" is a new attempt and gets its own. Bluesky is looked up every round and is not asked.
      if (canCheckByHand(r.platform, providerFor) && Number(r.unknown_age_ms) + extraAgeMs >= humanCheckAfterMsOf(r.platform, providerFor)) {
        await enqueueAlerts(pool, { workspaceId: r.workspace_id, variantId: r.post_variant_id, kind: "check_needed", discriminator: r.attempt_number });
      }
      // Still no answer after an hour: stop waiting silently. (The dedupe key contains the
      // attempt number, so this makes ONE alert however many rounds pass.)
      if (age >= UNKNOWN_ESCALATE_AFTER_MS) {
        await enqueueAlerts(pool, {
          workspaceId: r.workspace_id,
          variantId: r.post_variant_id,
          kind: "unknown_stuck",
          discriminator: r.attempt_number,
        });
        summary.escalated += 1;
      }
    }
  }
  if (summary.markedUnknown + summary.succeeded + summary.failed + summary.escalated > 0) {
    console.log(`resolver: ${JSON.stringify(summary)}`);
  }
  return summary;
}

/** Returns true when THIS call settled the attempt (false: somebody else already had). */
async function finish(
  r: Row,
  result: { kind: "succeeded"; externalPostId: string; externalUrl: string } | { kind: "failed" },
): Promise<boolean> {
  const client = await getPool().connect();
  try {
    await client.query("begin");
    let settled = false;
    if (result.kind === "succeeded") {
      // compare-and-set on 'unknown': if something else resolved it first, change nothing.
      const a = await client.query(
        `update publish_attempts set status = 'succeeded', finished_at = now(),
                external_post_id = $2, external_url = $3,
                error_code = null, error_message = null
          where id = $1 and status = 'unknown'`,
        [r.attempt_id, result.externalPostId, result.externalUrl],
      );
      if (a.rowCount === 1) {
        settled = true;
        await settleSucceeded(client, {
          workspaceId: r.workspace_id,
          variantId: r.post_variant_id,
          attemptNumber: r.attempt_number,
          externalPostId: result.externalPostId,
          externalUrl: result.externalUrl,
        });
      }
    } else {
      const a = await client.query(
        `update publish_attempts set status = 'failed', finished_at = now(),
                error_code = $2,
                error_message = $3
          where id = $1 and status = 'unknown'`,
        [r.attempt_id, RESOLVED_ABSENT_CODE, noRecordMessage(r.platform)],
      );
      if (a.rowCount === 1) {
        settled = true;
        // Proven absent => as safe to retry as any other proven failure (the retry policy decides).
        await settleFailed(client, {
          workspaceId: r.workspace_id,
          variantId: r.post_variant_id,
          attemptNumber: r.attempt_number,
          retryable: true,
        });
      }
    }
    await client.query("commit");
    return settled;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
