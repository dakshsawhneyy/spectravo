import { updateDraftTx, MSG_GONE } from "@/lib/mcp/draft-write";
import { shapeCard, shapeUpdateResult } from "@/lib/mcp/card";
import { prepareWriteCall } from "@/lib/mcp/prepare";
import { updateDraftInput } from "@/lib/mcp/schemas";
import type { ToolDef, ToolOutput } from "@/lib/mcp/tools/types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const refusedOut = (message: string, why: string, extra: Record<string, unknown> = {}): ToolOutput => ({ text: message, structured: { updated: false, message, reason: why, ...extra }, isError: true, code: "refused" });

// update_draft (design 1.2, 1.3 step 4, 4.2): changes a draft THIS server made and the owner has not touched. The refusal is decided by one guarded statement, not by a read.
export const updateDraft: ToolDef<typeof updateDraftInput> = {
  name: "update_draft",
  title: "Update a draft you made",
  description:
    "Use this when the user asks you to change a draft you created (shorter, different words for one platform, another platform list, a new suggested time). Send the `base_revision` from the answer that created or last updated it. " +
    "It only works while the owner has not opened and saved that draft in Spectravo and nothing in it was scheduled; otherwise it says so and changes nothing, and you should make a new draft instead. " +
    "Don't use it to schedule, publish or edit a post that was not made through this connection.",
  scope: "draft",
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  inputSchema: updateDraftInput,
  async run(args, ctx): Promise<ToolOutput> {
    if (!UUID.test(args.post_id)) return refusedOut(MSG_GONE, "gone");
    let prepared = ctx.prepared?.kind === "update" ? ctx.prepared : null;
    if (!prepared) {
      const again = await prepareWriteCall(ctx.tx, ctx.token, "update_draft", args, ctx.params);
      if (again.kind === "refuse") return refusedOut(again.message, "refused");
      if (again.kind !== "ready" || again.prepared.kind !== "update") return refusedOut("The change could not be read.", "refused");
      prepared = again.prepared;
    }
    if (!prepared.skip && prepared.problem) return refusedOut(prepared.problem, "rules");
    const out = await updateDraftTx(ctx.tx, ctx.token, args.post_id.toLowerCase(), args.base_revision, prepared.skip ? null : prepared);
    if (out.kind === "refused") {
      const cur = out.current;
      return refusedOut(out.message, out.why, cur ? { current: { revision: cur.revision, text: cur.main, per_platform: Object.fromEntries(cur.tabs.filter((t) => !t.linked && t.threadPosition === 0 && t.platform !== "threads").map((t) => [t.platform, t.body])), platforms: cur.tabs.filter((t) => t.included && t.platform !== "threads").map((t) => t.platform) } } : {});
    }
    if (prepared.skip) return refusedOut("The change could not be applied. Nothing was changed.", "other"); // cannot happen: a skipped call never reaches here as "updated"
    // The card shows what is stored: read the AI note back (the update may have left it as it was).
    const meta = await ctx.tx.query("select note, suggested_at, suggested_timezone from post_ai_meta where post_id = $1 and workspace_id = $2", [args.post_id.toLowerCase(), ctx.token.workspaceId]);
    const m = meta.rows[0] as { note: string | null; suggested_at: Date | null; suggested_timezone: string | null } | undefined;
    const card = shapeCard(
      { postId: args.post_id.toLowerCase(), main: prepared.normalised.main, tabs: prepared.cardTabs, suggestedAt: m?.suggested_at ?? null, suggestedTimezone: m?.suggested_timezone ?? null, note: m?.note ?? null, revision: out.revision },
      ctx.base,
    );
    const shaped = shapeUpdateResult(card, out.kind === "replayed");
    return { text: shaped.text, structured: shaped.structured, code: out.kind === "replayed" ? "replayed" : "ok", postIds: [card.post_id] };
  },
};

