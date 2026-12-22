// The human check for an `unknown` post (M5a A5; design 6b, 6c, 6d, tests 6-8, 10, 42, 72).
//
// When a platform gives no clear answer to a post AND nobody can look the post up (lookupPolicy "human-only": LinkedIn), the attempt stays
// `unknown` and the variant stays `publishing`. Only a PERSON can say what happened. Three actions, each ONE transaction, each a compare-and-set on
// that very attempt, so a double click, two tabs and the worker settling at the same moment can never make two outcomes:
//
//   markLive    "It is live"             attempt unknown -> succeeded (`manual:<attempt id>`, the link only if it is a post link), variant -> published.
//                                        No gate: a person who can SEE the post may say so at any time. No "live" alert (they are looking at it).
//   sendAgain   "It is not there: send it again"   attempt unknown -> failed `confirmed_absent_by_user`, variant -> scheduled for NOW, one new job,
//                                        a fresh retry budget. Needs the gate (5 min, server side), an explicit confirm, and an active login.
//                                        THE click is the resend (D1): nothing in the worker ever does this by itself.
//   letMeEdit   "It is not there: let me edit"      same CAS on the attempt, variant -> failed (nothing is sent), and only when no OTHER attempt of the
//                                        tab freezes its text (6d: the freeze ends exactly when a person has looked). Needs the gate.
//   editText    the words of such a Failed tab, changed (still frozen-checked inside the UPDATE).
//
// Lock order is attempt first, then variant, the same order the worker uses (it updates the attempt, then the variant), so the two can never
// deadlock. Every refusal changes nothing. Nothing here talks to a platform.
import type { PoolClient } from "pg";
import { getPool } from "@/lib/db";
import { isTransientDbError } from "@/lib/db-retry";
import { ABSENT_BY_USER_CODE, settleNotSeenAsAbsent } from "@/lib/absent-by-user";
import { confirmedAbsentMessage } from "@/lib/check-by-hand-words";
import { validateExternalUrl } from "@/lib/external-url";
import { canCheckByHand, humanCheckAfterMsOf } from "@/lib/human-only";
import { FROZEN_SQL, frozenSqlExcept } from "@/lib/move-to-scheduled";
import { platformName } from "@/lib/platform-name";
import { PUBLISH_QUEUE, getQueueSender, sendInTransaction, type PublishJobData } from "@/lib/queue";
import { PLATFORM_RULES, checkText, isPlatformId, normalizeNewlines, prepareText } from "@/platforms/rules";
import type { Provider } from "@/providers/types";
import { getProvider } from "@/providers";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What a person's click did. `code` is a short fixed code for the ?m= banner (src/lib/check-by-hand-words.ts CHECK_MESSAGES). */
export type CheckOk = { ok: true; code: "checked_live" | "checked_live_no_link" | "checked_again" | "checked_edit" | "check_edited"; postId: string; platform: string; alreadyDone?: boolean };
export type CheckFailureCode =
  | "check_not_found"
  | "check_changed"
  | "check_too_early"
  | "check_confirm"
  | "check_reconnect"
  | "check_cannot_edit"
  | "check_not_available"
  | "check_empty"
  | "check_over_limit";
export type CheckFailure = { ok: false; code: CheckFailureCode; message: string; postId?: string; platform?: string };
export type CheckResult = CheckOk | CheckFailure;

export type CheckInput = {
  workspaceId: string;
  variantId: string;
  /** The attempt the screen was drawn from. A stale page (an older or newer attempt) is refused. */
  attemptId: string;
  /** Tests inject a provider table, like everywhere else. */
  providerFor?: (platform: string) => Provider | null;
  /** Tests only: runs after every check and BEFORE the compare-and-set, inside the transaction. */
  testHooks?: { beforeCas?: (client: PoolClient) => Promise<void> };
};

const fail = (code: CheckFailureCode, message: string, extra: { postId?: string; platform?: string } = {}): CheckFailure => ({ ok: false, code, message, ...extra });

const STATE_CHANGED = "This post changed since you opened the page. Nothing was changed.";

