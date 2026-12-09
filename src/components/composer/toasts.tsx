"use client";

import { useCallback, useRef, useState } from "react";

// The little messages at the bottom of the screen (moved out of composer.tsx, S-124 step 0: same code, no change in behaviour).
// A message with a button (Undo) stays 9 s, a plain one 3.2 s.

export type Toast = { id: number; msg: string; action?: { label: string; run: () => void }; out: boolean };

export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastId = useRef(0);
  const toast = useCallback((msg: string, action?: Toast["action"]): number => {
    const id = ++toastId.current;
    setToasts((t) => [...t.slice(-1), { id, msg, action, out: false }]);
    setTimeout(() => setToasts((t) => t.map((x) => (x.id === id ? { ...x, out: true } : x))), action ? 9000 : 3200);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), action ? 9320 : 3520);
    return id;
  }, []);
  /** Take a message away now (an Undo that was used must not stay on screen doing nothing). */
  const closeToast = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  return { toasts, toast, closeToast };
}

export function Toasts({ toasts }: { toasts: Toast[] }) {
  return (
    <div className="toasts" id="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast${t.out ? " out" : ""}`}>
          <span>{t.msg}</span>
          {t.action ? <button type="button" className="toast-act" onClick={t.action.run}>{t.action.label}</button> : null}
        </div>
      ))}
    </div>
  );
}
