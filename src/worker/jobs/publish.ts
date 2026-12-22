// The publish worker: the heart of "never double-post, never fail silently".
// It follows the publish-attempt state machine in shared/decisions.md (2026-12-01):
//
//   variant:  scheduled --claim--> publishing --> published | failed
//                 ^                    |
//                 +---- retry_at ------+  (only after a PROVEN not-posted failure, with backoff; M3)
//   attempt:  started --> succeeded | failed | unknown   (unknown --> succeeded | failed, by the resolver)
//
//   1. CLAIM. One transaction, committed BEFORE any network call:
//        update post_variants set status='publishing' where id=$1 and status='scheduled' and <due>
//      (compare-and-set: of two workers/deliveries only one gets a row back; <due> = the variant's
//      time has come and is not older than the missed-grace window, src/lib/schedule-policy.ts),
//      then choose the platform key (Bluesky: a TID), then insert the attempt row
//      'started' WITH that key. A job delivered twice, or a restart after a crash,
//      finds the variant no longer 'scheduled' and does nothing.
//      The attempt row is NOT written inside pg-boss's own job transaction: if that
//      rolled back after the call, the evidence would vanish with it.
//   2. CALL the platform through the provider (providerFetch, 12 s timeout).
//   3. RECORD the outcome in ONE transaction (attempt + variant + alert together):
//        succeeded -> attempt succeeded, variant published, link saved, "live" alert queued
//        failed    -> only when the provider PROVES nothing was posted; then either a retry is
//                     scheduled (retry_at) or the variant is 'failed' + "failed" alert (settle.ts)
//        unknown   -> everything else; the variant stays 'publishing' and the
//                     resolver (resolve-unknown.ts) asks the platform with the saved key.
//      Any unexpected exception after the claim is also 'unknown', never 'failed'.
//      If the database is unreachable at this moment (Postgres restarting) the write is retried
//      for a few seconds; if it still fails the attempt stays 'started' and the resolver settles it.
import type { Job } from "pg-boss";
import type { PoolClient } from "pg";
import { getPool } from "@/lib/db";
import { withDbRetry } from "@/lib/db-retry";
import { credentialsFromRow, markConnectionExpired, saveRenewedCredentials, type ConnectionRow } from "@/lib/connections";
import { expireConnection, LOGIN_REPLACED_CODE, type ExpiryReason } from "@/lib/connection-expiry";
import type { PublishJobData } from "@/lib/queue";
import { isHumanOnly } from "@/lib/human-only";
import { cannotDecryptMessage, loginEndedPausedMessage, loginReplacedMessage, noProviderMessage, unexpectedErrorMessage } from "@/lib/platform-name";
import { reuseKeyFrom } from "@/lib/retry-policy";
import { costFor } from "@/platforms/rules/cost";
import { dueWithinGraceSql, missedGraceSeconds } from "@/lib/schedule-policy";
import { getProvider } from "@/providers";
import { capabilitiesOf } from "@/providers/capabilities";
import type { Provider, PublishOutcome } from "@/providers/types";
import { settleFailed, settlePaused, settleRetryNotCounted, settleSucceeded } from "@/worker/jobs/settle";

type Claim = {
  variantId: string;
  workspaceId: string;
  connectionId: string;
  text: string;
  attemptId: string;
  attemptNumber: number;
  platformKey: string;
  /** The connection's platform, so a sentence written after an unexpected error can say the true thing (S-159 F1). Null if the row is gone. */
  platform: string | null;
};

export type PublishResult = "claimed-and-finished" | "skipped";

/**
 * What callProvider decided. Everything a provider can say, plus (M5a A3) one more thing only THIS file can decide: the login of a
 * `pausesOnExpiry` provider has ended, nothing was sent, so the post is paused instead of failed. `expire` is set when this call is the
 * one that learned of the ending (the platform said 401, or the login's own end date had passed) and the connection is still `active`;
 * it is absent when the connection was already `expired` (the health job or another worker got there first).
 */
