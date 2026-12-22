// moveToScheduled: the ONE way anything enters the `scheduled` state (M4 slice S3a;
// work/builder/m4-design.md section 1b, rev 3).
//
// It replaces five older paths: postNow, schedulePost, rescheduleVariant and the two actions that
// called rescheduleVariant ("Schedule again" and "Post it now"). A time change on a tab that is already
// scheduled goes through here too.
//
// ALL OR NOTHING. One database transaction does, in this order:
//   1. lock the post row (FOR UPDATE)             two clicks / two tabs line up behind each other
//   2. the revision the user saw must still be current
//   3. compute the SCHEDULE SET from the database (never from what the browser sent)
//        scope "post"    = the post's tabs with status 'draft' AND included AND connected. Nothing else:
//                          a cancelled / missed / failed tab of the same post is never moved by this.
//        scope "variant" = exactly that one tab ("Schedule again", "Post it now", "change time"),
//                          allowed from scheduled | cancelled | missed | failed.
//   4. an empty set is refused (never "ok", never "already scheduled" unless that is really the state)
//   5. every tab in the set needs an ACTIVE connection, else all are refused and the platform is named
//   6. the text each tab will post must be exactly the text the user SAW (and a linked tab whose text
//      differs from the main text asks first: "use the main text" or "keep this tab's text")
//   7. the platform rules (the same module the counter uses) on prepareText(body) for every tab in the set
//   8. ONE compare-and-set UPDATE for the whole set; it must update exactly as many rows as the set has
//   9. one publish job per moved tab, queued in the same transaction
// Anything refused rolls back first: no row changed, no job, `linked` and the text untouched.
//
// "Post now" is this function with `at = {kind: "now"}`.
import type { PoolClient } from "pg";
import { getPool } from "@/lib/db";
import { isTransientDbError } from "@/lib/db-retry";
import { PUBLISH_QUEUE, getQueueSender, sendInTransaction, type PublishJobData } from "@/lib/queue";
import { isStuckUnknown } from "@/lib/human-only";
import { notSureCannotChangeMessage } from "@/lib/platform-name";
import { explainRefusal, resolveWhen, type ScheduledWhen } from "@/lib/schedule";
import { PLATFORM_RULES, checkText, isPlatformId, normalizeNewlines, prepareText, type PlatformId } from "@/platforms/rules";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type MoveScope = { kind: "post"; postId: string } | { kind: "variant"; variantId: string };
export type MoveAt = { kind: "now" } | { kind: "local"; localDateTime: string; timeZone: string };

export type MoveInput = {
  workspaceId: string;
  scope: MoveScope;
  at: MoveAt;
  /**
   * What the user SAW. The server refuses if the stored text is different: nothing is posted that the screen
   * did not show.
   *   revision  = posts.revision the screen was drawn from
   *   texts     = exact tab text per variant id (every tab that ends up in the schedule set needs one)
   *   mainText  = the main text on screen (needed only for choice "use_main")
   */
  seen: { revision: number; texts: Record<string, string>; mainText?: string };
  /** The answer to "this tab would post OLD text" (a linked tab whose text differs from the main text). */
  choice?: "use_main" | "keep";
  /** Injected clock for tests (only used to resolve a local time; "now" is the database's clock). */
  now?: Date;
  /** Tests only: runs after the checks and BEFORE the compare-and-set, inside the transaction. */
  testHooks?: { beforeCas?: (client: PoolClient) => Promise<void> };
};

export type MoveFailureCode =
  | "bad_request"
  | "not_found"
  | "nothing_to_schedule"
  | "already_scheduled"
  | "state_changed"
  | "already_live"
  | "already_sending"
  | "not_changeable"
  | "connection_inactive"
  | "text_changed"
  | "text_differs"
  | "frozen"
  | "over_limit"
  | "empty"
  | "unavailable"
  // from resolveWhen
  | "in_the_past"
  | "too_far"
  | "bad_time"
  | "bad_zone";

export type MoveFailure = {
  ok: false;
  code: MoveFailureCode | string;
  message: string;
  /** The platforms the refusal is about (for the message and for the UI to highlight). */
  platforms?: PlatformId[];
  /** over_limit on a tab that follows the main text: the UI offers "Switch to Fit each". */
  offerFitEach?: boolean;
  /** text_differs: the two texts, so the UI can show them side by side. */
  differs?: { variantId: string; platform: PlatformId; tabText: string; mainText: string };
};

export type MoveResult =
  | {
      ok: true;
      postId: string;
      moved: Array<{ variantId: string; platform: PlatformId }>;
      when: ScheduledWhen | null;
    }
  | MoveFailure;

