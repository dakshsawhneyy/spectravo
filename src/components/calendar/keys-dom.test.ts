import { describe, expect, it, vi } from "vitest";
import { chipsOf, moveFocus, type ChipRoot } from "@/components/calendar/keys-dom";

// S-188: the part of the arrow keys that touches the page, with stand-ins for the page's elements (no browser here; the real browser check is in the report).
function chip(id: string, day: number | null, minute: number | null, over: { drawn?: boolean; isChip?: boolean } = {}) {
  const attrs: Record<string, string> = { "data-id": id };
  if (over.isChip !== false) attrs["data-cal-chip"] = "";
  if (day !== null) attrs["data-day"] = String(day);
  if (minute !== null) attrs["data-min"] = String(minute);
  return { id, focus: vi.fn(), getAttribute: (n: string) => attrs[n] ?? null, getClientRects: () => (over.drawn === false ? [] : [{}]) };
}
const rootOf = (els: ReturnType<typeof chip>[], step = 0): ChipRoot => ({ querySelectorAll: () => els, getAttribute: (n: string) => (n === "data-week-step" ? String(step) : null) });

describe("which chips take part", () => {
  it("every drawn chip with a day and a time, in page order; chips the phone layout hides, or without a day or time, are left out", () => {
    const els = [chip("a", 0, 540), chip("hidden", 0, 600, { drawn: false }), chip("nodate", null, 600), chip("notime", 1, null), chip("b", 1, 480)];
    expect(chipsOf(rootOf(els)).map((c) => c.item)).toEqual([{ id: "a", day: 0, minute: 540 }, { id: "b", day: 1, minute: 480 }]);
  });
});

describe("moving the focus", () => {
  const a = chip("a", 0, 540);
  const b = chip("b", 0, 780);
  const c = chip("c", 1, 600);
  const hiddenFirst = chip("h", 1, 540, { drawn: false });

  it("an arrow key on a chip focuses the right neighbour and says it moved (so the page does not scroll)", () => {
    expect(moveFocus(rootOf([a, b, c]), a, "ArrowDown")).toBe(true);
    expect(b.focus).toHaveBeenCalledTimes(1);
    expect(moveFocus(rootOf([a, b, c]), b, "ArrowRight")).toBe(true);
    expect(c.focus).toHaveBeenCalledTimes(1);
  });
  it("a hidden chip is never focused (it has no box: the focus would vanish)", () => {
    expect(moveFocus(rootOf([a, hiddenFirst, c]), a, "ArrowRight")).toBe(true);
    expect(hiddenFirst.focus).not.toHaveBeenCalled();
    expect(c.focus).toHaveBeenCalled();
  });
  it("a key that goes nowhere leaves the focus alone and does not claim the key (the page may scroll)", () => {
    const x = chip("x", 0, 540);
    const y = chip("y", 0, 600);
    expect(moveFocus(rootOf([x, y]), y, "ArrowDown")).toBe(false);
    expect(moveFocus(rootOf([x, y]), x, "ArrowLeft")).toBe(false);
    expect(x.focus).not.toHaveBeenCalled();
    expect(y.focus).not.toHaveBeenCalled();
  });
  it("a key pressed on anything that is not a chip (a button, the switch, the page) is left to the browser", () => {
    const button = chip("button", 0, 0, { isChip: false });
    const z = chip("z", 0, 540);
    expect(moveFocus(rootOf([z]), button, "ArrowDown")).toBe(false);
    expect(moveFocus(rootOf([z]), null, "ArrowDown")).toBe(false);
    expect(z.focus).not.toHaveBeenCalled();
  });
  it("Enter, Tab and letters never move anything", () => {
    for (const k of ["Enter", "Tab", "a", " "]) expect(moveFocus(rootOf([a, b, c]), a, k)).toBe(false);
  });
  it("the month grid asks for week jumps with data-week-step", () => {
    const d1 = chip("d1", 3, 540);
    const d2 = chip("d2", 10, 540);
    expect(moveFocus(rootOf([d1, d2], 0), d1, "ArrowDown")).toBe(false);
    expect(moveFocus(rootOf([d1, d2], 7), d1, "ArrowDown")).toBe(true);
    expect(d2.focus).toHaveBeenCalledTimes(1);
  });
});
