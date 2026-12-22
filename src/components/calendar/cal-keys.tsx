"use client";
import { useCallback, type KeyboardEvent, type ReactNode } from "react";
import { moveFocus } from "@/components/calendar/keys-dom";

// The only client code of the calendar: arrow keys between chips (S-188). Everything else is plain server markup and plain links, so the calendar
// works with JavaScript off (Tab and Enter already reach every chip and every button; the arrows are a shortcut). It writes nothing.
export function CalKeys({ children, weekStep = 0 }: { children: ReactNode; /** 7 in the month grid (Down past the last chip of a day goes to the next week), 0 in the week grid. */ weekStep?: number }) {
  const onKeyDown = useCallback((e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const active = document.activeElement as HTMLElement | null;
    if (moveFocus(e.currentTarget, active, e.key)) e.preventDefault();
  }, []);
  return (
    // The wrapper is not a control: key presses on a chip (a real link) bubble up to it. eslint's jsx-a11y is not in this project's rules.
    <div data-cal-keys="" data-week-step={weekStep} onKeyDown={onKeyDown}>
      {children}
    </div>
  );
}
