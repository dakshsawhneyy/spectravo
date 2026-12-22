// The part of the arrow keys that touches the page (S-188). The choice of the next chip is src/lib/week-view-keys.ts (pure, tested alone);
// this reads the chips on screen, asks it, and moves the focus. `root` and the elements are the smallest slice of the DOM it needs, so a test can use fakes.
import { nextChip, type NavItem } from "@/lib/week-view-keys";

export type FocusableChip = { focus: () => void; getAttribute: (name: string) => string | null; /** A chip that is not drawn (hidden by the phone layout) has no boxes: it is skipped. Missing = drawn. */ getClientRects?: () => ArrayLike<unknown> };
export type ChipRoot = { querySelectorAll: (selector: string) => ArrayLike<FocusableChip>; getAttribute: (name: string) => string | null };

/** Every chip of the grid that takes part in the arrow keys, in page order. */
export function chipsOf(root: ChipRoot): { el: FocusableChip; item: NavItem }[] {
  return Array.from(root.querySelectorAll("[data-cal-chip]")).flatMap((el) => {
    if (el.getClientRects && el.getClientRects().length === 0) return [];
    const id = el.getAttribute("data-id");
    const dayAttr = el.getAttribute("data-day");
    const minAttr = el.getAttribute("data-min");
    if (!id || dayAttr === null || minAttr === null) return []; // Number(null) is 0: a chip without a day or a time must not turn into "Monday, midnight"
    const day = Number(dayAttr);
    const minute = Number(minAttr);
    return Number.isFinite(day) && Number.isFinite(minute) ? [{ el, item: { id, day, minute } }] : [];
  });
}

/** Handle one key press. True = the focus moved (the caller then stops the page from scrolling). A key that goes nowhere leaves the focus alone. */
export function moveFocus(root: ChipRoot, active: FocusableChip | null, key: string): boolean {
  const chips = chipsOf(root);
  const activeId = active && active.getAttribute("data-cal-chip") !== null ? active.getAttribute("data-id") : null;
  if (activeId === null) return false; // the key was pressed somewhere else (a button, a link): leave it to the browser
  const step = Number(root.getAttribute("data-week-step") ?? 0) || 0;
  const to = nextChip(chips.map((c) => c.item), activeId, key, step);
  const target = to ? chips.find((c) => c.item.id === to) : undefined;
  if (!target) return false;
  target.el.focus();
  return true;
}
