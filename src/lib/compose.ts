// "Save, then move to scheduled": what the minimal (unstyled) forms on the home page do until the real
// composer exists (M4 S3 UI). It is NOT a second scheduling path: it autosaves the text as a draft with
// the real `saveDraft`, then calls the one function, `moveToScheduled`.
//
//   * The browser names the post with `clientRequestId` (made up when the form is drawn). A double click
//     sends the same id: the second save finds the draft already stored (nothing new), the second move finds
//     nothing left in `draft` and answers truthfully "already scheduled" - which this helper reports as
//     `duplicate: true` (one post, one job, no error) because it IS the same click.
//   * A post that already left `draft` (ANY tab scheduled / sent / cancelled ...) is never saved over (S-057 P3): the
//     same text is the same click (duplicate), different text is refused with "already scheduled with different
//     text". Before this, a repeated request with other text rewrote the main text and the left-over draft tabs of
//     a post that was already out.
//   * A time that makes no sense is refused BEFORE anything is saved.
//   * Text over a platform's limit is saved as a draft (that is what a draft is for) and the move is refused,
//     naming the platform. Nothing is scheduled.
import { getDraft, saveDraft } from "@/lib/drafts";
import { moveToScheduled, type MoveAt, type MoveFailure } from "@/lib/move-to-scheduled";
import { resolveWhen, type ScheduledWhen } from "@/lib/schedule";
import { normalizeNewlines } from "@/platforms/rules";

export type ComposeResult =
  | { ok: true; postId: string; variantId: string; duplicate: boolean; when: ScheduledWhen | null }
  | (MoveFailure & { postId?: string });

export async function composeAndMove(input: {
  workspaceId: string;
  userId: string;
  clientRequestId: string;
  text: string;
  at: MoveAt;
  now?: Date;
}): Promise<ComposeResult> {
  if (input.at.kind === "local") {
    const t = resolveWhen(input.at.localDateTime, input.at.timeZone, input.now);
    if (!t.ok) return t;
  }
  // P3: look BEFORE saving. saveDraft only ever writes draft tabs, but it still rewrites the post's main text and the
  // draft tabs that are left, so a post that has moved on must not be saved over by a request that carries other text.
  const existing = await getDraft(input.workspaceId, { clientRequestId: input.clientRequestId });
  if (existing && existing.tabs.some((t) => t.status !== "draft")) {
    if (normalizeNewlines(input.text) !== normalizeNewlines(existing.main)) {
      return {
        ok: false,
        code: "already_scheduled_different_text",
        message: "This post is already scheduled with different text. Nothing was changed. Open it to see what will go out.",
        postId: existing.postId,
      };
    }
    const live = existing.tabs.filter((t) => t.connected && t.included);
    const first = live.find((t) => t.status !== "draft") ?? live[0] ?? existing.tabs[0];
    return { ok: true, postId: existing.postId, variantId: first.id, duplicate: true, when: null };
  }
  const saved = await saveDraft({
    workspaceId: input.workspaceId,
    userId: input.userId,
    clientRequestId: input.clientRequestId,
    baseRevision: null,
    main: input.text,
    tabs: [],
  });
  if (!saved.ok) {
    return { ok: false, code: saved.code === "conflict" ? "text_changed" : saved.code, message: saved.message };
  }
  if (!saved.saved) return { ok: false, code: "empty", message: "Write something first." };

  const draft = saved.draft;
  const texts: Record<string, string> = {};
  for (const t of draft.tabs) texts[t.id] = t.body;
  const moved = await moveToScheduled({
    workspaceId: input.workspaceId,
    scope: { kind: "post", postId: draft.postId },
    at: input.at,
    seen: { revision: draft.revision, texts },
    now: input.now,
  });
  if (moved.ok) {
    return { ok: true, postId: moved.postId, variantId: moved.moved[0].variantId, duplicate: false, when: moved.when };
  }
  if (moved.code === "already_scheduled") {
    const first = draft.tabs.find((t) => t.connected && t.included) ?? draft.tabs[0];
    return { ok: true, postId: draft.postId, variantId: first.id, duplicate: true, when: null };
  }
  return { ...moved, postId: draft.postId };
}
