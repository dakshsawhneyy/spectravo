import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { CalKeys } from "@/components/calendar/cal-keys";
import type { ChipRoot } from "@/components/calendar/keys-dom";
import { onCalendarKey } from "@/components/calendar/keys-dom";

// S-197 L4 (Skeptic S-192, mutant S3 survived): the arrow keys of the calendar were not tested where the browser meets them. Alt+Left is the browser's Back, Ctrl/Shift/Meta+arrow
// are the browser's and the screen reader's: the calendar must neither move the focus nor cancel those keys. Here the REAL client component is called as a function and a key is
// pressed on the element it returns, with stand-ins for the page's elements (no browser; the real-browser keyboard run is in the report).
function chip(id: string, day: number, minute: number) {
  const attrs: Record<string, string> = { "data-id": id, "data-cal-chip": "", "data-day": String(day), "data-min": String(minute) };
  return { id, focus: vi.fn(), getAttribute: (n: string) => attrs[n] ?? null, getClientRects: () => [{}] };
}
const a = chip("a", 0, 540);
const b = chip("b", 0, 780);
const root = (): ChipRoot => ({ querySelectorAll: () => [a, b], getAttribute: (n: string) => (n === "data-week-step" ? "0" : null) });
const keyEvent = (key: string, mods: Partial<Record<"altKey" | "ctrlKey" | "metaKey" | "shiftKey", boolean>> = {}) => ({
  key,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  ...mods,
  currentTarget: root(),
  preventDefault: vi.fn(),
});
type Handler = (e: ReturnType<typeof keyEvent>) => void;
const handlerOf = (el: ReactElement) => (el.props as { onKeyDown: Handler }).onKeyDown;

afterEach(() => {
  vi.unstubAllGlobals();
  a.focus.mockClear();
  b.focus.mockClear();
});

describe("the component's key handler", () => {
  it("a plain arrow on a chip moves the focus to the next chip and cancels the browser's own action", () => {
    vi.stubGlobal("document", { activeElement: a });
    const onKeyDown = handlerOf(CalKeys({ children: null, weekStep: 0 }));
    const e = keyEvent("ArrowDown");
    onKeyDown(e);
    expect(b.focus).toHaveBeenCalledTimes(1);
    expect(e.preventDefault).toHaveBeenCalledTimes(1);
  });
  it("Alt, Ctrl, Meta or Shift with an arrow is the browser's: the focus stays and the key is not cancelled (Alt+Left must still be Back)", () => {
    vi.stubGlobal("document", { activeElement: a });
    const onKeyDown = handlerOf(CalKeys({ children: null, weekStep: 0 }));
    for (const mod of ["altKey", "ctrlKey", "metaKey", "shiftKey"] as const) {
      const e = keyEvent("ArrowDown", { [mod]: true });
      onKeyDown(e);
      expect(e.preventDefault, mod).not.toHaveBeenCalled();
    }
    const back = keyEvent("ArrowLeft", { altKey: true });
    onKeyDown(back);
    expect(back.preventDefault).not.toHaveBeenCalled();
    expect(a.focus).not.toHaveBeenCalled();
    expect(b.focus).not.toHaveBeenCalled();
  });
  it("a key pressed when the focus is not on a chip (a button, the page) is left alone", () => {
    vi.stubGlobal("document", { activeElement: { getAttribute: () => null, focus: vi.fn() } });
    const onKeyDown = handlerOf(CalKeys({ children: null }));
    const e = keyEvent("ArrowDown");
    onKeyDown(e);
    expect(e.preventDefault).not.toHaveBeenCalled();
    expect(b.focus).not.toHaveBeenCalled();
  });
  it("the wrapper tells the grid how far Down jumps (7 in the month) and holds the children", () => {
    const el = CalKeys({ children: "x", weekStep: 7 });
    expect((el.props as Record<string, unknown>)["data-week-step"]).toBe(7);
    expect((el.props as Record<string, unknown>)["data-cal-keys"]).toBe("");
    expect((el.props as { children: unknown }).children).toBe("x");
  });
});

describe("onCalendarKey on its own", () => {
  it("returns true only when it moved the focus", () => {
    expect(onCalendarKey(keyEvent("ArrowDown"), a)).toBe(true);
    expect(onCalendarKey(keyEvent("ArrowUp"), a)).toBe(false); // nothing above the first chip: the page may scroll
    expect(onCalendarKey(keyEvent("ArrowDown", { shiftKey: true }), a)).toBe(false);
  });
});