type Row = {
  id: string;
  status: string;
  body: string;
  linked: boolean;
  included: boolean;
  connection_id: string | null;
  platform: string | null;
  conn_status: string | null;
  pending_platform: string | null;
  /** Status of the NEWEST attempt, null when there is none (S-161 F1: a human-only tab whose newest attempt is unknown is not "being sent"). */
  attempt_status: string | null;
};

const stuck = (r: Row) => isStuckUnknown(r.platform, r.attempt_status);

const FROM_STATES = { post: ["draft"], variant: ["scheduled", "cancelled", "missed", "failed"] } as const;

const label = (p: string | null | undefined) => (p && isPlatformId(p) ? PLATFORM_RULES[p].label : (p ?? "this platform"));
const names = (platforms: string[]) => platforms.map(label).join(", ");

function fail(code: MoveFailure["code"], message: string, extra: Partial<MoveFailure> = {}): MoveFailure {
  return { ok: false, code, message, ...extra };
}

/** S-161 F1: the one sentence for tabs that are all stuck `unknown` on platforms nobody can look up (one platform: its own words). */
function stuckSentence(rows: Row[]): string {
  const platforms = [...new Set(rows.map((r) => r.platform ?? ""))];
  return platforms.length === 1 ? notSureCannotChangeMessage(platforms[0]) : `Spectravo is not sure whether this went out, so it cannot be changed. Open ${platforms.map(label).join(" and ")} and look at your Posts there.`;
}

/** The refusal sentence for a set that cannot move, built from the REAL current states (per platform). */
function describeStates(rows: Row[]): MoveFailure {
  const states = new Set(rows.map((r) => r.status));
  if (states.size === 1) {
    const only = [...states][0];
    if (only === "scheduled") return fail("already_scheduled", `Already scheduled (${names(rows.map((r) => r.platform ?? ""))}). Nothing was changed.`);
    if (only === "published") return fail("already_live", "It already went out, so it can no longer be changed.");
    if (only === "publishing" && rows.every(stuck)) return fail("already_sending", stuckSentence(rows));
    if (only === "publishing" && !rows.some(stuck)) return fail("already_sending", "It is being sent right now, so it can no longer be changed. Reload to see whether it went out.");
  }
  const parts = rows.map((r) => {
    const what: Record<string, string> = {
      scheduled: "already scheduled",
      published: "already live",
      publishing: stuck(r) ? "not sure whether it went out, so it cannot be changed" : "being sent right now",
      cancelled: "cancelled, use Schedule again",
      missed: "missed, use Schedule again",
      failed: "failed, use Schedule again",
      draft: "not scheduled yet",
    };
    return `${label(r.platform)}: ${what[r.status] ?? r.status}`;
  });
  return fail("state_changed", `Nothing was scheduled because the post changed meanwhile. ${parts.join("; ")}.`);
}

/**
 * Frozen (design F4): an attempt of this tab may be live. `started`, `unknown`, `succeeded`, or a proven-absent
 * `unknown` that is waiting for a retry with the same key. This SQL fragment sits INSIDE the compare-and-set,
 * never in an earlier SELECT, so a worker claim that wins the race also wins this check.
 *
 * Which attempts freeze a tab's text (design 6d, M5 rev 2: R2c). ONE reason only: an attempt that may be live, where a changed text could
 * produce a second, different post. So the rule is an explicit allowlist, decided one code at a time, never "any error":
 *
 *   by STATUS  `started`, `unknown` (this covers every `unknown_*` code and `duplicate_content` while undecided), `succeeded`
 *   by CODE    FROZEN_ERROR_CODES below (a `failed` attempt whose code says "this may still be live")
 *
 * Every other code leaves the text editable: the platform proved nothing was posted (or a person looked): see NOT_FROZEN_ERROR_CODES.
 * A new code is NOT frozen until someone adds it here, with a row in the design's table 6d and a test (move-to-scheduled-frozen.int.test.ts
 * has a row for every code in both lists, and fails on a code that is in neither).
 */
export const FROZEN_ERROR_CODES = [
  "not_found_after_unknown", // Bluesky: the sticky-key reason of M3
  "x_not_seen", // X: a post that may still land late (timeline lag UNKNOWN)
] as const;

