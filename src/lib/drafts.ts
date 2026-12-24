// Drafts and autosave, server side (M4 slice S2; work/builder/m4-design.md sections 1a, 1b, 1d).
//
// The idea in one paragraph: a DRAFT IS A POST whose tabs are all 'draft'. There is no separate drafts
// table (that would be two copies of the text and a "promote" step that can half-fail). Autosave writes
// the main text on `posts` and one row per platform tab on `post_variants`, all in ONE transaction.
//
//   * Rows are created ONCE, on the first save that has text, for all four platforms. A platform with no
//     connected account gets a row too (connection_id NULL, pending_platform = 'x'), so what the user typed
//     for it is saved. Later saves UPDATE those rows in place: their ids never change. (A delete+insert
//     would wipe variant_suggestions, which cascades from the tab, on every keystroke-save.)
//   * posts.revision is the lock. The browser sends the revision it started from; the save is
//     `UPDATE posts ... WHERE id = $1 AND revision = $2` and makes it revision + 1. A second browser tab
//     that is behind matches 0 rows and is REFUSED, with the server's copy, instead of overwriting.
//     Never last-write-wins, never an automatic merge. Two parallel saves from the same revision: one wins.
//   * A "linked" tab follows the main text: its body is a server-written copy of main (the worker and the
//     publish path only ever read variant.body, so they stay untouched). Only DRAFT tabs are written here;
//     a tab that is already scheduled/sent is never touched by autosave.
//   * No row exists until there is text. The first save uses posts.client_request_id (made up by the
//     browser when the composer opens), so a retried request cannot create two posts.
//   * Every field is capped at FIELD_MAX_CHARS.
//
// Nothing in here schedules or publishes anything. (Scheduling is slice S3a.)
import type { PoolClient } from "pg";
import { getPool } from "@/lib/db";
import { isTransientDbError } from "@/lib/db-retry";
import { isStuckUnknown } from "@/lib/human-only";
import { PLATFORM_IDS, isPlatformId, normalizeNewlines, type PlatformId } from "@/platforms/rules";

export const FIELD_MAX_CHARS = 20_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---- shapes --------------------------------------------------------------------------------------

/** What the browser says about one tab. `body` is required when the tab is NOT linked, and ignored (must equal main) when it is. */
export type DraftTabInput = { platform: PlatformId; linked: boolean; included: boolean; body?: string };

export type SaveDraftInput = {
  workspaceId: string;
  userId: string;
  /** Made up by the browser when the composer opens; names this draft for its whole life. */
  clientRequestId: string;
  /** The revision this browser last saw, or null if it has never saved this draft. */
  baseRevision: number | null;
  main: string;
  tabs: DraftTabInput[];
};

export type DraftTab = {
  id: string;
  platform: PlatformId;
  status: string;
  linked: boolean;
  included: boolean;
  body: string;
  /** false = no connected account for this platform yet ("copy only"). */
  connected: boolean;
  threadPosition: number;
  /** M5a A5: set (only when true) for a tab that is `publishing` with an `unknown` newest attempt on a platform nobody can look up: the composer's chip says "Not sure yet", not "Sending now". */
  unsure?: boolean;
};

export type DraftSnapshot = {
  postId: string;
  clientRequestId: string;
  revision: number;
  updatedAt: Date;
  main: string;
  tabs: DraftTab[];
};

export type SaveDraftResult =
  | { ok: true; saved: true; /** true = the server already had exactly this; nothing was written. */ unchanged: boolean; draft: DraftSnapshot }
  | { ok: true; saved: false; reason: "empty" }
  | { ok: false; code: "conflict"; message: string; server: DraftSnapshot }
  | { ok: false; code: "invalid" | "too_long" | "not_found" | "unavailable"; message: string };

// ---- reading -------------------------------------------------------------------------------------

type Queryable = Pick<PoolClient, "query">;