type Locked = {
  postId: string;
  platform: string;
  connStatus: string | null;
  attemptNumber: number;
  /** milliseconds since the attempt turned `unknown`, by the DATABASE clock (a fast or slow browser or worker clock cannot shorten the gate). */
  ageMs: number;
};

type Mode = "live" | "again" | "edit";

/** Runs `body` in ONE transaction with the attempt (then the variant) locked, or returns the refusal. The refusal is read after the rollback. */
async function inTransaction(input: CheckInput, mode: Mode, body: (client: PoolClient, l: Locked) => Promise<CheckResult>): Promise<CheckResult> {
  if (!UUID.test(String(input.workspaceId)) || !UUID.test(String(input.variantId)) || !UUID.test(String(input.attemptId))) {
    return fail("check_not_found", "That post does not exist.");
  }
  const providerFor = input.providerFor ?? getProvider;
  const client = await getPool().connect();
  const onClientError = (e: Error) => console.error("checkByHand: database connection error:", e.message);
  client.on("error", onClientError);
  let broken: unknown = undefined;
  try {
    await client.query("begin");
    // 1. the attempt, locked: it must be THE unknown attempt of THIS variant (two clicks line up behind each other here)
    const a = await client.query(
      `select a.attempt_number,
              floor(extract(epoch from (now() - coalesce(a.finished_at, a.started_at))) * 1000)::bigint as age_ms
         from publish_attempts a
        where a.id = $1 and a.workspace_id = $2 and a.post_variant_id = $3 and a.status = 'unknown'
          and a.attempt_number = (select max(attempt_number) from publish_attempts where post_variant_id = a.post_variant_id)
        for update`,
      [input.attemptId, input.workspaceId, input.variantId],
    );
    if (a.rowCount === 0) {
      await client.query("rollback");
      return await explainWhyNot(client, input, mode);
    }
    // 2. the variant, locked
    const v = await client.query(
      `select v.post_id, v.status, c.platform, c.status as conn_status
         from post_variants v left join connections c on c.workspace_id = v.workspace_id and c.id = v.connection_id
        where v.id = $1 and v.workspace_id = $2 for update of v`,
      [input.variantId, input.workspaceId],
    );
    const row = v.rows[0] as { post_id: string; status: string; platform: string | null; conn_status: string | null } | undefined;
    if (!row) {
      await client.query("rollback");
      return fail("check_not_found", "That post does not exist.");
    }
    if (row.status !== "publishing" || !row.platform || !canCheckByHand(row.platform, providerFor)) {
      // Not a post this screen may settle: an `unknown` Bluesky attempt is looked up by the worker itself, never by a click.
      await client.query("rollback");
      return row.platform && row.status === "publishing" ? fail("check_not_available", "Spectravo cannot settle this post by hand.", { postId: row.post_id, platform: row.platform }) : fail("check_changed", STATE_CHANGED, { postId: row.post_id, platform: row.platform ?? undefined });
    }
    const locked: Locked = { postId: row.post_id, platform: row.platform, connStatus: row.conn_status, attemptNumber: Number(a.rows[0].attempt_number), ageMs: Number(a.rows[0].age_ms) };

    // 3. the gate: "not there" needs the provider's waiting time to have passed (checked here, not only by the screen)
    if (mode !== "live" && locked.ageMs < humanCheckAfterMsOf(locked.platform, providerFor)) {
      await client.query("rollback");
      return fail("check_too_early", `It is too early to say it is not there. Nothing was changed.`, { postId: locked.postId, platform: locked.platform });
    }

    const r = await body(client, locked);
    if (r.ok) await client.query("commit");
    else await client.query("rollback");
    return r;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    if (isTransientDbError(err)) {
      broken = err;
      return fail("check_changed", "The database did not answer. Nothing was changed. Try again in a moment.");
    }
    throw err;
  } finally {
    client.removeListener("error", onClientError);
    client.release(broken as Error | undefined);
  }
}

