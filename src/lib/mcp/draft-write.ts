// The guarded write path of the AI tools (S-297 B1; work/builder/mcp-design.md 1.3, 4.2). The ONLY code that writes a post for an AI client.
//
// Why this is not `saveDraft()` (design 1.1, 1.3): `saveDraft` rewrites `posts.body` of a post whose tabs are no longer drafts, lets a retry with a known client
// request id "continue", and opens its own transaction. An AI must never be able to touch what the owner has seen, edited, scheduled or sent. So:
//   * ONE transaction per call, made by run-call.ts, which has already locked the token's row and counted the caps. Every function here takes that transaction
//     (`tx`) and never opens, commits or rolls back one: a throw anywhere undoes the draft, its "made by AI" row and the call-log row together (T3).
//   * The client request id is DERIVED from the token's id and the AI's `request_id` (a hash with the version bits of a UUID): an AI request can never name a
//     composer draft, whose ids are random browser UUIDs.
//   * `create`: a repeated request id is a REPLAY (nothing written, the stored draft answered) only when it is this token's AI draft, `posts.revision` still equals
//     `post_ai_meta.ai_revision` (the owner has not saved since), every tab is still a draft and the content is the same. In every other case it is REFUSED. No
//     branch of the create code ever calls an update.
//   * `update` / `discard`: the post row is locked (the same lock `moveToScheduled` takes first), then ONE statement carries the four conditions of 4.2 (revision
//     the AI saw; an AI draft of this workspace; revision = ai_revision; no tab other than `draft`). A refusal is decided by the statement itself; the read that follows
//     only chooses the sentence.
//   * This file never writes `post_variants.status`, never touches the queue, never calls `moveToScheduled`, a provider or `fetch` (a boundary test walks the imports).
import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { createTabRows, readSnapshot, sameContent, writeTabRows, type DraftSnapshot } from "@/lib/drafts";
import type { PreparedCreateItem, PreparedUpdate } from "@/lib/mcp/prepare";
import type { VerifiedToken } from "@/lib/mcp/tokens";

type WriteToken = Pick<VerifiedToken, "id" | "workspaceId" | "userId">;

export const MSG_ID_USED = "This request_id was already used for a different draft, so nothing was changed. Use a new request_id.";
export const MSG_SENT = "That draft was already scheduled or sent in Spectravo, so nothing was changed.";
export const MSG_TOUCHED = "The owner has edited this draft in Spectravo since you wrote it, so it cannot be changed from here. Nothing was changed. Make a new draft instead.";
export const MSG_NOT_AI = "This post was not made through Spectravo's AI access, so it cannot be changed from here. Nothing was changed.";
export const MSG_GONE = "That draft does not exist (it may have been discarded). Nothing was changed.";
export const MSG_ATTEMPTED = "This post was scheduled or sent at some point, so it cannot be discarded from here. Nothing was changed.";
export const msgStale = (revision: number): string => `This draft is now at revision ${revision}, not the revision you sent. Nothing was changed. Send base_revision ${revision} if you still want the change.`;
export const MSG_REFUSED = "That draft could not be changed. Nothing was changed.";

