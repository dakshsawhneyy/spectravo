"use client";
import type { KeyboardEvent, ReactNode } from "react";
import { onCalendarKey } from "@/components/calendar/keys-dom";

// The only client code of the calendar: arrow keys between chips (S-188). Everything else is plain server markup and plain links, so the calendar
// works with JavaScript off (Tab and Enter already reach every chip and every button; the arrows are a shortcut). It writes nothing.
// S-197 L4: no hook here on purpose, so a test can call this component as a function and press a key on the element it returns; the rules are in keys-dom.ts.
export function CalKeys({ children, weekStep = 0 }: { children: ReactNode; /** 7 in the month grid (Down past the last chip of a day goes to the next week), 0 in the week grid. */ weekStep?: number }) {
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    onCalendarKey(e, document.activeElement as HTMLElement | null);
  };
  return (
    // The wrapper is not a control: key presses on a chip (a real link) bubble up to it. eslint's jsx-a11y is not in this project's rules.
    <div data-cal-keys="" data-week-step={weekStep} onKeyDown={onKeyDown}>
      {children}
    </div>
  );
}