/** Decided as NOT freezing (table 6d). Listed so that a test can tell "decided" from "forgotten". */
export const NOT_FROZEN_ERROR_CODES = [
  "confirmed_absent_by_user", // a person looked and it is not there
  "duplicate_of_earlier", // X refused it: nothing was posted
  "connection_expired", // proven not sent; the post is paused
  "auth_rejected", // proven not sent; not retryable by the chain
  "auth_refreshed_resent", // proven not sent; the D13 counter
  "refresh_unavailable_after_401", // proven not sent
  "refresh_rejected", // proven not sent
  "refresh_failed", // proven not sent
  "login_ended_missed", // S-165 F1: evidence row written when a paused post becomes Missed; nothing was sent
  "login_replaced", // S-165 F2: the 401 was for a login that was replaced meanwhile; proven not sent, retried
] as const;

const sqlList = (codes: readonly string[]) => codes.map((c) => `'${c.replace(/'/g, "''")}'`).join(", ");

export const FROZEN_SQL = `exists (
  select 1 from publish_attempts a
   where a.workspace_id = v.workspace_id and a.post_variant_id = v.id
     and (a.status in ('started', 'unknown', 'succeeded') or a.error_code in (${sqlList(FROZEN_ERROR_CODES)})))`;

/**
 * M5a A5: the same rule as FROZEN_SQL, but ignoring ONE attempt (the `unknown` one a person is about to settle with "It is not there"). Used to
 * answer "once that attempt is settled, would any OTHER attempt of this tab still freeze its text?": only then is "Let me edit" allowed
 * (design 6d: the freeze ends exactly when a person has looked, and not before). `attemptIdSql` is a SQL expression for the attempt id
 * (a `$n` parameter or a column such as `cur.id`); the inner alias is `fx` so it cannot shadow an outer `a`.
 */
export const frozenSqlExcept = (attemptIdSql: string) => `exists (
  select 1 from publish_attempts fx
   where fx.workspace_id = v.workspace_id and fx.post_variant_id = v.id and fx.id <> ${attemptIdSql}
     and (fx.status in ('started', 'unknown', 'succeeded') or fx.error_code in (${sqlList(FROZEN_ERROR_CODES)})))`;

export async function moveToScheduled(input: MoveInput): Promise<MoveResult> {
  const ws = input.workspaceId;
  const scope = input.scope;
  const scopeId = scope.kind === "post" ? scope.postId : scope.variantId;
  if (!UUID.test(String(ws)) || !UUID.test(String(scopeId))) return fail("bad_request", "That request was not valid. Reload the page and try again.");
  if (!input.seen || !Number.isInteger(input.seen.revision) || typeof input.seen.texts !== "object" || input.seen.texts === null) {
    return fail("bad_request", "That request was not valid. Reload the page and try again.");
  }
  if (input.choice !== undefined && input.choice !== "use_main" && input.choice !== "keep") return fail("bad_request", "That request was not valid. Reload the page and try again.");
  if (scope.kind === "post" && input.choice !== undefined) return fail("bad_request", "That request was not valid. Reload the page and try again.");

  // The time is checked BEFORE a connection is taken: a typo creates nothing.
  let when: ScheduledWhen | null = null;
  if (input.at.kind === "local") {
    const resolved = resolveWhen(input.at.localDateTime, input.at.timeZone, input.now);
    if (!resolved.ok) return resolved;
    when = resolved.when;
  } else if (input.at.kind !== "now") {
    return fail("bad_request", "That request was not valid. Reload the page and try again.");
  }

  const boss = await getQueueSender();
  const client = await getPool().connect();
  // A checked-out client has no 'error' listener: a database connection dropped mid-transaction would crash the
  // whole process (found in S-043). The failing query reports the problem to us; this only has to exist.
  const onClientError = (e: Error) => console.error("moveToScheduled: database connection error:", e.message);
  client.on("error", onClientError);
  let broken: unknown = undefined;
  try {
    await client.query("begin");
    const r = await moveInTransaction(client, boss, input, when);
    if (r.ok) {
      await client.query("commit");
    } else {
      await client.query("rollback");
      // Say WHY from the real current states, re-read after the rollback (the transaction's snapshot is gone).
      if (r.code === "state_changed") return await refreshRefusal(client, input, r);
    }
    return r;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    if (isTransientDbError(err)) {
      broken = err; // do not hand a possibly dead connection back to the pool
      return fail("unavailable", "Nothing was scheduled. The database did not answer. Try again in a moment.");
    }
    throw err;
  } finally {
    client.removeListener("error", onClientError);
    client.release(broken as Error | undefined);
  }
}