type Verdict = PublishOutcome & {
  pause?: {
    expire?: ExpiryReason;
    /** S-165 F2: the login this verdict is about (connections.access_token_enc as read before any request). The expiry only applies to THIS login. Never logged. */
    loginKey?: string;
  };
};

/** Step 1. Returns null if somebody else already claimed this variant. */
async function claim(variantId: string, providerFor: (platform: string) => Provider | null): Promise<Claim | null> {
  const client = await getPool().connect();
  try {
    await client.query("begin");
    const v = await client.query(
      `update post_variants set status = 'publishing', retry_at = null, updated_at = now()
        where id = $1 and status = 'scheduled' and ${dueWithinGraceSql("$2")}
        returning workspace_id, connection_id, body`,
      [variantId, missedGraceSeconds()],
    );
    if (v.rowCount === 0) {
      await client.query("rollback");
      return null;
    }
    const { workspace_id, connection_id, body } = v.rows[0] as {
      workspace_id: string;
      connection_id: string;
      body: string;
    };
    // The platform decides what a "key" looks like; we only need to have one BEFORE the call.
    const conn = await client.query("select platform from connections where id = $1 and workspace_id = $2", [
      connection_id,
      workspace_id,
    ]);
    const provider = providerFor(conn.rows[0]?.platform ?? "");

    // The previous attempt (if any) decides two things: the attempt number, and the platform key.
    // The key is sticky per post: every attempt re-sends the key of the one before it (reuseKeyFrom
    // in retry-policy.ts, decisions.md "N2 AMENDED"), whatever that attempt's failure was.
    const prev = await client.query(
      `select attempt_number, platform_key from publish_attempts
        where post_variant_id = $1 order by attempt_number desc limit 1`,
      [variantId],
    );
    const attemptNumber = prev.rowCount === 0 ? 1 : Number(prev.rows[0].attempt_number) + 1;
    const reused = provider ? reuseKeyFrom(prev.rows[0] && { platformKey: prev.rows[0].platform_key }) : null;
    const platformKey = provider ? (reused ?? provider.newPlatformKey()) : null;

    const a = await client.query(
      `insert into publish_attempts
         (workspace_id, post_variant_id, attempt_number, idempotency_key, status, platform_key)
       values ($1, $2, $3, $4, 'started', $5)
       returning id`,
      [workspace_id, variantId, attemptNumber, `${variantId}:${attemptNumber}`, platformKey],
    );
    await client.query("commit"); // <- the evidence is on disk BEFORE we talk to the platform
    return {
      variantId,
      workspaceId: workspace_id,
      connectionId: connection_id,
      text: body,
      attemptId: a.rows[0].id as string,
      attemptNumber,
      platformKey: platformKey ?? "",
      platform: conn.rows[0]?.platform ?? null,
    };
  } catch (err) {
    await client.query("rollback").catch(() => {});
    // The partial unique index (one live attempt per variant) says a live attempt
    // already exists: somebody else is on it. Do not publish.
    if ((err as { code?: string }).code === "23505") return null;
    throw err;
  } finally {
    client.release();
  }
}

/** Step 3. Attempt + variant (+ alert) move together, or not at all. */
async function record(c: Claim, outcome: Verdict): Promise<void> {
  // The platform has ALREADY answered; if Postgres blinks right now, wait and write again
  // (every statement is a compare-and-set, so repeating the transaction is harmless).
  await withDbRetry(() => recordOnce(c, outcome));
}

