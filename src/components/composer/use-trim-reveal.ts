"use client";

import { useEffect, type RefObject } from "react";
import { revealDelta } from "@/lib/reveal-box";
import { reduced } from "./format";

// S-108 F1 (still true in v3): after "Trim it" the platform's own box is FULLY on screen and clear of the bottom bar. The cursor goes in
// WITHOUT the browser's own scroll (the view was just redrawn), then, once the new layout is in place, we scroll so the whole box shows.
// While the right card swaps from tiles to the list (phone: it sits under the writing card), the browser would scroll to keep the clicked
// spot still and we would swing back: scroll anchoring is off until our own scroll is done.
// (Moved out of composer.tsx, S-124 step 0: same code, no change in behaviour.)
export function useRevealAfterTrim(trimReq: number, tabRef: RefObject<HTMLTextAreaElement | null>) {
  useEffect(() => {
    if (trimReq === 0) return;
    const ta = tabRef.current;
    if (!ta) return;
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(ta.value.length, ta.value.length);
    ta.scrollTop = ta.scrollHeight; // the cursor is at the end of the text: show the end, so it is not hidden inside the box
    const rm = reduced();
    const root = document.documentElement;
    root.style.overflowAnchor = "none";
    const restore = () => {
      root.style.overflowAnchor = "";
    };
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const raf = requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (cancelled || !ta.isConnected) return;
        const dock = document.getElementById("dockWrap");
        const floats = !!dock && /^(sticky|fixed)$/.test(getComputedStyle(dock).position);
        const r = ta.getBoundingClientRect();
        const dy = revealDelta({ top: r.top, bottom: r.bottom }, window.innerHeight, floats && dock ? dock.getBoundingClientRect().top : null);
        if (dy !== 0) window.scrollBy({ top: dy, behavior: rm ? "auto" : "smooth" });
        timer = setTimeout(restore, rm ? 0 : 900);
      }),
    );
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      if (timer) clearTimeout(timer);
      restore();
    };
    // tabRef is a ref object: it never changes, and only a NEW request may run this
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trimReq]);
}