async function readRows(client: PoolClient, ws: string, where: { postId: string } | { variantId: string }): Promise<Row[]> {
  const byPost = "postId" in where;
  const r = await client.query(
    `select v.id, v.status, v.body, v.linked, v.included, v.connection_id, v.pending_platform,
            coalesce(c.platform, v.pending_platform) as platform, c.status as conn_status,
            (select a.status from publish_attempts a where a.post_variant_id = v.id order by a.attempt_number desc limit 1) as attempt_status
       from post_variants v
       left join connections c on c.workspace_id = v.workspace_id and c.id = v.connection_id
      where v.workspace_id = $1 and ${byPost ? "v.post_id = $2" : "v.id = $2"}
      order by v.created_at, v.id`,
    [ws, byPost ? where.postId : where.variantId],
  );
  return r.rows as Row[];
}

async function refreshRefusal(client: PoolClient, input: MoveInput, original: MoveFailure): Promise<MoveFailure> {
  const scope = input.scope;
  if (scope.kind === "variant") {
    const rows = await readRows(client, input.workspaceId, { variantId: scope.variantId });
    if (rows.length === 0) return fail("not_found", "That post does not exist.");
    const wasAllowed = (FROM_STATES.variant as readonly string[]).includes(rows[0].status);
    if (!wasAllowed) return explainRefusal(rows[0].status, "reschedule", rows[0].platform ?? undefined, stuck(rows[0]));
    return original; // still in an allowed state: the race was a different one (the original text stays)
  }
  const rows = (await readRows(client, input.workspaceId, { postId: scope.postId })).filter((r) => r.included && r.connection_id !== null);
  return rows.length ? describeStates(rows) : original;
}