export async function readSnapshot(db: Queryable, workspaceId: string, by: { postId: string } | { clientRequestId: string }): Promise<DraftSnapshot | null> {
  const post = await db.query(
    "postId" in by
      ? "select id, client_request_id, revision, updated_at, body from posts where workspace_id = $1 and id = $2"
      : "select id, client_request_id, revision, updated_at, body from posts where workspace_id = $1 and client_request_id = $2",
    [workspaceId, "postId" in by ? by.postId : by.clientRequestId],
  );
  if (post.rowCount === 0) return null;
  const p = post.rows[0] as { id: string; client_request_id: string; revision: number; updated_at: Date; body: string };
  const tabs = await db.query(
    `select v.id, v.status, v.linked, v.included, v.body, v.thread_position,
            coalesce(c.platform, v.pending_platform) as platform,
            (v.connection_id is not null) as connected,
            (v.status = 'publishing' and (select a.status from publish_attempts a where a.post_variant_id = v.id order by a.attempt_number desc limit 1) = 'unknown') as attempt_unknown
       from post_variants v
       left join connections c on c.workspace_id = v.workspace_id and c.id = v.connection_id
      where v.workspace_id = $1 and v.post_id = $2`,
    [workspaceId, p.id],
  );
  const order = (id: string) => PLATFORM_IDS.indexOf(id as PlatformId);
  const list: DraftTab[] = tabs.rows
    .filter((r) => isPlatformId(r.platform))
    .map((r) => ({
      id: r.id as string,
      platform: r.platform as PlatformId,
      status: r.status as string,
      linked: r.linked as boolean,
      included: r.included as boolean,
      body: r.body as string,
      connected: r.connected as boolean,
      threadPosition: r.thread_position as number,
      ...(r.attempt_unknown === true && isStuckUnknown(r.platform as string, "unknown") ? { unsure: true } : {}),
    }))
    .sort((a, b) => order(a.platform) - order(b.platform) || a.threadPosition - b.threadPosition);
  return { postId: p.id, clientRequestId: p.client_request_id, revision: p.revision, updatedAt: p.updated_at, main: p.body, tabs: list };
}

export async function getDraft(workspaceId: string, by: { postId: string } | { clientRequestId: string }): Promise<DraftSnapshot | null> {
  const key = "postId" in by ? by.postId : by.clientRequestId;
  if (!UUID.test(key)) return null;
  return readSnapshot(getPool(), workspaceId, by);
}

export type DraftListItem = { postId: string; clientRequestId: string; revision: number; updatedAt: Date; preview: string };

/** Posts whose tabs are ALL drafts, most recently edited first (uses posts_workspace_updated_idx). */
export async function listDrafts(workspaceId: string, limit = 50): Promise<DraftListItem[]> {
  const r = await getPool().query(
    `select p.id, p.client_request_id, p.revision, p.updated_at, left(p.body, 200) as preview
       from posts p
      where p.workspace_id = $1
        and exists (select 1 from post_variants v where v.workspace_id = p.workspace_id and v.post_id = p.id)
        and not exists (select 1 from post_variants v where v.workspace_id = p.workspace_id and v.post_id = p.id and v.status <> 'draft')
      order by p.updated_at desc, p.id
      limit $2`,
    [workspaceId, Math.max(1, Math.min(200, Math.floor(limit)))],
  );
  return r.rows.map((x) => ({ postId: x.id, clientRequestId: x.client_request_id, revision: x.revision, updatedAt: x.updated_at, preview: x.preview }));
}

// ---- validation ----------------------------------------------------------------------------------

export type Normalised = { main: string; tabs: Array<{ platform: PlatformId; linked: boolean; included: boolean; body: string }> };