/** The attempt was not `unknown` any more (or never was this variant's newest one). Say the true thing from the CURRENT rows. A repeat of the SAME click is not an error. */
async function explainWhyNot(client: PoolClient, input: CheckInput, mode: Mode): Promise<CheckResult> {
  const r = await client.query(
    `select v.post_id, v.status as v_status, c.platform, a.status as a_status, a.error_code, a.external_post_id,
            exists (select 1 from publish_attempts n where n.post_variant_id = v.id and n.workspace_id = v.workspace_id and n.attempt_number > a.attempt_number) as newer
       from post_variants v
       left join connections c on c.workspace_id = v.workspace_id and c.id = v.connection_id
       left join publish_attempts a on a.id = $3 and a.post_variant_id = v.id and a.workspace_id = v.workspace_id
      where v.id = $1 and v.workspace_id = $2`,
    [input.variantId, input.workspaceId, input.attemptId],
  );
  const x = r.rows[0] as { post_id: string; v_status: string; platform: string | null; a_status: string | null; error_code: string | null; external_post_id: string | null; newer: boolean } | undefined;
  if (!x) return fail("check_not_found", "That post does not exist.");
  const base = { postId: x.post_id, platform: x.platform ?? undefined };
  const platform = x.platform ?? "";
  // the same click, a second time (a double click, or a second tab): the first one already did it, so say the same good thing, change nothing
  if (mode === "live" && x.a_status === "succeeded" && x.external_post_id === `manual:${input.attemptId}`) return { ok: true, code: "checked_live", postId: x.post_id, platform, alreadyDone: true };
  if (x.a_status === "failed" && x.error_code === ABSENT_BY_USER_CODE) {
    // Send again: a NEWER attempt exists, or the new try is queued, running or done. Let me edit: the tab is Failed and nothing newer exists.
    if (mode === "again" && (x.newer || ["scheduled", "publishing", "published"].includes(x.v_status))) return { ok: true, code: "checked_again", postId: x.post_id, platform, alreadyDone: true };
    if (mode === "edit" && x.v_status === "failed" && !x.newer) return { ok: true, code: "checked_edit", postId: x.post_id, platform, alreadyDone: true };
  }
  return fail("check_changed", STATE_CHANGED, base);
}

// ---- It is live ------------------------------------------------------------------------------------------------------------------

export async function markLive(input: CheckInput & { link?: unknown }): Promise<CheckResult> {
  return inTransaction(input, "live", async (client, l) => {
    const checked = validateExternalUrl(l.platform, input.link);
    const url = checked.ok ? checked.url : null;
    const externalId = `manual:${input.attemptId}`;
    if (input.testHooks?.beforeCas) await input.testHooks.beforeCas(client);
    const a = await client.query(
      `update publish_attempts set status = 'succeeded', finished_at = now(), external_post_id = $2, external_url = $3, error_code = null, error_message = null
        where id = $1 and workspace_id = $4 and status = 'unknown'`,
      [input.attemptId, externalId, url, input.workspaceId],
    );
    const v = await client.query(
      `update post_variants set status = 'published', published_at = now(), retry_at = null, external_post_id = $2, external_url = $3, updated_at = now()
        where id = $1 and workspace_id = $4 and status = 'publishing'`,
      [input.variantId, externalId, url, input.workspaceId],
    );
    if (a.rowCount !== 1 || v.rowCount !== 1) throw new Error("checkByHand: markLive lost a lock it held (never expected)");
    // a link was typed but is not a post link: saved without it, and the banner says why (nothing is lost: the post IS marked live)
    const typed = !checked.ok && checked.reason === "not_a_post_link";
    return { ok: true, code: typed ? "checked_live_no_link" : "checked_live", postId: l.postId, platform: l.platform };
  });
}

// ---- It is not there: send it again ----------------------------------------------------------------------------------------------

