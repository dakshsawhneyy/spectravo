"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type RefObject } from "react";
import { recordSuggestionAction, resolveSuggestionAction } from "@/app/compose-actions";
import { copyAndSay } from "@/lib/clipboard";
import { platformName, type ComposerModel } from "@/lib/composer-model";
import { acceptSuggestion, openSuggestion, rememberEdits, type FitEnv, type LogId, type OpenSuggestion, type PartsMemory } from "@/lib/fit-actions";
import { revealDelta } from "@/lib/reveal-box";
import type { PlatformId } from "@/platforms/rules/common";
import { reduced } from "./format";
import type { Toast } from "./toasts";

// The wiring of "Suggest a fit" and the thread preview (S5b): which suggestion is open, the log, where the cursor goes, copying.
// What each step DOES is in src/lib/fit-actions.ts (plain functions, tested by calling them); the rules are fit.ts (same input, same
// output); the drawing is fit-panel.tsx.
//
// What this never does: change anything on its own. A suggestion is made only inside openFit, which only a button press calls (an
// effect in this file must never call it: fit-ui.test.ts reads this file's syntax tree and fails if one does). The text of ONE platform
// changes only on Accept. Writing the log is best effort and silent on purpose (it is bookkeeping in the person's own database); it
// never blocks, delays or changes what the person sees.

export type FitState = OpenSuggestion;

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

/** Select the whole text of a box and give it the cursor, so Ctrl+C copies it. false = there is no such box. */
function selectBox(el: HTMLTextAreaElement | null | undefined): boolean {
  if (!el) return false;
  el.focus({ preventScroll: true });
  el.select();
  return true;
}

export function useFit({ modelRef, picked, update, toast, closeToast, ensurePostId, tabRef }: Args) {
  const [open, setOpen] = useState<FitState | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const counter = useRef(0);
  /** the edits of a thread's parts, kept while the text they came from stays the same (the panel can be closed and opened again) */
  const memory = useRef<PartsMemory>(null);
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
  const env: FitEnv = useMemo(
    () => ({
      model: () => modelRef.current,
      update: (m) => latest.current.update(m),
      picked: () => latest.current.picked,
      toast: (msg, action) => latest.current.toast(msg, action),
      closeToast: (id) => latest.current.closeToast(id),
      focusBox: () => tabRef.current?.focus({ preventScroll: true }),
      resolveLog: (logId: LogId, status) => {
        if (!logId) return;
        void logId.then((id) => (id ? resolveSuggestionAction({ id, status }).catch(() => undefined) : undefined)).catch(() => undefined);
      },
      record,
    }),
    [modelRef, tabRef, record],
  );

  /** Make the suggestion for what is in that platform's box right now, and show it. Asked for by a button, never by typing. */
  const openFit = (platform: PlatformId, kind: "fit" | "thread") => {
    // pressing the button again while the same thing is open (same text) must not throw away the edits in its parts: just go to it
    if (open && open.platform === platform && open.kind === kind && open.base === modelRef.current.tabs[platform].body) {
      panelRef.current?.focus({ preventScroll: true });
      return;
    }
    setOpen(openSuggestion(env, platform, kind, ++counter.current, memory.current));
  };

  const accept = () => {
    if (open && acceptSuggestion(env, open)) setOpen(null);
  };

  const dismiss = () => {
    const o = open;
    if (!o) return;
    memory.current = rememberEdits(o);
    env.resolveLog(o.logId, "dismissed");
    setOpen(null);
    // the cursor goes back to the button that opened it
    const back = document.getElementById(o.kind === "fit" ? "fit-suggest" : "fit-split");
    requestAnimationFrame(() => back?.focus({ preventScroll: true }));
  };

  /** "Ask again" after the text changed: a new suggestion from the text as it is now, and the old edits are let go. */
  const again = () => {
    const o = open;
    if (!o) return;
    memory.current = null;
    env.resolveLog(o.logId, "dismissed");
    setOpen(openSuggestion(env, o.platform, o.kind, ++counter.current));
  };

  const editPart = (i: number, text: string) => setOpen((o) => (o && o.kind === "thread" ? { ...o, parts: o.parts.map((x, j) => (j === i ? text : x)) } : o));

  // Copy: "Copied" is said only after the browser says the text was written. If not, the part's text is selected and the message says so.
  const copyPart = (platform: PlatformId) => (i: number, text: string) =>
    void copyAndSay(text, `Copied part ${i + 1}, not posted. Paste it into ${platformName(platform)} yourself.`, () => selectBox(document.getElementById(`part-ta-${i + 1}`) as HTMLTextAreaElement | null)).then((msg) => toast(msg));
  const copyAll = (platform: PlatformId) => (texts: string[]) =>
    void copyAndSay(texts.join("\n\n"), `Copied all ${texts.length} parts, not posted. Paste them into ${platformName(platform)} one after the other.`, () => selectBox(document.getElementById("part-ta-1") as HTMLTextAreaElement | null), {
      selectedHint: "Part 1 is selected: press Ctrl+C, then do the same for each part.",
    }).then((msg) => toast(msg));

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