async function recordOnce(c: Claim, outcome: Verdict): Promise<void> {
  const client: PoolClient = await getPool().connect();
  try {
    await client.query("begin");
    // `unknown` rows may be resolved later, so the worker may also finish an attempt
    // the sweeper already flagged unknown (e.g. a very slow call).
    const where = "id = $1 and status in ('started', 'unknown')";
    if (outcome.outcome === "succeeded") {
      // M5b (B3): the estimate is stored with the attempt at the moment it succeeds (prices change; an old row must keep the price of its day).
      // The ONE price function, costFor; null for every platform that does not charge per post, so Bluesky rows are written exactly as before.
      const plat = await client.query("select platform from connections where id = $1 and workspace_id = $2", [c.connectionId, c.workspaceId]);
      const est = costFor(String(plat.rows[0]?.platform ?? ""), c.text);
      const r = await client.query(
        `update publish_attempts set status = 'succeeded', finished_at = now(),
                external_post_id = $2, external_url = $3, error_code = null, error_message = null,
                est_cost_micro_usd = $4, cost_basis = $5
          where ${where}`,
        [c.attemptId, outcome.externalPostId, outcome.externalUrl, est?.microUsd ?? null, est?.basis ?? null],
      );
      if (r.rowCount === 1) {
        await settleSucceeded(client, {
          workspaceId: c.workspaceId,
          variantId: c.variantId,
          attemptNumber: c.attemptNumber,
          externalPostId: outcome.externalPostId,
          externalUrl: outcome.externalUrl,
        });
      }
    } else if (outcome.outcome === "failed") {
      const r = await client.query(
        `update publish_attempts set status = 'failed', finished_at = now(),
                error_code = $2, error_message = $3
          where ${where}`,
        [c.attemptId, outcome.code, outcome.message],
      );
      if (r.rowCount === 1 && outcome.pause) {
        // M5a A3: the login ended and nothing was sent. The attempt is `failed` (proven not sent), the post is HELD, not failed: no retry
        // time, no "failed" alert, no retry budget used (the budget restarts when the person reconnects). The connection is flipped first
        // when this call was the one that learned of it (lock order: connection, then posts), all in this ONE transaction.
        // S-165 F2: the flip is bound to the login this call USED. If the person reconnected meanwhile, the answer was for the OLD login:
        // the new one is left alone and this refusal is settled like any other refused post (a retry with the login that is saved now).
        const ended = outcome.pause.expire
          ? await expireConnection(client, { workspaceId: c.workspaceId, connectionId: c.connectionId, reason: outcome.pause.expire, onlyIfLoginKey: outcome.pause.loginKey })
          : null;
        if (ended?.loginChanged) {
          await client.query("update publish_attempts set error_code = $2, error_message = $3 where id = $1", [c.attemptId, LOGIN_REPLACED_CODE, loginReplacedMessage(c.platform ?? "")]);
          // S-168 G1: the sentence stored just above PROMISES "Spectravo will try again with the new login". settleFailed would make that false on the
          // last attempt of the budget (the post would end Failed), so this refusal, which Spectravo itself caused, is not counted against the budget.
          await settleRetryNotCounted(client, { workspaceId: c.workspaceId, variantId: c.variantId });
        } else {
          await settlePaused(client, { workspaceId: c.workspaceId, variantId: c.variantId });
        }
      } else if (r.rowCount === 1) {
        await settleFailed(client, {
          workspaceId: c.workspaceId,
          variantId: c.variantId,
          attemptNumber: c.attemptNumber,
          retryable: outcome.retryable,
        });
      }
    } else {
      // unknown: the attempt says so; the variant deliberately stays 'publishing'.
      await client.query(
        `update publish_attempts set status = 'unknown', finished_at = now(),
                error_code = $2, error_message = $3
          where id = $1 and status = 'started'`,
        [c.attemptId, outcome.code, outcome.message],
      );
    }
    await client.query("commit");
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function callProvider(c: Claim, providerFor: (platform: string) => Provider | null): Promise<Verdict> {
  const r = await getPool().query(
    `select id, workspace_id, platform, external_account_id, account_label,
            access_token_enc, refresh_token_enc, key_version, status,
            (hard_expires_at is not null and hard_expires_at <= now()) as end_date_passed
       from connections where id = $1 and workspace_id = $2`,
    [c.connectionId, c.workspaceId],
  );
  const row = r.rows[0] as (ConnectionRow & { end_date_passed: boolean }) | undefined;
  // Everything below is refused BEFORE any request is sent, so it is a definite "not posted".
  if (!row) {
    return { outcome: "failed", code: "no_connection", retryable: false, message: "The connected account no longer exists. Nothing was posted." };
  }
  const provider = providerFor(row.platform);
  if (!provider || !c.platformKey) {
    return { outcome: "failed", code: "no_provider", retryable: false, message: noProviderMessage(row.platform) };
  }
  const pauses = capabilitiesOf(provider).pausesOnExpiry;
  if (pauses && row.status !== "active") {
    // M5a A3 (design 5c, "Claim races the health job"): the login ended after this post was claimed. Nothing is sent. Held, not failed.
    return { outcome: "failed", code: "connection_expired", retryable: false, message: loginEndedPausedMessage(row.platform), pause: {} };
  }
  if (pauses && row.end_date_passed) {
    // The login's own end date has passed but the health job has not run yet (it runs every 5 minutes): do not send a request that
    // cannot work. This call is the one that learns of it, so it flips the connection (one alert, whoever is first).
    return { outcome: "failed", code: "connection_expired", retryable: false, message: loginEndedPausedMessage(row.platform), pause: { expire: "token_expired", loginKey: row.access_token_enc } };
  }
  if (row.status !== "active") {
    return { outcome: "failed", code: "connection_inactive", retryable: false, message: "The account needs to be reconnected. Nothing was posted." };
  }
  let credentials;
  try {
    // A login with no refresh token by design (LinkedIn: capabilities.refresh "none") is not a damaged row. Bluesky says "session", so for
    // it a missing refresh token still throws exactly as before M5.
    credentials = credentialsFromRow(row, { refreshTokenOptional: capabilitiesOf(provider).refresh === "none" });
  } catch {
    // Wrong/missing ENCRYPTION_KEY or a damaged row. The message says what to check (never the secret).
    return {
      outcome: "failed",
      code: "cannot_decrypt",
      retryable: false,
      message: cannotDecryptMessage(row.platform),
    };
  }
  const outcome = await provider.publish({
    credentials,
    text: c.text,
    platformKey: c.platformKey,
    onCredentialsRefreshed: (next) => saveRenewedCredentials(c.connectionId, c.workspaceId, next),
  });
  if (outcome.outcome === "failed" && (outcome.code === "reconnect_needed" || outcome.code === "connection_expired")) {
    if (pauses) {
      // The platform itself says the login is dead (LinkedIn 401, LA-08). Same road as the claim race, plus the connection flip.
      return { ...outcome, pause: { expire: "token_rejected", loginKey: row.access_token_enc } };
    }
    if (outcome.code === "reconnect_needed") await markConnectionExpired(c.connectionId, c.workspaceId); // Bluesky, exactly as before M5
  }
  return outcome;
}

/** Publish one variant. Safe to call twice for the same variant: the second call does nothing. */
export async function publishVariant(
  variantId: string,
  providerFor: (platform: string) => Provider | null = getProvider,
): Promise<PublishResult> {
  const c = await claim(variantId, providerFor);
  if (!c) {
    console.log(`worker: variant ${variantId} already claimed or not due, skipping`);
    return "skipped";
  }
  let outcome: Verdict;
  try {
    outcome = await callProvider(c, providerFor);
  } catch (err) {
    // Something unexpected AFTER the claim. We cannot prove nothing was posted, so: unknown.
    // (Log the message only: never the error object, it might carry request details.)
    console.error(`worker: unexpected error while publishing ${variantId}: ${(err as Error).message}`);
    outcome = {
      outcome: "unknown",
      code: "internal_error",
      message: unexpectedErrorMessage(c.platform, c.platform ? isHumanOnly(c.platform, providerFor) : false),
    };
  }
  await record(c, outcome);
  console.log(`worker: variant ${variantId} attempt ${c.attemptNumber} -> ${outcome.outcome}`);
  return "claimed-and-finished";
}

// pg-boss hands the handler an ARRAY of jobs. If this throws, pg-boss retries the job;
// that is safe because publishVariant() only acts on a variant that is still 'scheduled'.
export async function handlePublish(jobs: Job<PublishJobData>[]) {
  for (const job of jobs) {
    await publishVariant(job.data.variantId);
  }
}