export async function sendAgain(input: CheckInput & { confirmed: boolean }): Promise<CheckResult> {
  return inTransaction(input, "again", async (client, l) => {
    // explicit confirm: the screen asks "Yes, send it again" as a second step; a request without it sends nothing
    if (input.confirmed !== true) return fail("check_confirm", "Confirm first. Nothing was sent.", { postId: l.postId, platform: l.platform });
    // the saved login must work, or the new try would only be paused and then missed (it is due NOW, not later)
    if (l.connStatus !== "active") return fail("check_reconnect", "Reconnect first. Nothing was sent.", { postId: l.postId, platform: l.platform });
    if (input.testHooks?.beforeCas) await input.testHooks.beforeCas(client);
    const a = await client.query(
      `update publish_attempts set status = 'failed', finished_at = now(), error_code = $2, error_message = $3
        where id = $1 and workspace_id = $4 and status = 'unknown'`,
      [input.attemptId, ABSENT_BY_USER_CODE, confirmedAbsentMessage(platformName(l.platform)), input.workspaceId],
    );
    if (a.rowCount !== 1) throw new Error("checkByHand: sendAgain lost a lock it held (never expected)");
    await settleNotSeenAsAbsent(client, { workspaceId: input.workspaceId, variantId: input.variantId });
    // The click IS the resend (D1): a NEW act, due now, a fresh retry budget. It is not a late send of the old schedule: the original time stays in the attempts.
    const v = await client.query(
      `update post_variants set status = 'scheduled', scheduled_at = now(), retry_at = null,
              attempts_at_schedule = coalesce((select max(attempt_number) from publish_attempts where post_variant_id = $1), 0), updated_at = now()
        where id = $1 and workspace_id = $2 and status = 'publishing'`,
      [input.variantId, input.workspaceId],
    );
    if (v.rowCount !== 1) throw new Error("checkByHand: sendAgain lost a lock it held (never expected)");
    const boss = await getQueueSender();
    const data: PublishJobData = { variantId: input.variantId };
    const jobId = await sendInTransaction(boss, client, PUBLISH_QUEUE, data, {});
    if (!jobId) throw new Error("the queue did not accept the publish job");
    return { ok: true, code: "checked_again", postId: l.postId, platform: l.platform };
  });
}

// ---- It is not there: let me edit ------------------------------------------------------------------------------------------------

export async function letMeEdit(input: CheckInput): Promise<CheckResult> {
  return inTransaction(input, "edit", async (client, l) => {
    // 6d: the text is editable only if NO OTHER attempt of this tab may still be live (this one is about to be settled by the person's look)
    const frozen = await client.query(`select 1 from post_variants v where v.id = $1 and v.workspace_id = $2 and ${frozenSqlExcept("$3::uuid")}`, [input.variantId, input.workspaceId, input.attemptId]);
    if ((frozen.rowCount ?? 0) > 0) return fail("check_cannot_edit", "The words of this post cannot be changed.", { postId: l.postId, platform: l.platform });
    if (input.testHooks?.beforeCas) await input.testHooks.beforeCas(client);
    const a = await client.query(
      `update publish_attempts set status = 'failed', finished_at = now(), error_code = $2, error_message = $3
        where id = $1 and workspace_id = $4 and status = 'unknown'`,
      [input.attemptId, ABSENT_BY_USER_CODE, confirmedAbsentMessage(platformName(l.platform)), input.workspaceId],
    );
    if (a.rowCount !== 1) throw new Error("checkByHand: letMeEdit lost a lock it held (never expected)");
    await settleNotSeenAsAbsent(client, { workspaceId: input.workspaceId, variantId: input.variantId });
    // Nothing is sent and no "failed" alert is written: the person did this themselves, and is looking at the page.
    const v = await client.query(`update post_variants set status = 'failed', retry_at = null, updated_at = now() where id = $1 and workspace_id = $2 and status = 'publishing'`, [input.variantId, input.workspaceId]);
    if (v.rowCount !== 1) throw new Error("checkByHand: letMeEdit lost a lock it held (never expected)");
    return { ok: true, code: "checked_edit", postId: l.postId, platform: l.platform };
  });
}

// ---- the new words of a Failed tab (after "let me edit") ---------------------------------------------------------------------------

export type EditTextInput = {
  workspaceId: string;
  variantId: string;
  /** What the screen showed (the same guard moveToScheduled has): the post's revision and the tab's exact text. */
  seenRevision: number;
  seenText: string;
  newText: string;
  testHooks?: { beforeCas?: (client: PoolClient) => Promise<void> };
};

