"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type RefObject } from "react";
import { recordSuggestionAction, resolveSuggestionAction } from "@/app/compose-actions";
import { platformName, type ComposerModel } from "@/lib/composer-model";
import { acceptFit, undoFit } from "@/lib/fit-model";
import { revealDelta } from "@/lib/reveal-box";
import type { PlatformId } from "@/platforms/rules/common";
import { fit, splitThread } from "@/platforms/rules/fit";
import type { FitOpen } from "./fit-panel";
import { reduced } from "./format";
import type { Toast } from "./toasts";

// The wiring of "Suggest a fit" and the thread preview (S5b): what is open, the log, the Undo message, where the cursor goes.
// The rules are fit.ts (same input, same output), the data change is fit-model.ts, the drawing is fit-panel.tsx.
//
// What this never does: change anything on its own. A suggestion is made only when a button is pressed, shown as a diff, and the
// text of ONE platform changes only on Accept. Writing the log is best effort and silent on purpose (it is bookkeeping in the person's
// own database); it never blocks, delays or changes what the person sees.

export type FitState = FitOpen & { platform: PlatformId; logId: Promise<string | null> | null };

type Args = {
  modelRef: MutableRefObject<ComposerModel>;
  /** the platform picked in the list (the panel is drawn only for it) */
  picked: PlatformId | null;
  update: (m: ComposerModel) => void;
  toast: (msg: string, action?: Toast["action"]) => number;
  closeToast: (id: number) => void;
  /** save the draft if needed and say its post id (null = it could not be saved: the log is skipped, the suggestion still shows) */
  ensurePostId: () => Promise<string | null>;
  tabRef: RefObject<HTMLTextAreaElement | null>;
};

export function useFit({ modelRef, picked, update, toast, closeToast, ensurePostId, tabRef }: Args) {
  const [open, setOpen] = useState<FitState | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const counter = useRef(0);
  // the Undo message is clicked later: it must call the newest versions of these, not the ones of the render that made it
  const latest = useRef({ update, toast, closeToast, picked });
  useLayoutEffect(() => {
    latest.current = { update, toast, closeToast, picked };
  });

  const record = useCallback(
    async (platform: PlatformId, kind: "fit" | "thread", base: string): Promise<string | null> => {
      try {
        const postId = await ensurePostId();
        if (!postId) return null;
        const r = await recordSuggestionAction({ postId, platform, kind, baseText: base });
        return r.ok ? r.id : null;
      } catch {
        return null;
      }
    },
    [ensurePostId],
  );
  const resolve = (logId: Promise<string | null> | null, status: "accepted" | "dismissed" | "shown") => {
    if (!logId) return;
    void logId.then((id) => (id ? resolveSuggestionAction({ id, status }).catch(() => undefined) : undefined)).catch(() => undefined);
  };

  /** Make the suggestion for what is in that platform's box right now, and show it. Asked for by a button, never by typing. */
  const openFit = (platform: PlatformId, kind: "fit" | "thread") => {
    const base = modelRef.current.tabs[platform].body;
    const n = ++counter.current;
    if (kind === "fit") {
      const result = fit(base, platform);
      setOpen({ kind, platform, base, n, result, logId: result.kind === "suggestion" ? record(platform, "fit", base) : null });
    } else {
      const result = splitThread(base, platform);
      setOpen({ kind, platform, base, n, result, parts: result.kind === "thread" ? result.parts.map((x) => x.text) : [], logId: result.kind === "thread" ? record(platform, "thread", base) : null });
    }
  };

  const focusBox = () => tabRef.current?.focus({ preventScroll: true });

  const accept = () => {
    const o = open;
    if (!o || o.kind !== "fit" || o.result.kind !== "suggestion") return;
    const p = o.platform;
    if (modelRef.current.tabs[p].body !== o.base) return; // the text changed after the suggestion was made: Accept would be a different change
    const a = acceptFit(modelRef.current, p, o.result.text);
    if (!a) return;
    update(a.model);
    setOpen(null);
    resolve(o.logId, "accepted");
    let used = false;
    const id = toast(`Fitted for ${platformName(p)}. Your main text and the other platforms are unchanged.`, {
      label: "Undo",
      run: () => {
        if (used) return;
        used = true;
        latest.current.closeToast(id);
        const r = undoFit(modelRef.current, p, a.accepted, a.before);
        if (!r.ok) {
          latest.current.toast(r.reason === "changed" ? `Not undone: you changed the ${platformName(p)} text since. Nothing was overwritten.` : `Not undone: ${platformName(p)} already left the composer.`);
          return;
        }
        latest.current.update(r.model);
        resolve(o.logId, "shown");
        latest.current.toast(`Undone. ${platformName(p)} has its earlier text again.`);
        // the Undo button is gone now: the cursor goes back to the box (only when that platform's box is still the one on screen)
        if (latest.current.picked === p) focusBox();
      },
    });
    focusBox();
  };

  const dismiss = () => {
    const o = open;
    if (!o) return;
    resolve(o.logId, "dismissed");
    setOpen(null);
    // the cursor goes back to the button that opened it
    const back = document.getElementById(o.kind === "fit" ? "fit-suggest" : "fit-split");
    requestAnimationFrame(() => back?.focus({ preventScroll: true }));
  };

  const again = () => {
    const o = open;
    if (!o) return;
    resolve(o.logId, "dismissed");
    openFit(o.platform, o.kind);
  };

  const editPart = (i: number, text: string) => setOpen((o) => (o && o.kind === "thread" ? { ...o, parts: o.parts.map((x, j) => (j === i ? text : x)) } : o));

  const copy = (text: string, msg: string) => {
    void navigator.clipboard?.writeText(text).catch(() => {});
    toast(msg);
  };
  const copyPart = (platform: PlatformId) => (text: string, label: string) => copy(text, `Copied ${label}, not posted. Paste it into ${platformName(platform)} yourself.`);
  const copyAll = (platform: PlatformId) => (texts: string[]) => copy(texts.join("\n\n"), `Copied all ${texts.length} parts, not posted. Paste them into ${platformName(platform)} one after the other.`);

  // When a suggestion opens, the cursor goes to it and the panel is scrolled fully into view, clear of the bottom bar (the same measuring as "Trim it").
  const visible = open !== null && open.platform === picked;
  const openN = open?.n;
  useEffect(() => {
    if (openN === undefined || !visible) return;
    const el = panelRef.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    const rm = reduced();
    let cancelled = false;
    const raf = requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (cancelled || !el.isConnected) return;
        const dock = document.getElementById("dockWrap");
        const floats = !!dock && /^(sticky|fixed)$/.test(getComputedStyle(dock).position);
        const r = el.getBoundingClientRect();
        const dy = revealDelta({ top: r.top, bottom: r.bottom }, window.innerHeight, floats && dock ? dock.getBoundingClientRect().top : null);
        if (dy !== 0) window.scrollBy({ top: dy, behavior: rm ? "auto" : "smooth" });
      }),
    );
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [openN, visible]);

  return { open: visible ? open : null, panelRef, openFit, accept, dismiss, again, editPart, copyPart, copyAll };
}