function validate(input: SaveDraftInput): { ok: true; value: Normalised } | { ok: false; code: "invalid" | "too_long"; message: string } {
  const invalid = (message: string) => ({ ok: false as const, code: "invalid" as const, message });
  if (!UUID.test(String(input.clientRequestId))) return invalid("The draft id is not valid.");
  if (input.baseRevision !== null && !(Number.isInteger(input.baseRevision) && input.baseRevision >= 1)) return invalid("The revision is not valid.");
  if (typeof input.main !== "string") return invalid("The main text is missing.");
  if (!Array.isArray(input.tabs) || input.tabs.length > PLATFORM_IDS.length) return invalid("Too many tabs.");

  const tooLong = (what: string) => ({
    ok: false as const,
    code: "too_long" as const,
    message: `${what} is longer than ${FIELD_MAX_CHARS.toLocaleString("en-US")} characters, so it was not saved. Shorten it.`,
  });
  if (input.main.length > FIELD_MAX_CHARS) return tooLong("The main text");
  if (input.main.includes("\u0000")) return invalid("The text contains a character that cannot be saved.");
  const main = normalizeNewlines(input.main);

  const seen = new Set<string>();
  const tabs: Normalised["tabs"] = [];
  for (const t of input.tabs) {
    if (!t || !isPlatformId(t.platform)) return invalid("Unknown platform.");
    if (seen.has(t.platform)) return invalid("The same platform appears twice.");
    seen.add(t.platform);
    if (typeof t.linked !== "boolean" || typeof t.included !== "boolean") return invalid("A tab setting is missing.");
    if (t.body !== undefined && typeof t.body !== "string") return invalid("A tab text is not text.");
    if ((t.body?.length ?? 0) > FIELD_MAX_CHARS) return tooLong(`The ${t.platform} tab`);
    if (t.body?.includes("\u0000")) return invalid("The text contains a character that cannot be saved.");
    const body = t.body === undefined ? undefined : normalizeNewlines(t.body);
    if (t.linked) {
      // A linked tab has no text of its own. Refuse loudly instead of silently dropping text the user typed.
      if (body !== undefined && body !== main) return invalid(`The ${t.platform} tab has its own text but is marked as following the main text. Unlink it first.`);
      tabs.push({ platform: t.platform, linked: true, included: t.included, body: main });
    } else {
      if (body === undefined) return invalid(`The ${t.platform} tab has no text.`);
      tabs.push({ platform: t.platform, linked: false, included: t.included, body });
    }
  }
  return { ok: true, value: { main, tabs } };
}

export { validate as normaliseDraftInput };

function hasText(n: Normalised): boolean {
  return n.main.trim() !== "" || n.tabs.some((t) => !t.linked && t.body.trim() !== "");
}

/** Is what the server holds already exactly what this request would write? (Draft tabs the request mentions only.) */
export function sameContent(server: DraftSnapshot, n: Normalised): boolean {
  if (server.main !== n.main) return false;
  for (const t of n.tabs) {
    const row = server.tabs.find((r) => r.platform === t.platform && r.threadPosition === 0);
    if (!row || row.status !== "draft") continue; // autosave never writes those, so they cannot differ
    if (row.linked !== t.linked || row.included !== t.included || row.body !== t.body) return false;
  }
  // Tabs the request does not mention: a linked draft tab must follow main.
  for (const row of server.tabs) {
    if (row.status === "draft" && row.threadPosition === 0 && row.linked && row.body !== n.main) return false;
  }
  return true;
}

// ---- saving --------------------------------------------------------------------------------------

const MSG_CONFLICT = "This draft was changed somewhere else (another tab or device). Your version was not saved.";
const MSG_UNAVAILABLE = "Not saved. The database did not answer. Your text is still here; Spectravo will try again.";

export async function saveDraft(input: SaveDraftInput): Promise<SaveDraftResult> {
  const v = validate(input);
  if (!v.ok) return v;
  const n = v.value;
  const pool = getPool();
  const client = await pool.connect();
  // A checked-out client has NO error listener (pg-pool removes its own while the client is in use). If
  // Postgres drops the connection mid-save, pg then emits 'error' on the client: unhandled, that kills the
  // whole Node process. The failed query already reports the problem to us, so this only has to exist.
  const onClientError = (e: Error) => console.error("drafts: database connection error:", e.message);
  client.on("error", onClientError);
  let broken: unknown = undefined;
  try {
    // The first save of a brand-new draft can lose a race to an identical request: then the post exists,
    // and the second pass takes the "update" road.
    for (let pass = 0; pass < 2; pass++) {
      const r = await saveInTransaction(client, input, n);
      if (r !== "retry") return r;
    }
    throw new Error("saveDraft: the draft kept appearing and disappearing");
  } catch (err) {
    await client.query("rollback").catch(() => {});
    if (isTransientDbError(err)) {
      broken = err; // do not hand a possibly dead connection back to the pool
      return { ok: false, code: "unavailable", message: MSG_UNAVAILABLE };
    }
    throw err;
  } finally {
    client.removeListener("error", onClientError);
    client.release(broken as Error | undefined);
  }
}

