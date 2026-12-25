import { discardDraftTx, MSG_GONE } from "@/lib/mcp/draft-write";
import { discardDraftInput } from "@/lib/mcp/schemas";
import type { ToolDef, ToolOutput } from "@/lib/mcp/tools/types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// discard_draft (design 1.2, 1.3 step 5): the only delete an AI has. One guarded DELETE of a draft this server made and the owner has not touched.
export const discardDraft: ToolDef<typeof discardDraftInput> = {
  name: "discard_draft",
  title: "Discard a draft you made",
  description:
    "Use this when the user asks you to throw away a draft you created and the owner has not touched. It deletes only that untouched draft. " +
    "Don't use it for anything that was scheduled or posted, or for a post you did not create: those cannot be deleted from here.",
  scope: "draft",
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  inputSchema: discardDraftInput,
  async run(args, ctx): Promise<ToolOutput> {
    if (!UUID.test(args.post_id)) return { text: MSG_GONE, structured: { discarded: false, message: MSG_GONE, reason: "gone" }, isError: true, code: "refused" };
    const out = await discardDraftTx(ctx.tx, ctx.token, args.post_id.toLowerCase(), args.base_revision);
    if (out.kind === "refused") return { text: out.message, structured: { discarded: false, message: out.message, reason: out.why }, isError: true, code: "refused" };
    return { text: "Draft discarded.", structured: { discarded: true }, code: "ok", postIds: [args.post_id.toLowerCase()] };
  },
};
