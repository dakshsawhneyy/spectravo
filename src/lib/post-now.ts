// "Post now": what happens when the user presses the button.
//
// ONE database transaction does all of this, so either everything exists or nothing does:
//   1. insert the post (the idea),                  keyed by client_request_id
//   2. insert one variant for the Bluesky connection, status 'scheduled', due now
//   3. put the publish job in the queue            (pg-boss, same transaction, review A5)
// A crash between any two of these cannot leave a "scheduled" variant without a job,
// or a job without a variant. The worker (src/worker/jobs/publish.ts) does the rest.
import { getPool } from "@/lib/db";
import { PUBLISH_QUEUE, getQueueSender, sendInTransaction, type PublishJobData } from "@/lib/queue";
import { check as checkBluesky } from "@/platforms/rules/bluesky";
import { prepareText } from "@/platforms/rules/common";

export type PostNowResult =
  | { ok: true; postId: string; duplicate: boolean }
  | { ok: false; code: "empty" | "too_long" | "no_connection" | "connection_inactive" | "is_draft"; message: string };

/** Shown when this old one-button path is pointed at a post that autosave created as a draft. */
export const DRAFT_REFUSAL = "That post is a saved draft, not a sent or scheduled post. Nothing was posted. Open the draft to schedule it.";

/**
 * The same text rules for "Post now" and "Schedule", and the SAME ones the composer counter and the
 * Bluesky provider use (rules/bluesky.check: 300 graphemes AND 3,000 UTF-8 bytes), on the SAME
 * normalised text (prepareText: LF line endings, trimmed). One normalisation, one check (S-051 R1/R2).
 */
export function checkText(raw: string): { ok: true; text: string } | { ok: false; code: "empty" | "too_long"; message: string } {
  const text = prepareText(raw);
  const verdict = checkBluesky(text);
  if (verdict.ok) return { ok: true, text };
  if (verdict.problems.some((p) => p.code === "empty")) return { ok: false, code: "empty", message: "Write something first." };
  return { ok: false, code: "too_long", message: verdict.problems.map((p) => p.message).join(" ") };
}

export async function postNow(input: {
  workspaceId: string;
  userId: string;
  connectionId: string;
  clientRequestId: string;
  text: string;
}): Promise<PostNowResult> {
  const checked = checkText(input.text);
  if (!checked.ok) return checked;
  const text = checked.text;
  const boss = await getQueueSender();
  const client = await getPool().connect();
  try {
    await client.query("begin");

    const conn = await client.query(
      "select status from connections where id = $1 and workspace_id = $2",
      [input.connectionId, input.workspaceId],
    );
    if (conn.rowCount === 0) {
      await client.query("rollback");
      return { ok: false, code: "no_connection", message: "Connect Bluesky first." };
    }
    if (conn.rows[0].status !== "active") {
      await client.query("rollback");
      return {
        ok: false,
        code: "connection_inactive",
        message: "The Bluesky connection needs to be reconnected before posting.",
      };
    }

    // Double click / two tabs / retried request: the unique index on
    // (workspace_id, client_request_id) lets only the first insert through.
    const post = await client.query(
      `insert into posts (workspace_id, user_id, client_request_id, body)
       values ($1, $2, $3, $4)
       on conflict (workspace_id, client_request_id) do nothing
       returning id`,
      [input.workspaceId, input.userId, input.clientRequestId, text],
    );
    if (post.rowCount === 0) {
      await client.query("rollback");
      // Same connection, not a second one from the pool (a second one starves the pool under a stampede).
      const existing = await client.query(
        `select p.id,
                exists(select 1 from post_variants v where v.workspace_id = p.workspace_id and v.post_id = p.id and v.status = 'draft') as is_draft
           from posts p
          where p.workspace_id = $1 and p.client_request_id = $2`,
        [input.workspaceId, input.clientRequestId],
      );
      // M4 (design 1b, F3): autosave creates a post under this same client_request_id. Answering
      // "ok, duplicate" here would enqueue nothing and tell the user it was posted: a silent no-post.
      // Until the one all-or-nothing scheduling function replaces this path (S3a), refuse instead.
      if (existing.rows[0].is_draft) return { ok: false, code: "is_draft", message: DRAFT_REFUSAL };
      return { ok: true, postId: existing.rows[0].id as string, duplicate: true };
    }
    const postId = post.rows[0].id as string;

    const variant = await client.query(
      `insert into post_variants
         (workspace_id, post_id, connection_id, body, status, scheduled_at)
       values ($1, $2, $3, $4, 'scheduled', now())
       returning id`,
      [input.workspaceId, postId, input.connectionId, text],
    );
    const variantId = variant.rows[0].id as string;

    const data: PublishJobData = { variantId };
    const jobId = await sendInTransaction(boss, client, PUBLISH_QUEUE, data);
    if (!jobId) throw new Error("the queue did not accept the publish job");

    await client.query("commit");
    return { ok: true, postId, duplicate: false };
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