async function saveInTransaction(client: PoolClient, input: SaveDraftInput, n: Normalised): Promise<SaveDraftResult | "retry"> {
  const ws = input.workspaceId;
  const existing = await readSnapshot(client, ws, { clientRequestId: input.clientRequestId });

  // ---- first save --------------------------------------------------------------------------------
  if (!existing) {
    if (input.baseRevision !== null) {
      return { ok: false, code: "not_found", message: "This draft no longer exists (it was discarded somewhere else)." };
    }
    if (!hasText(n)) return { ok: true, saved: false, reason: "empty" }; // no text, no row
    await client.query("begin");
    const ins = await client.query(
      `insert into posts (workspace_id, user_id, client_request_id, body)
       values ($1, $2, $3, $4)
       on conflict (workspace_id, client_request_id) do nothing
       returning id`,
      [ws, input.userId, input.clientRequestId, n.main],
    );
    if (ins.rowCount === 0) {
      await client.query("rollback"); // an identical request got there first: go round again as an update
      return "retry";
    }
    const postId = ins.rows[0].id as string;
    await createTabRows(client, ws, postId, n);
    await client.query("commit");
    const draft = (await readSnapshot(client, ws, { postId }))!;
    return { ok: true, saved: true, unchanged: false, draft };
  }

  // ---- later saves -------------------------------------------------------------------------------
  // The very first save can be sent twice (lost answer, retry): a request that has never seen a revision
  // is allowed to continue from revision 1, nothing more.
  const expected = input.baseRevision ?? 1;
  if (sameContent(existing, n)) {
    // Already exactly this (a retry whose answer was lost, or a no-op). Writing again would only burn a revision.
    return { ok: true, saved: true, unchanged: true, draft: existing };
  }
  await client.query("begin");
  const upd = await client.query(
    `update posts set body = $3, revision = revision + 1, updated_at = now()
      where id = $1 and workspace_id = $2 and revision = $4
      returning id`,
    [existing.postId, ws, n.main, expected],
  );
  if (upd.rowCount === 0) {
    await client.query("rollback");
    // Somebody else saved first (or the draft was discarded). Re-read what the server has NOW.
    const server = await readSnapshot(client, ws, { postId: existing.postId });
    if (!server) return { ok: false, code: "not_found", message: "This draft no longer exists (it was discarded somewhere else)." };
    // They saved exactly what we were about to save (parallel identical request): that is success, not a conflict.
    if (sameContent(server, n)) return { ok: true, saved: true, unchanged: true, draft: server };
    return { ok: false, code: "conflict", message: MSG_CONFLICT, server };
  }
  await writeTabRows(client, ws, existing.postId, n);
  await client.query("commit");
  const draft = (await readSnapshot(client, ws, { postId: existing.postId }))!;
  return { ok: true, saved: true, unchanged: false, draft };
}

/** One row per platform, created once. A platform with no connected account gets pending_platform instead. */
export async function createTabRows(client: PoolClient, ws: string, postId: string, n: Normalised, platforms: readonly PlatformId[] = PLATFORM_IDS) {
  // Prefer an active account; otherwise the oldest. (Several accounts per platform are not in the UI yet.)
  const conns = await client.query(
    `select distinct on (platform) id, platform from connections
      where workspace_id = $1 and platform = any($2::text[])
      order by platform, (status = 'active') desc, created_at, id`,
    [ws, [...platforms]],
  );
  const connFor = new Map<string, string>(conns.rows.map((r) => [r.platform as string, r.id as string]));
  for (const platform of platforms) {
    const t = n.tabs.find((x) => x.platform === platform) ?? { platform, linked: true, included: true, body: n.main };
    const connectionId = connFor.get(platform) ?? null;
    await client.query(
      `insert into post_variants (workspace_id, post_id, connection_id, pending_platform, body, linked, included, status, thread_position)
       values ($1, $2, $3, $4, $5, $6, $7, 'draft', 0)
       on conflict do nothing`,
      [ws, postId, connectionId, connectionId ? null : platform, t.body, t.linked, t.included],
    );
  }
}

