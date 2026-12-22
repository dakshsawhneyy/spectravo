// S-108 F1, kept in v3: after "Trim it" the platform's own box must be SEEN, not only focused. The composer focuses it without the
// browser's own scroll, waits until the redrawn layout is in place, THEN scrolls (only if the box is not already fully in view and
// clear of the bottom bar). No React and no layout reads in the decision itself.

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