/** A UUID (version 4 bits set) from the first 16 bytes of SHA-256(token id + ":" + request id): the same token and request id always give the same value, another token never does. */
export function deriveRequestId(tokenId: string, requestId: string): string {
  const b = Buffer.from(createHash("sha256").update(`${tokenId}:${requestId.toLowerCase()}`).digest().subarray(0, 16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// ---- create -------------------------------------------------------------------------------------------------------------------------------------------

export type CreateOutcome =
  | { kind: "created" | "replayed"; index: number; postId: string; revision: number }
  | { kind: "refused"; index: number; message: string };

type OkItem = Extract<PreparedCreateItem, { ok: true }>;

export async function createDraftsTx(tx: PoolClient, token: WriteToken, items: readonly OkItem[]): Promise<CreateOutcome[]> {
  const out: CreateOutcome[] = [];
  for (const item of items) {
    const requestId = item.requestId ? deriveRequestId(token.id, item.requestId) : randomUUID();
    const ins = await tx.query(
      `insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, $3, $4)
       on conflict (workspace_id, client_request_id) do nothing returning id, revision`,
      [token.workspaceId, token.userId, requestId, item.normalised.main],
    );
    if (ins.rows.length === 1) {
      const postId = ins.rows[0].id as string;
      const revision = ins.rows[0].revision as number;
      // all four tabs are named in `normalised`, so no platform defaults to included (drafts.ts createTabRows)
      await createTabRows(tx, token.workspaceId, postId, item.normalised);
      await tx.query(
        `insert into post_ai_meta (post_id, workspace_id, token_id, client_name, suggested_at, suggested_timezone, note, ai_revision) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [postId, token.workspaceId, token.id, item.clientName, item.suggestedAt, item.suggestedTimezone, item.note, revision],
      );
      out.push({ kind: "created", index: item.index, postId, revision });
      continue;
    }
    // The id was used before. Lock that post and decide: replay, or refuse. Never rewrite.
    const prior = await tx.query(
      `select p.id, p.revision, m.ai_revision from posts p
         join post_ai_meta m on m.workspace_id = p.workspace_id and m.post_id = p.id
        where p.workspace_id = $1 and p.client_request_id = $2 and m.token_id = $3 for update of p`,
      [token.workspaceId, requestId, token.id],
    );
    if (prior.rows.length === 0) {
      out.push({ kind: "refused", index: item.index, message: MSG_ID_USED });
      continue;
    }
    const postId = prior.rows[0].id as string;
    const snap = await readSnapshot(tx, token.workspaceId, { postId });
    if (!snap) {
      out.push({ kind: "refused", index: item.index, message: MSG_ID_USED });
    } else if (snap.tabs.some((t) => t.status !== "draft")) {
      out.push({ kind: "refused", index: item.index, message: MSG_SENT });
    } else if (prior.rows[0].revision !== prior.rows[0].ai_revision || !sameContent(snap, item.normalised)) {
      out.push({ kind: "refused", index: item.index, message: MSG_ID_USED });
    } else {
      out.push({ kind: "replayed", index: item.index, postId, revision: snap.revision });
    }
  }
  return out;
}

// ---- update / discard ---------------------------------------------------------------------------------------------------------------------------------

type Why = { reason: "gone" } | { reason: "not_ai" } | { reason: "sent" } | { reason: "attempted" } | { reason: "touched" } | { reason: "stale"; revision: number } | { reason: "other" };

/** Lock the post row first (the lock `moveToScheduled` takes first), so the statement after it and a Schedule press on the same post are serialised. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function lockPost(tx: PoolClient, workspaceId: string, postId: string): Promise<boolean> {
  if (!UUID.test(postId)) return false; // a typed id that is no uuid is "no such draft", never a database error that would undo the whole call
  const r = await tx.query("select id from posts where id = $1 and workspace_id = $2 for update", [postId, workspaceId]);
  return r.rows.length === 1;
}

/** Only called after a guarded statement matched nothing: reads the post (still locked by this transaction) to choose the sentence. It decides NOTHING. */
async function whyNot(tx: PoolClient, workspaceId: string, postId: string, baseRevision: number): Promise<Why> {
  const r = await tx.query(
    `select p.revision, m.ai_revision, (m.post_id is not null) as ai,
            exists (select 1 from post_variants v where v.workspace_id = p.workspace_id and v.post_id = p.id and v.status <> 'draft') as sent,
            exists (select 1 from post_variants v join publish_attempts a on a.workspace_id = v.workspace_id and a.post_variant_id = v.id
                     where v.workspace_id = p.workspace_id and v.post_id = p.id) as attempted
       from posts p left join post_ai_meta m on m.workspace_id = p.workspace_id and m.post_id = p.id
      where p.id = $1 and p.workspace_id = $2`,
    [postId, workspaceId],
  );
  if (r.rows.length === 0) return { reason: "gone" };
  const x = r.rows[0] as { revision: number; ai_revision: number | null; ai: boolean; sent: boolean; attempted: boolean };
  if (!x.ai) return { reason: "not_ai" };
  if (x.sent) return { reason: "sent" };
  if (x.attempted) return { reason: "attempted" };
  if (x.revision !== x.ai_revision) return { reason: "touched" };
  if (x.revision !== baseRevision) return { reason: "stale", revision: x.revision };
  return { reason: "other" };
}

export const sentenceFor = (w: Why): string => {
  switch (w.reason) {
    case "gone": return MSG_GONE;
    case "not_ai": return MSG_NOT_AI;
    case "sent": return MSG_SENT;
    case "attempted": return MSG_ATTEMPTED;
    case "touched": return MSG_TOUCHED;
    case "stale": return msgStale(w.revision);
    case "other": return MSG_REFUSED;
  }
};

export type UpdateOutcome =
  | { kind: "updated" | "replayed"; revision: number }
  | { kind: "refused"; message: string; why: Why["reason"]; current?: DraftSnapshot };

type ReadyUpdate = Extract<PreparedUpdate, { skip: false }>;

export async function updateDraftTx(tx: PoolClient, token: WriteToken, postId: string, baseRevision: number, prepared: ReadyUpdate | null): Promise<UpdateOutcome> {
  if (!(await lockPost(tx, token.workspaceId, postId))) return { kind: "refused", message: MSG_GONE, why: "gone" };
  if (prepared === null) {
    const w = await whyNot(tx, token.workspaceId, postId, baseRevision);
    // the rules step skipped this post because it is not an untouched AI draft; if it is one after all (a race), nothing was prepared for it: refuse, write nothing
    return { kind: "refused", message: sentenceFor(w), why: w.reason };
  }
  const upd = await tx.query(
    `update posts p set body = $3, revision = p.revision + 1, updated_at = now()
      where p.id = $1 and p.workspace_id = $2
        and p.revision = $4
        and exists (select 1 from post_ai_meta m where m.post_id = p.id and m.workspace_id = p.workspace_id and m.ai_revision = p.revision)
        and not exists (select 1 from post_variants v where v.workspace_id = p.workspace_id and v.post_id = p.id and v.status <> 'draft')
      returning revision`,
    [postId, token.workspaceId, prepared.normalised.main, baseRevision],
  );
  if (upd.rows.length === 0) {
    const w = await whyNot(tx, token.workspaceId, postId, baseRevision);
    if (w.reason === "stale") {
      // A retry whose answer was lost: the draft already IS what this call asks for (an untouched AI draft, every tab a draft). Say so; write nothing.
      const snap = await readSnapshot(tx, token.workspaceId, { postId });
      if (snap && sameContent(snap, prepared.normalised)) return { kind: "replayed", revision: snap.revision };
      return { kind: "refused", message: sentenceFor(w), why: "stale", current: snap ?? undefined };
    }
    return { kind: "refused", message: sentenceFor(w), why: w.reason };
  }
  const revision = upd.rows[0].revision as number;
  await writeTabRows(tx, token.workspaceId, postId, prepared.normalised);
  await tx.query(
    `update post_ai_meta set ai_revision = $3,
            note = case when $4::boolean then $5 else note end,
            suggested_at = case when $6::boolean then $7::timestamptz else suggested_at end,
            suggested_timezone = case when $6::boolean then $8 else suggested_timezone end,
            client_name = coalesce($9, client_name)
      where post_id = $1 and workspace_id = $2`,
    [
      postId,
      token.workspaceId,
      revision,
      prepared.note !== undefined,
      prepared.note ?? null,
      prepared.suggested !== undefined,
      prepared.suggested?.at ?? null,
      prepared.suggested?.timezone ?? null,
      prepared.clientName,
    ],
  );
  return { kind: "updated", revision };
}

export type DiscardOutcome = { kind: "discarded" } | { kind: "refused"; message: string; why: Why["reason"] };

/** One guarded DELETE: the three conditions of 4.2 plus every refusal `discardDraft()` has (no tab other than draft, no publish attempt). */
export async function discardDraftTx(tx: PoolClient, token: WriteToken, postId: string, baseRevision: number): Promise<DiscardOutcome> {
  if (!(await lockPost(tx, token.workspaceId, postId))) return { kind: "refused", message: MSG_GONE, why: "gone" };
  const del = await tx.query(
    `delete from posts p
      where p.id = $1 and p.workspace_id = $2
        and p.revision = $3
        and exists (select 1 from post_ai_meta m where m.post_id = p.id and m.workspace_id = p.workspace_id and m.ai_revision = p.revision)
        and not exists (
          select 1 from post_variants v
           where v.workspace_id = p.workspace_id and v.post_id = p.id
             and (v.status <> 'draft'
                  or exists (select 1 from publish_attempts a where a.workspace_id = v.workspace_id and a.post_variant_id = v.id)))
      returning p.id`,
    [postId, token.workspaceId, baseRevision],
  );
  if (del.rows.length === 1) return { kind: "discarded" };
  const w = await whyNot(tx, token.workspaceId, postId, baseRevision);
  return { kind: "refused", message: sentenceFor(w), why: w.reason };
}