/** Update the existing draft tabs IN PLACE (ids never change). Tabs that are not drafts are never written. */
export async function writeTabRows(client: PoolClient, ws: string, postId: string, n: Normalised) {
  const rows = await client.query(
    `select v.id, coalesce(c.platform, v.pending_platform) as platform
       from post_variants v
       left join connections c on c.workspace_id = v.workspace_id and c.id = v.connection_id
      where v.workspace_id = $1 and v.post_id = $2 and v.thread_position = 0`,
    [ws, postId],
  );
  const idFor = new Map<string, string>(rows.rows.map((r) => [r.platform as string, r.id as string]));
  // A platform that has no row yet (cannot happen after the first save, but cheap to make true): create it.
  const missing = PLATFORM_IDS.filter((p) => !idFor.has(p));
  if (missing.length) await createTabRows(client, ws, postId, n, missing);

  for (const t of n.tabs) {
    await client.query(
      `update post_variants set body = $3, linked = $4, included = $5, updated_at = now()
        where workspace_id = $1 and id = $2 and status = 'draft'
          and (body is distinct from $3 or linked is distinct from $4 or included is distinct from $5)`,
      [ws, idFor.get(t.platform) ?? null, t.body, t.linked, t.included],
    );
  }
  // Every OTHER draft tab that follows the main text follows it now.
  const mentioned = n.tabs.map((t) => idFor.get(t.platform)).filter((x): x is string => !!x);
  await client.query(
    `update post_variants set body = $3, updated_at = now()
      where workspace_id = $1 and post_id = $2 and status = 'draft' and linked and thread_position = 0
        and body is distinct from $3 and not (id = any($4::uuid[]))`,
    [ws, postId, n.main, mentioned],
  );
}

// ---- discarding ----------------------------------------------------------------------------------

export type DiscardResult =
  | { ok: true }
  | { ok: false; code: "not_found" | "not_discardable" | "conflict" | "invalid"; message: string };

/**
 * Discard = a real delete, but ONLY while nothing was ever scheduled or sent: every tab is still a draft
 * and no tab has any publish attempt (design 1d / Q5). One statement, so a Schedule that wins the race
 * (it locks the same post row) makes the delete match nothing instead of deleting a scheduled post.
 * `revision` (optional) = the revision the user was looking at; another tab's newer save refuses the delete.
 */
export async function discardDraft(input: { workspaceId: string; postId: string; revision?: number }): Promise<DiscardResult> {
  if (!UUID.test(String(input.postId))) return { ok: false, code: "invalid", message: "The draft id is not valid." };
  const r = await getPool().query(
    `delete from posts p
      where p.id = $1 and p.workspace_id = $2
        and ($3::int is null or p.revision = $3::int)
        and not exists (
          select 1 from post_variants v
           where v.workspace_id = p.workspace_id and v.post_id = p.id
             and (v.status <> 'draft'
                  or exists (select 1 from publish_attempts a where a.workspace_id = v.workspace_id and a.post_variant_id = v.id)))
      returning p.id`,
    [input.postId, input.workspaceId, input.revision ?? null],
  );
  if (r.rowCount === 1) return { ok: true };
  // Say why, from the real current state.
  const now = await getPool().query("select revision from posts where id = $1 and workspace_id = $2", [input.postId, input.workspaceId]);
  if (now.rowCount === 0) return { ok: false, code: "not_found", message: "That draft does not exist (it may already be discarded)." };
  if (input.revision !== undefined && now.rows[0].revision !== input.revision) {
    return { ok: false, code: "conflict", message: "This draft was changed somewhere else, so it was not discarded. Reload it first." };
  }
  return { ok: false, code: "not_discardable", message: "This post was scheduled or sent at some point, so it cannot be discarded. Cancel it instead." };
}
