// "Copy into new post" (M4 S3b-safety; work/builder/m4-design.md 1b F4): the only way to say a frozen text again.
//
// A frozen tab's text can no longer change because an attempt to send it may be live. So instead of editing it, the
// user starts a NEW post from it. This makes a fresh DRAFT (new post, new tabs, nothing scheduled) that holds what the
// old post showed: the main text, and for every tab the text it really has. A tab whose text differs from the main text
// (for example a scheduled tab that still holds older text) comes over as that tab's own text, so what you saw is what
// you get. The old post is not touched.
import { randomUUID } from "node:crypto";
import { saveDraft, type DraftTabInput } from "@/lib/drafts";
import { loadPostView } from "@/lib/post-view";

export type CopyResult = { ok: true; postId: string } | { ok: false; code: "not_found" | "empty" | "too_long" | "unavailable" | "invalid"; message: string };

export async function copyIntoNewPost(input: { workspaceId: string; userId: string; postId: string }): Promise<CopyResult> {
  if (!/^[0-9a-f-]{36}$/i.test(input.postId)) return { ok: false, code: "not_found", message: "That post does not exist." };
  const view = await loadPostView(input.workspaceId, input.postId);
  if (!view) return { ok: false, code: "not_found", message: "That post does not exist." };

  const tabs: DraftTabInput[] = [];
  for (const t of view.tabs) {
    if (!t.platform) continue;
    const same = t.body === view.main;
    tabs.push(same ? { platform: t.platform, linked: true, included: t.included } : { platform: t.platform, linked: false, included: t.included, body: t.body });
  }
  const r = await saveDraft({
    workspaceId: input.workspaceId,
    userId: input.userId,
    clientRequestId: randomUUID(),
    baseRevision: null,
    main: view.main,
    tabs,
  });
  if (!r.ok) return { ok: false, code: r.code === "conflict" || r.code === "not_found" ? "invalid" : r.code, message: r.message };
  if (!r.saved) return { ok: false, code: "empty", message: "There is no text to copy." };
  return { ok: true, postId: r.draft.postId };
}
