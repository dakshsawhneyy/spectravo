// The "copied" log (M4 S6 / design 7b "Final text", gap D2 from the Skeptic's S-125): when someone copies the text of a platform Spectravo cannot send to
// (yet), a row is written: what was copied, when. It is labelled "copied", never "posted": Spectravo does not know what happened to the text afterwards.
//
// Rules (the same shape as the suggestion log, suggestions.ts):
//   * written only AFTER the browser said the text really went to the clipboard (the screen calls this only then), never per keystroke;
//   * only for a tab that cannot be sent (no account bound: connection_id is null) and is still a draft; a connected or scheduled tab is not logged;
//   * the same text copied again right after is NOT a new row (the log says what was copied, not how often the button was pressed);
//   * at most 20 rows per tab, the oldest go first; one writer per tab at a time (FOR NO KEY UPDATE, the lesson of S-128 F8);
//   * lives in the user's own database, is deleted with the post, and is sent nowhere. Nothing reads it in M4 except tests.
import { getPool } from "@/lib/db";
import { isPlatformId } from "@/platforms/rules";

export const COPY_CAP = 20;
const FIELD_MAX_CHARS = 20_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type CopyResult =
  | { ok: true; recorded: boolean }
  | { ok: false; code: "invalid" | "not_found" | "not_copy_only"; message: string };

export async function recordCopy(input: { workspaceId: string; postId: string; platform: string; text: string }): Promise<CopyResult> {
  const { workspaceId, postId, platform, text } = input;
  if (!UUID.test(String(postId)) || !isPlatformId(platform) || typeof text !== "string" || text.trim().length === 0 || text.length > FIELD_MAX_CHARS) {
    return { ok: false, code: "invalid", message: "That request was not valid." };
  }
  const client = await getPool().connect();
  try {
    await client.query("begin");
    const v = await client.query(
      `select v.id, v.status, v.connection_id
         from post_variants v
         left join connections c on c.workspace_id = v.workspace_id and c.id = v.connection_id
        where v.workspace_id = $1 and v.post_id = $2 and v.thread_position = 0 and coalesce(c.platform, v.pending_platform) = $3
        for no key update of v`,
      [workspaceId, postId, platform],
    );
    if (v.rowCount === 0) {
      await client.query("rollback");
      return { ok: false, code: "not_found", message: "That platform's text was not found." };
    }
    if (v.rows[0].connection_id !== null || v.rows[0].status !== "draft") {
      await client.query("rollback");
      return { ok: false, code: "not_copy_only", message: "That text can be sent from here, so it is not logged as copied." };
    }
    const variantId = v.rows[0].id as string;
    const last = await client.query("select text from variant_copies where post_variant_id = $1 order by copied_at desc, id desc limit 1", [variantId]);
    if (last.rows[0]?.text === text) {
      await client.query("commit");
      return { ok: true, recorded: false };
    }
    const ins = await client.query("insert into variant_copies (workspace_id, post_variant_id, text) values ($1, $2, $3) returning id", [workspaceId, variantId, text]);
    await client.query(
      `delete from variant_copies
        where id in (
          select id from variant_copies
           where post_variant_id = $1 and id <> $2
           order by copied_at, id
           limit greatest(0, (select count(*) from variant_copies where post_variant_id = $1) - $3::int))`,
      [variantId, ins.rows[0].id, COPY_CAP],
    );
    await client.query("commit");
    return { ok: true, recorded: true };
  } catch (e) {
    await client.query("rollback").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
