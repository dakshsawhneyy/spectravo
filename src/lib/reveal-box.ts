// S-108 F1: after the one-click fix the platform's own box must be SEEN, not only focused.
// The per-platform part opens over ~0.4 s (grid-template-rows). Focusing while it is still ~20 px tall makes the browser scroll to a
// clipped box and leaves the real box below the screen. So: focus without scrolling, wait until the part has opened, THEN scroll
// (only if the box is not already fully in view and clear of the bottom dock). No React and no layout reads in the decision itself.

/** Top and bottom of a box, in viewport pixels (what getBoundingClientRect gives). */
export type Span = { top: number; bottom: number };

/** Air kept between the box and the screen edge / the dock. */
export const REVEAL_MARGIN = 16;

/**
 * How far the page has to scroll (positive = down, negative = up, 0 = leave it) so the whole box is on screen and not under the dock.
 * `dockTop` is the top edge of the dock when it floats over the page (sticky / fixed), or null when it does not cover anything.
 * A box that fits is centred in the free area; a box taller than the free area gets its top edge in view.
 */
export function revealDelta(box: Span, viewHeight: number, dockTop: number | null, margin = REVEAL_MARGIN): number {
  const floor = dockTop === null ? viewHeight : Math.min(viewHeight, dockTop);
  const lo = margin;
  const hi = floor - margin;
  if (box.top >= lo && box.bottom <= hi) return 0;
  const free = hi - lo;
  const h = box.bottom - box.top;
  if (h >= free) return box.top - lo;
  return box.top - (lo + (free - h) / 2);
}

/** The few things of an element that waiting for the opening needs (so a test can hand in a fake). */
export type FoldLike = {
  addEventListener(type: string, fn: (e: Event) => void): void;
  removeEventListener(type: string, fn: (e: Event) => void): void;
  /** CSS transitions and animations running on it right now (the browser's getAnimations()). */
  getAnimations(): readonly object[];
};

export type FoldDeps = {
  reducedMotion: boolean;
  nextFrame: (fn: () => void) => void;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (t: unknown) => void;
};

/** Longest we wait for the opening before scrolling anyway (the transition is 0.4 s). */
export const FOLD_WAIT_MS = 900;

/**
 * Resolves when the fold is open: on `transitionend` of its rows (or `transitioncancel`), at once under reduced motion or when nothing
 * is opening (already open), and at the latest after FOLD_WAIT_MS. Never rejects.
 */
export function foldSettled(fold: FoldLike | null, deps: FoldDeps): Promise<void> {
  return new Promise<void>((resolve) => {
    if (!fold || deps.reducedMotion) {
      resolve();
      return;
    }
    let done = false;
    let timer: unknown = null;
    const finish = () => {
      if (done) return;
      done = true;
      fold.removeEventListener("transitionend", onEnd);
      fold.removeEventListener("transitioncancel", onEnd);
      if (timer !== null) deps.clearTimer(timer);
      resolve();
    };
    const onEnd = (e: Event) => {
      const ev = e as Event & { propertyName?: string; target: unknown };
      if (ev.target === (fold as unknown) && (ev.propertyName === undefined || ev.propertyName === "grid-template-rows")) finish();
    };
    fold.addEventListener("transitionend", onEnd);
    fold.addEventListener("transitioncancel", onEnd);
    timer = deps.setTimer(finish, FOLD_WAIT_MS);
    // one frame later the browser has started the transition (if there is one): none running = already open, no event will come
    deps.nextFrame(() => {
      if (!fold.getAnimations().some((a) => (a as { transitionProperty?: string }).transitionProperty === "grid-template-rows")) finish();
    });
  });
}
