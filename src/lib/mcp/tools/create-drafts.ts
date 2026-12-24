import { createDraftsTx, type CreateOutcome } from "@/lib/mcp/draft-write";
import { shapeCard, shapeCreateResult, type Card, type Rejected } from "@/lib/mcp/card";
import { dayCapRefusal } from "@/lib/mcp/limits";
import { prepareWriteCall, type PreparedCreate, type PreparedCreateItem } from "@/lib/mcp/prepare";
import { createDraftsInput } from "@/lib/mcp/schemas";
import type { ToolDef, ToolOutput } from "@/lib/mcp/tools/types";

type OkItem = Extract<PreparedCreateItem, { ok: true }>;

// create_drafts (design 1.2, 1.3, 5): one draft per item, saved by the guarded write path; the answer is the result card.
// Never schedules, never publishes: it writes `posts`, draft `post_variants` rows and the "made by AI" row, in the call's one transaction.
export const createDrafts: ToolDef<typeof createDraftsInput> = {
  name: "create_drafts",
  title: "Create drafts",
  description:
    "Use this when the user asks you to write posts for their social accounts: it saves each post as a DRAFT in Spectravo and returns a card with a link per draft. " +
    "Give each item a `text`, and `per_platform` when a platform needs its own words; use `request_id` (a UUID) so a retry never makes a second draft. An item that is empty or over a platform's limit is rejected with a message naming the platform and the limit, and nothing is saved for it. " +
    "Don't use it to schedule or publish: you cannot. After it returns, tell the user to open the links and press Schedule in Spectravo.",
  scope: "draft",
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: createDraftsInput,
  async run(args, ctx): Promise<ToolOutput> {
    // Normally prepared BEFORE the transaction (handler.ts). If it was not (it always is for a call that got here), do it now: the rules are never skipped.
    let prepared = ctx.prepared?.kind === "create" ? ctx.prepared : null;
    if (!prepared) {
      const again = await prepareWriteCall(ctx.tx, ctx.token, "create_drafts", args, ctx.params);
      if (again.kind === "refuse") return { text: again.message, structured: { saved: 0, message: again.message }, isError: true, code: "refused" };
      if (again.kind !== "ready" || again.prepared.kind !== "create") return { text: "The items could not be read.", structured: { saved: 0 }, isError: true, code: "refused" };
      prepared = again.prepared as PreparedCreate;
    }
    const ok = prepared.items.filter((i): i is OkItem => i.ok);
    const rejected: Rejected[] = prepared.items.filter((i) => !i.ok).map((i) => ({ index: i.index, message: (i as { message: string }).message }));
    if (ok.length > 0) {
      // the daily cap, inside the transaction that holds the token's row: the whole call is refused and writes nothing (design 2.5)
      const cap = await dayCapRefusal(ctx.tx, ctx.token.id, ok.length);
      if (cap) return { text: cap.message, structured: { saved: 0, message: cap.message }, isError: true, code: cap.code, capRefusal: cap };
    }
    const outcomes: CreateOutcome[] = ok.length > 0 ? await createDraftsTx(ctx.tx, ctx.token, ok) : [];
    const cards: Card[] = [];
    for (const o of outcomes) {
      if (o.kind === "refused") {
        rejected.push({ index: o.index, message: o.message });
        continue;
      }
      const item = ok.find((i) => i.index === o.index)!;
      cards.push(
        shapeCard(
          {
            index: o.index,
            postId: o.postId,
            replayed: o.kind === "replayed",
            main: item.normalised.main,
            tabs: item.cardTabs,
            suggestedAt: item.suggestedAt,
            suggestedTimezone: item.suggestedTimezone,
            note: item.note,
            revision: o.revision,
          },
          ctx.base,
        ),
      );
    }
    cards.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    rejected.sort((a, b) => a.index - b.index);
    const shaped = shapeCreateResult(cards, rejected, ctx.base);
    const created = outcomes.filter((o) => o.kind === "created").length;
    return {
      text: shaped.text,
      structured: shaped.structured,
      isError: cards.length === 0,
      code: cards.length === 0 ? "rejected" : rejected.length > 0 ? "partial" : "ok",
      nCreated: created,
      postIds: cards.map((c) => c.post_id),
    };
  },
};
