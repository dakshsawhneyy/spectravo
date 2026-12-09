"use client";

import { useCallback, useEffect, useRef, useState, type FocusEvent } from "react";
import { HeldTimers, pausableTimer, type HoldReason } from "@/lib/pausable-timer";

// The little messages at the bottom of the screen (moved out of composer.tsx, S-124 step 0).
// S-128 F9: a message with an Undo button stays 30 s (it was 9 s), and no message goes away while the mouse is on it or the cursor is in it
// (WCAG 2.2.1: a keyboard user needs more than 9 s to get to a button 6 Tabs away). A plain message stays at least 3.2 s, longer when it is
// long (60 ms a character), so a sentence that says what to do can be read.

export type Toast = { id: number; msg: string; action?: { label: string; run: () => void }; out: boolean };

/** How long a message with an Undo button stays. */
export const UNDO_TOAST_MS = 30_000;
/** How long a message stays when nothing is pointing at it. */
export const toastMs = (msg: string, hasAction: boolean): number => (hasAction ? UNDO_TOAST_MS : Math.max(3200, msg.length * 60));
/** After the mouse or the cursor leaves, the message stays at least this long (it must not vanish the moment you let go). */
export const TOAST_REST_MS = 5000;
const FADE_MS = 320;

export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastId = useRef(0);
  const timers = useRef(new HeldTimers());
  const fades = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const drop = useCallback((id: number) => {
    timers.current.drop(id);
    const f = fades.current.get(id);
    if (f) clearTimeout(f);
    fades.current.delete(id);
    setToasts((t) => t.filter((x) => x.id !== id));
  }, []);
  const toast = useCallback(
    (msg: string, action?: Toast["action"]): number => {
      const id = ++toastId.current;
      setToasts((t) => [...t.slice(-1), { id, msg, action, out: false }]);
      timers.current.add(
        id,
        pausableTimer(
          toastMs(msg, !!action),
          () => {
            setToasts((t) => t.map((x) => (x.id === id ? { ...x, out: true } : x)));
            fades.current.set(id, setTimeout(() => drop(id), FADE_MS));
          },
          TOAST_REST_MS,
        ),
      );
      return id;
    },
    [drop],
  );
  /** Take a message away now (an Undo that was used must not stay on screen doing nothing). */
  const closeToast = useCallback((id: number) => drop(id), [drop]);
  /** The mouse is on the message, or the cursor is in it: its clock stops. It goes on once neither is true any more. */
  const hold = useCallback((id: number, why: HoldReason) => timers.current.hold(id, why), []);
  const release = useCallback((id: number, why: HoldReason) => timers.current.release(id, why), []);
  useEffect(() => {
    const all = timers.current;
    const pending = fades.current;
    return () => {
      all.dropAll();
      for (const f of pending.values()) clearTimeout(f);
      pending.clear();
    };
  }, []);
  return { toasts, toast, closeToast, hold, release };
}

export function Toasts({ toasts, onHold, onRelease }: { toasts: Toast[]; onHold: (id: number, why: HoldReason) => void; onRelease: (id: number, why: HoldReason) => void }) {
  return (
    <div className="toasts" id="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`toast${t.out ? " out" : ""}`}
          data-testid="toast"
          onMouseEnter={() => onHold(t.id, "hover")}
          onMouseLeave={() => onRelease(t.id, "hover")}
          onFocus={() => onHold(t.id, "focus")}
          onBlur={(e: FocusEvent<HTMLDivElement>) => {
            // focus moving to another button INSIDE the message is not leaving it
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onRelease(t.id, "focus");
          }}
        >
          <span>{t.msg}</span>
          {t.action ? <button type="button" className="toast-act" onClick={t.action.run}>{t.action.label}</button> : null}
        </div>
      ))}
    </div>
  );
}
