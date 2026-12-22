// What travels between the composer screen and the server actions: plain JSON, nothing a browser could not read back
// (no Date objects, no database ids that are not the user's own). Server side only.
import type { DraftSnapshot, SaveDraftResult } from "@/lib/drafts";
import type { MoveFailure, MoveResult } from "@/lib/move-to-scheduled";
import type { SwitchResult } from "@/lib/text-mode";
import type { SendResult, WireDraft } from "@/lib/autosave";
import type { PlatformId } from "@/platforms/rules/common";

export function toWire(d: DraftSnapshot): WireDraft {
  return {
    postId: d.postId,
    clientRequestId: d.clientRequestId,
    revision: d.revision,
    updatedAt: d.updatedAt.toISOString(),
    main: d.main,
    tabs: d.tabs.map((t) => ({ id: t.id, platform: t.platform, status: t.status, linked: t.linked, included: t.included, body: t.body, connected: t.connected, threadPosition: t.threadPosition, ...(t.unsure ? { unsure: true } : {}) })),
  };
}

export function saveResultToWire(r: SaveDraftResult): SendResult {
  if (r.ok && r.saved) return { ok: true, saved: true, unchanged: r.unchanged, draft: toWire(r.draft) };
  if (r.ok) return { ok: true, saved: false, reason: "empty" };
  if (r.code === "conflict") return { ok: false, code: "conflict", message: r.message, server: toWire(r.server) };
  return { ok: false, code: r.code, message: r.message };
}

export type MoveWire =
  | { ok: true; postId: string; moved: Array<{ variantId: string; platform: PlatformId }>; note: "scheduled" | "scheduled_gap" | "scheduled_overlap" | "now" }
  | { ok: false; code: string; message: string; platforms?: PlatformId[]; offerFitEach?: boolean; differs?: MoveFailure["differs"]; postId?: string };

export function moveResultToWire(r: MoveResult | (MoveFailure & { postId?: string })): MoveWire {
  if (r.ok) {
    const note = r.when === null ? "now" : r.when.kind === "normal" ? "scheduled" : r.when.kind === "gap" ? "scheduled_gap" : "scheduled_overlap";
    return { ok: true, postId: r.postId, moved: r.moved, note };
  }
  return { ok: false, code: r.code, message: r.message, platforms: r.platforms, offerFitEach: r.offerFitEach, differs: r.differs, postId: "postId" in r ? r.postId : undefined };
}

export type SwitchWire =
  | { ok: true; changed: number; draft: WireDraft }
  | { ok: false; code: string; message: string; tabs?: PlatformId[] };

export function switchResultToWire(r: SwitchResult): SwitchWire {
  if (r.ok) return { ok: true, changed: r.changed, draft: toWire(r.draft) };
  return { ok: false, code: r.code, message: r.message, tabs: "tabs" in r ? r.tabs : undefined };
}