async function moveInTransaction(client: PoolClient, boss: Awaited<ReturnType<typeof getQueueSender>>, input: MoveInput, when: ScheduledWhen | null): Promise<MoveResult> {
  const ws = input.workspaceId;
  const scope = input.scope;

  // ---- 1. which post, and lock it ----
  let postId: string;
  if (scope.kind === "post") {
    postId = scope.postId;
  } else {
    const v = await client.query("select post_id from post_variants where id = $1 and workspace_id = $2", [scope.variantId, ws]);
    if (v.rowCount === 0) return fail("not_found", "That post does not exist.");
    postId = v.rows[0].post_id as string;
  }
  const post = await client.query("select id, revision, body from posts where id = $1 and workspace_id = $2 for update", [postId, ws]);
  if (post.rowCount === 0) return fail("not_found", "That post does not exist.");
  const main = post.rows[0].body as string;

  // ---- 2. the screen was drawn from this revision ----
  if (post.rows[0].revision !== input.seen.revision) {
    return fail("text_changed", "This post was changed somewhere else since you opened it, so nothing was scheduled. Reload it and check the text.");
  }

  // ---- 3. the schedule set, from the database ----
  const all = await readRows(client, ws, { postId });
  const candidates = all.filter((r) => r.included && r.connection_id !== null);
  const allowed = FROM_STATES[scope.kind] as readonly string[];
  let set: Row[];
  if (scope.kind === "post") {
    set = candidates.filter((r) => r.status === "draft");
  } else {
    const one = all.find((r) => r.id === scope.variantId);
    if (!one) return fail("not_found", "That post does not exist.");
    if (!allowed.includes(one.status)) return explainRefusal(one.status, "reschedule", one.platform ?? undefined, stuck(one));
    set = [one];
  }

  // ---- 4. nothing to move ----
  if (set.length === 0) {
    if (candidates.length === 0) {
      return fail("nothing_to_schedule", "Nothing to schedule: Bluesky is not connected or is switched off, and Spectravo cannot post to X, LinkedIn or Threads yet. Connect Bluesky or switch it on, then try again.");
    }
    return describeStates(candidates);
  }

  // ---- 5. every tab needs a working account ----
  const dead = set.filter((r) => r.conn_status !== "active");
  if (dead.length) {
    const platforms = dead.map((r) => r.platform).filter((p): p is PlatformId => isPlatformId(p));
    return fail("connection_inactive", `Reconnect ${names(dead.map((r) => r.platform ?? ""))} first. Nothing was scheduled.`, { platforms });
  }

  // ---- 6. the text on screen is the text that goes ----
  let newBody: string | null = null; // set only when the user chose "use main text"
  let newLinked: boolean | null = null; // set only when the user chose "keep this text"
  for (const r of set) {
    const shown = input.seen.texts[r.id];
    // Compare ignoring CR/LF differences only: a browser sends line breaks as CRLF, the database holds LF, and
    // prepareText turns both into the same posted text. Everything else must match exactly.
    if (typeof shown !== "string" || normalizeNewlines(shown) !== normalizeNewlines(r.body)) {
      return fail("text_changed", `The text of the ${label(r.platform)} tab is not what you saw, so nothing was scheduled. Reload it and check the text.`, {
        platforms: isPlatformId(r.platform) ? [r.platform] : [],
      });
    }
  }
  if (scope.kind === "variant") {
    const r = set[0];
    if (r.linked && r.body !== main) {
      if (input.choice === undefined) {
        const platform = isPlatformId(r.platform) ? r.platform : undefined;
        return fail(
          "text_differs",
          `The ${label(r.platform)} tab would post OLD text: it follows the main text, but the main text has changed since. Use the main text, or keep this tab's text.`,
          { platforms: platform ? [platform] : [], differs: platform ? { variantId: r.id, platform, tabText: r.body, mainText: main } : undefined },
        );
      }
      if (input.choice === "use_main") {
        if (typeof input.seen.mainText !== "string" || normalizeNewlines(input.seen.mainText) !== normalizeNewlines(main)) {
          return fail("text_changed", "The main text is not what you saw, so nothing was scheduled. Reload it and check the text.");
        }
        newBody = main;
      } else {
        newLinked = false; // keep: this tab now has its own text, for good
      }
    } else if (input.choice === "use_main" && r.body !== main) {
      // An unlinked tab: "use main" would overwrite its own text. Only the explicit re-link flow does that.
      return fail("bad_request", "That request was not valid. Reload the page and try again.");
    }
  }

  // ---- 7. the platform rules, on exactly the text that will be posted ----
  for (const r of set) {
    const platform = r.platform;
    if (!isPlatformId(platform)) continue;
    const text = prepareText(r.id === set[0].id && newBody !== null ? newBody : r.body);
    const verdict = checkText(platform, text);
    if (!verdict.ok) {
      const empty = verdict.problems.some((p) => p.code === "empty");
      const detail = verdict.problems.filter((p) => p.severity === "error").map((p) => p.message).join(" ");
      return fail(
        empty ? "empty" : "over_limit",
        empty ? `The ${label(platform)} tab is empty. Nothing was scheduled.` : `${label(platform)}: ${detail} Nothing was scheduled.`,
        { platforms: [platform], offerFitEach: r.linked },
      );
    }
  }

  // ---- 8. the compare-and-set ----
  if (input.testHooks?.beforeCas) await input.testHooks.beforeCas(client);
  const ids = set.map((r) => r.id);
  const bodyChanges = newBody !== null;
  const cas = await client.query(
    `update post_variants v
        set status = 'scheduled',
            scheduled_at = coalesce($4::timestamptz, now()),
            scheduled_timezone = coalesce($5, v.scheduled_timezone),
            retry_at = null,
            attempts_at_schedule = coalesce((select max(attempt_number) from publish_attempts where post_variant_id = v.id), 0),
            body = coalesce($7::text, v.body),
            linked = coalesce($8::boolean, v.linked),
            updated_at = now()
      where v.id = any($1::uuid[]) and v.workspace_id = $2 and v.status = any($3::text[])
        and ($6::boolean = false or not ${FROZEN_SQL})
      returning v.id`,
    [ids, ws, allowed, when?.utc ?? null, when?.timeZone ?? null, bodyChanges, newBody, newLinked],
  );
  if (cas.rowCount !== set.length) {
    if (bodyChanges) {
      // The only extra thing the compare-and-set checks is the frozen rule: say that, not a vague "changed".
      const still = await client.query(`select v.id from post_variants v where v.id = any($1::uuid[]) and v.workspace_id = $2 and v.status = any($3::text[]) and ${FROZEN_SQL}`, [ids, ws, allowed]);
      if ((still.rowCount ?? 0) > 0) {
        return fail("frozen", "This text can no longer be changed: an attempt to send it may already be live. Copy it into a new post instead.", {
          platforms: set.map((r) => r.platform).filter((p): p is PlatformId => isPlatformId(p)),
        });
      }
    }
    return fail("state_changed", "Nothing was scheduled because the post changed meanwhile.");
  }

  // ---- 9. one job per moved tab, same transaction ----
  for (const id of ids) {
    const data: PublishJobData = { variantId: id };
    const jobId = await sendInTransaction(boss, client, PUBLISH_QUEUE, data, when ? { startAfter: when.utc } : {});
    if (!jobId) throw new Error("the queue did not accept the publish job");
  }

  return {
    ok: true,
    postId,
    moved: set.map((r) => ({ variantId: r.id, platform: r.platform as PlatformId })),
    when,
  };
}
