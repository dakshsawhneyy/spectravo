// "Same everywhere" / "Fit each" (founder addition, 5 Dec 2026; work/builder/m4-design.md section 1c).
//
//   Same everywhere = every included tab follows the main text (all `linked`). The text is posted as it is.
//   Fit each        = today's tabbed behaviour: a tab may have its own text.
//
// It is UI state derived from `linked`; there is no new column. So the server side is small:
//   * textModeOf(tabs)               which mode the draft is in (derived, never stored)
//   * switchToSameEverywhere(...)    Fit each -> Same everywhere. If any tab has its OWN text it ASKS first
//                                    ("3 tabs have their own text. Replace with the main text?") and changes
//                                    nothing until the user confirms. Never silent.
//   Switching the other way (-> Fit each) changes nothing in the database: tabs stay linked until the user
//   edits one (editing a tab unlinks it).
//
// Rules this keeps (all tested):
//   * Only DRAFT tabs are ever touched. A tab that is scheduled / sent keeps its text and its `linked` flag.
//   * Tabs that are left out (`included = false`) are not touched either: switching must not rewrite text
//     the user parked on purpose.
//   * Editing ONE platform's text never changes another platform's text; only a main-text edit moves linked
//     draft tabs (saveDraft in drafts.ts).
//   * In Same everywhere a tab over its limit still blocks, names the platform and offers "Switch to Fit each"
//     (`offerFitEach` on the refusal from moveToScheduled).
import { getPool } from "@/lib/db";
import { isTransientDbError } from "@/lib/db-retry";
import { getDraft, type DraftSnapshot, type DraftTab } from "@/lib/drafts";
import type { PlatformId } from "@/platforms/rules";

export type TextMode = "same" | "fit";

/** A tab "has its own text" when it was unlinked AND really differs from the main text. */
function hasOwnText(t: Pick<DraftTab, "linked" | "body">, main: string): boolean {
  return !t.linked && t.body !== main;
}

/** Same everywhere = no included draft tab has its own text. (Derived, never stored.) */
export function textModeOf(draft: Pick<DraftSnapshot, "main" | "tabs">): TextMode {
  const live = draft.tabs.filter((t) => t.status === "draft" && t.included);
  return live.some((t) => hasOwnText(t, draft.main)) ? "fit" : "same";
}

export type SwitchResult =
  | { ok: true; changed: number; draft: DraftSnapshot }
  | { ok: false; code: "confirm_replace"; message: string; tabs: PlatformId[] }
  | { ok: false; code: "not_found" | "conflict" | "unavailable" | "invalid"; message: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function switchToSameEverywhere(input: {
  workspaceId: string;
  postId: string;
  /** The revision on screen. Another tab's newer save makes this refuse instead of overwriting it. */
  seenRevision: number;
  /** true = "Replace with the main text" was pressed. */
  confirmReplace?: boolean;
}): Promise<SwitchResult> {
  if (!UUID.test(String(input.postId)) || !Number.isInteger(input.seenRevision)) return { ok: false, code: "invalid", message: "That request was not valid. Reload the page and try again." };
  const client = await getPool().connect();
  const onClientError = (e: Error) => console.error("text-mode: database connection error:", e.message);
  client.on("error", onClientError);
  let broken: unknown = undefined;
  try {
    await client.query("begin");
    const post = await client.query("select revision, body from posts where id = $1 and workspace_id = $2 for update", [input.postId, input.workspaceId]);
    if (post.rowCount === 0) {
      await client.query("rollback");
      return { ok: false, code: "not_found", message: "That draft does not exist." };
    }
    if (post.rows[0].revision !== input.seenRevision) {
      await client.query("rollback");
      return { ok: false, code: "conflict", message: "This draft was changed somewhere else, so nothing was replaced. Reload it first." };
    }
    const main = post.rows[0].body as string;
    const tabs = await client.query(
      `select v.id, v.linked, v.body, coalesce(c.platform, v.pending_platform) as platform
         from post_variants v
         left join connections c on c.workspace_id = v.workspace_id and c.id = v.connection_id
        where v.workspace_id = $1 and v.post_id = $2 and v.status = 'draft' and v.included and v.thread_position = 0`,
      [input.workspaceId, input.postId],
    );
    const own = tabs.rows.filter((t) => !t.linked && t.body !== main);
    if (own.length > 0 && !input.confirmReplace) {
      await client.query("rollback");
      const n = own.length;
      return {
        ok: false,
        code: "confirm_replace",
        message: `${n} ${n === 1 ? "tab has its" : "tabs have their"} own text. Replace with the main text?`,
        tabs: own.map((t) => t.platform as PlatformId),
      };
    }
    // Everything that is not already "linked and equal to main" becomes exactly that. Only draft, included tabs.
    const upd = await client.query(
      `update post_variants set linked = true, body = $3, updated_at = now()
        where workspace_id = $1 and post_id = $2 and status = 'draft' and included and thread_position = 0
          and (linked is distinct from true or body is distinct from $3)
        returning id`,
      [input.workspaceId, input.postId, main],
    );
    // A change to what the tabs say is an edit like any other: bump the revision so a second browser tab
    // holding the old text is refused (and shown the server's copy) instead of silently overwriting this.
    if ((upd.rowCount ?? 0) > 0) {
      await client.query("update posts set revision = revision + 1, updated_at = now() where id = $1 and workspace_id = $2", [input.postId, input.workspaceId]);
    }
    await client.query("commit");
    const draft = await getDraft(input.workspaceId, { postId: input.postId });
    if (!draft) return { ok: false, code: "not_found", message: "That draft does not exist." };
    return { ok: true, changed: upd.rowCount ?? 0, draft };
  } catch (err) {
    await client.query("rollback").catch(() => {});
    if (isTransientDbError(err)) {
      broken = err;
      return { ok: false, code: "unavailable", message: "Nothing was changed. The database did not answer. Try again in a moment." };
    }
    throw err;
  } finally {
    client.removeListener("error", onClientError);
    client.release(broken as Error | undefined);
  }
}