/**
 * Change the words of a tab that a person settled with "It is not there": status `failed`, its newest attempt `confirmed_absent_by_user`, and no
 * attempt that freezes (FROZEN_SQL sits INSIDE the UPDATE, so a claim that wins a race also wins this check). The tab keeps its own words from now
 * on (`linked` false, unless the new text is the main text). Nothing is sent: scheduling it again is the normal "Post it now" / "Schedule it again".
 */
export async function editTabText(input: EditTextInput): Promise<CheckResult> {
  if (!UUID.test(String(input.workspaceId)) || !UUID.test(String(input.variantId)) || !Number.isInteger(input.seenRevision) || typeof input.seenText !== "string" || typeof input.newText !== "string") {
    return fail("check_not_found", "That post does not exist.");
  }
  const client = await getPool().connect();
  try {
    await client.query("begin");
    const pv = await client.query("select post_id from post_variants where id = $1 and workspace_id = $2", [input.variantId, input.workspaceId]);
    if (pv.rowCount === 0) {
      await client.query("rollback");
      return fail("check_not_found", "That post does not exist.");
    }
    const postId = pv.rows[0].post_id as string;
    const post = await client.query("select revision, body from posts where id = $1 and workspace_id = $2 for update", [postId, input.workspaceId]);
    const v = await client.query(
      `select v.status, v.body, c.platform,
              (select a.error_code from publish_attempts a where a.post_variant_id = v.id order by a.attempt_number desc limit 1) as last_code,
              ${FROZEN_SQL} as frozen
         from post_variants v left join connections c on c.workspace_id = v.workspace_id and c.id = v.connection_id
        where v.id = $1 and v.workspace_id = $2 for update of v`,
      [input.variantId, input.workspaceId],
    );
    const row = v.rows[0] as { status: string; body: string; platform: string | null; last_code: string | null; frozen: boolean } | undefined;
    const platform = row?.platform ?? undefined;
    const refuse = async (f: CheckFailure) => {
      await client.query("rollback");
      return f;
    };
    if (!row || post.rowCount === 0) return await refuse(fail("check_not_found", "That post does not exist."));
    if (post.rows[0].revision !== input.seenRevision || normalizeNewlines(input.seenText) !== normalizeNewlines(row.body)) {
      return await refuse(fail("check_changed", STATE_CHANGED, { postId, platform }));
    }
    if (row.status !== "failed" || row.last_code !== ABSENT_BY_USER_CODE || row.frozen) return await refuse(fail("check_cannot_edit", "The words of this post cannot be changed.", { postId, platform }));
    if (!isPlatformId(row.platform)) return await refuse(fail("check_not_available", "Spectravo cannot change this post.", { postId, platform }));
    const verdict = checkText(row.platform, prepareText(input.newText));
    if (!verdict.ok) {
      const empty = verdict.problems.some((p) => p.code === "empty");
      return await refuse(fail(empty ? "check_empty" : "check_over_limit", empty ? "The text is empty." : `${PLATFORM_RULES[row.platform].label}: the new text is too long.`, { postId, platform }));
    }
    if (input.testHooks?.beforeCas) await input.testHooks.beforeCas(client);
    const main = post.rows[0].body as string;
    const upd = await client.query(
      `update post_variants v set body = $3, linked = ($3 = $4), updated_at = now()
        where v.id = $1 and v.workspace_id = $2 and v.status = 'failed' and not ${FROZEN_SQL}`,
      [input.variantId, input.workspaceId, input.newText, main],
    );
    if (upd.rowCount !== 1) return await refuse(fail("check_cannot_edit", "The words of this post cannot be changed.", { postId, platform }));
    // the screens that were drawn before this edit carry the old revision, so they are refused instead of scheduling words the person did not see
    await client.query("update posts set revision = revision + 1, updated_at = now() where id = $1 and workspace_id = $2", [postId, input.workspaceId]);
    await client.query("commit");
    return { ok: true, code: "check_edited", postId, platform: row.platform };
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
