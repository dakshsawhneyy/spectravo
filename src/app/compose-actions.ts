"use server";

// The composer's server actions (M4). The screen calls these directly (autosave, Schedule / Post now, Same everywhere,
// Discard). Like every action in this app they check the session THEMSELVES (a Server Action is also reachable by a plain
// POST) and every query is limited to the signed-in workspace. Their answers are plain JSON (src/lib/composer-wire.ts).
// The rules are not here: saveDraft, moveToScheduled, switchToSameEverywhere and discardDraft are used exactly as they are.
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { saveResultToWire, moveResultToWire, switchResultToWire, type MoveWire, type SwitchWire } from "@/lib/composer-wire";
import type { SavePayload, SendRequest, SendResult } from "@/lib/autosave";
import { copyIntoNewPost } from "@/lib/copy-post";
import { recordCopy, type CopyResult } from "@/lib/copies";
import { discardDraft, getDraft, saveDraft } from "@/lib/drafts";
import { moveToScheduled } from "@/lib/move-to-scheduled";
import { recordSuggestion, resolveSuggestion, type RecordResult, type ResolveResult } from "@/lib/suggestions";
import { switchToSameEverywhere } from "@/lib/text-mode";

const SIGNED_OUT = { ok: false as const, code: "signed_out" as const, message: "You were signed out. Reload the page and sign in again; your text is still on this screen." };
const BAD = { ok: false as const, code: "invalid" as const, message: "That request was not valid. Reload the page and try again." };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Autosave. `baseRevision` is the revision the browser last saw (null = it has never saved this draft). */
export async function saveDraftAction(req: SendRequest): Promise<SendResult> {
  const user = await getCurrentUser();
  if (!user) return SIGNED_OUT;
  if (!isRecord(req) || !isRecord(req.payload)) return BAD;
  const payload = req.payload as SavePayload;
  const r = await saveDraft({
    workspaceId: user.workspaceId,
    userId: user.userId,
    clientRequestId: String(req.clientRequestId),
    baseRevision: req.baseRevision === null ? null : (req.baseRevision as number),
    main: payload.main,
    tabs: payload.tabs,
  });
  return saveResultToWire(r);
}

export type MoveRequest = {
  postId: string;
  /** The revision and the exact text of every tab the user was shown in the review box. */
  revision: number;
  texts: Record<string, string>;
  at: { kind: "now" } | { kind: "local"; localDateTime: string; timeZone: string };
};

/** Schedule / Post now on a saved draft (the whole post). One call to moveToScheduled; its refusals are passed on as they are. */
export async function moveDraftAction(req: MoveRequest): Promise<MoveWire | typeof SIGNED_OUT> {
  const user = await getCurrentUser();
  if (!user) return SIGNED_OUT;
  if (!isRecord(req) || !isRecord(req.texts) || !isRecord(req.at)) return BAD;
  const texts: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.texts)) {
    if (typeof v !== "string") return BAD;
    texts[k] = v;
  }
  const at =
    req.at.kind === "now"
      ? ({ kind: "now" } as const)
      : req.at.kind === "local" && typeof req.at.localDateTime === "string" && typeof req.at.timeZone === "string"
        ? ({ kind: "local", localDateTime: req.at.localDateTime, timeZone: req.at.timeZone.trim() } as const)
        : null;
  if (!at) return BAD;
  const r = await moveToScheduled({
    workspaceId: user.workspaceId,
    scope: { kind: "post", postId: String(req.postId) },
    at,
    seen: { revision: Number(req.revision), texts },
  });
  return moveResultToWire(r);
}

/** Fit each -> Same everywhere. The server asks first when places have their own text (code "confirm_replace"). */
export async function switchSameAction(req: { postId: string; seenRevision: number; confirmReplace: boolean }): Promise<SwitchWire | typeof SIGNED_OUT> {
  const user = await getCurrentUser();
  if (!user) return SIGNED_OUT;
  if (!isRecord(req)) return BAD;
  const r = await switchToSameEverywhere({
    workspaceId: user.workspaceId,
    postId: String(req.postId),
    seenRevision: Number(req.seenRevision),
    confirmReplace: req.confirmReplace === true,
  });
  return switchResultToWire(r);
}

/**
 * Discard. The browser may not know the post id yet (the first save may still be in flight or its answer lost), so the
 * draft can also be named by the id the browser made up (design N3). A real delete, only if nothing was ever scheduled or sent.
 */
export async function discardDraftAction(req: { postId?: string; clientRequestId?: string; revision?: number }): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
  const user = await getCurrentUser();
  if (!user) return SIGNED_OUT;
  if (!isRecord(req)) return BAD;
  let postId = typeof req.postId === "string" ? req.postId : null;
  if (!postId && typeof req.clientRequestId === "string") {
    const d = await getDraft(user.workspaceId, { clientRequestId: req.clientRequestId });
    if (!d) return { ok: true }; // never saved: nothing to delete
    postId = d.postId;
  }
  if (!postId) return BAD;
  const r = await discardDraft({ workspaceId: user.workspaceId, postId, revision: typeof req.revision === "number" ? req.revision : undefined });
  return r;
}

/** "Copy into new post" (a form on the post page): a fresh draft with what that post showed, then open it in the composer. */
export async function copyIntoNewPostAction(form: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const postId = String(form.get("postId") ?? "");
  const r = await copyIntoNewPost({ workspaceId: user.workspaceId, userId: user.userId, postId });
  if (!r.ok) redirect(`/?p=${r.code === "not_found" ? "not_found" : "bad_request"}`);
  redirect(`/compose/${r.postId}`);
}

/** The suggestion log (S5b): the person opened a suggestion. The server makes the same suggestion again from the text and stores that (src/lib/suggestions.ts). */
export async function recordSuggestionAction(req: { postId: string; platform: string; kind: string; baseText: string }): Promise<RecordResult | typeof SIGNED_OUT> {
  const user = await getCurrentUser();
  if (!user) return SIGNED_OUT;
  if (!isRecord(req)) return BAD;
  return recordSuggestion({ workspaceId: user.workspaceId, postId: String(req.postId), platform: String(req.platform), kind: String(req.kind), baseText: typeof req.baseText === "string" ? req.baseText : "" });
}

/** The person copied the text of a platform Spectravo cannot send to: write it down as "copied" (src/lib/copies.ts). The screen calls this only after the browser said the copy worked. */
export async function recordCopyAction(req: { postId: string; platform: string; text: string }): Promise<CopyResult | typeof SIGNED_OUT> {
  const user = await getCurrentUser();
  if (!user) return SIGNED_OUT;
  if (!isRecord(req)) return BAD;
  return recordCopy({ workspaceId: user.workspaceId, postId: String(req.postId), platform: String(req.platform), text: typeof req.text === "string" ? req.text : "" });
}

/** The person pressed Accept / Dismiss (or Undo after an Accept: "shown" again) on a suggestion. */
export async function resolveSuggestionAction(req: { id: string; status: string }): Promise<ResolveResult | typeof SIGNED_OUT> {
  const user = await getCurrentUser();
  if (!user) return SIGNED_OUT;
  if (!isRecord(req)) return BAD;
  return resolveSuggestion({ workspaceId: user.workspaceId, id: String(req.id), status: String(req.status) });
}
