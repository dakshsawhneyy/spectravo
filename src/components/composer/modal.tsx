"use client";

import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

/** A modal box (the review, the confirm). `open` is the only truth; Esc and the backdrop go through onClose. */
export function Modal({ open, onClose, labelledBy, children }: { open: boolean; onClose: () => void; labelledBy: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      // a dialog may name its own first button (data-autofocus): React's autoFocus runs before the dialog is open, so it cannot do this
      (d.querySelector("[data-autofocus]") as HTMLElement | null)?.focus();
    }
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={labelledBy}
      onClose={onClose}
      onClick={(e) => {
        // a click on the backdrop is a click on the dialog element itself (the box inside fills it)
        if (e.target === ref.current) onClose();
      }}
    >
      {open ? children : null}
    </dialog>
  );
}

/** Small helper: a value that follows `value` after `ms` of quiet (the live counters, design N1: about 150 ms). */
export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}
