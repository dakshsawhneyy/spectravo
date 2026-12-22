// Arrow keys between the chips of the calendar (S-188). Pure: the page's small client script reads the chips from the page and asks this
// where the focus goes. Tab still walks every chip and every button in page order; the arrows are a shortcut, never the only way.
//
//   Left / Right  the nearest EARLIER / LATER day that has a chip, on the chip whose time is closest to the one you are on
//   Up / Down     the previous / next chip of the same day (in the month, past the last one, the same weekday of the next week)
//   Home / End    the first / last chip of the same day
// Enter is not here: a chip is a link, so Enter opens it by itself.

export type NavItem = { id: string; /** A whole number that grows with the date (the column of the week, or the day of the month grid). */ day: number; /** Minutes since midnight. */ minute: number };

export type NavKey = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown" | "Home" | "End";
export const NAV_KEYS: readonly string[] = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"];

export function isNavKey(key: string): key is NavKey {
  return NAV_KEYS.includes(key);
}

function closest(items: readonly NavItem[], minute: number): NavItem {
  let best = items[0];
  for (const it of items) if (Math.abs(it.minute - minute) < Math.abs(best.minute - minute)) best = it;
  return best;
}

/** The chips of the same weekday in the nearest week (up or down, `step` days apart) that has any; null if none, or when there is no week step (the week grid). */
function sameWeekday(items: readonly NavItem[], day: number, step: number): NavItem[] | null {
  if (step === 0) return null;
  const last = Math.max(...items.map((i) => i.day));
  for (let d = day + step; d >= 0 && d <= last; d += step) {
    const hit = items.filter((i) => i.day === d);
    if (hit.length > 0) return hit;
  }
  return null;
}

/** `items` are all the chips on screen, in page order (day by day, time by time). `weekStep` = how many `day` numbers make a week
 * (7 in the month grid, where Down past the last chip of a day goes to the next week; 0 in the week grid, where it stops). Returns the id of the chip to focus,
 * or null when the key does not move anywhere (the focus stays).
 */
export function nextChip(items: readonly NavItem[], currentId: string | null, key: string, weekStep = 0): string | null {
  if (!isNavKey(key) || items.length === 0) return null;
  const cur = currentId ? items.find((i) => i.id === currentId) : undefined;
  if (!cur) return items[0].id; // nothing focused yet: the first chip
  const sameDay = items.filter((i) => i.day === cur.day);
  const at = sameDay.findIndex((i) => i.id === cur.id);
  if (key === "Home") return sameDay[0].id === cur.id ? null : sameDay[0].id;
  if (key === "End") return sameDay[sameDay.length - 1].id === cur.id ? null : sameDay[sameDay.length - 1].id;
  if (key === "ArrowUp") {
    if (at > 0) return sameDay[at - 1].id;
    const above = sameWeekday(items, cur.day, -weekStep);
    return above ? above[above.length - 1].id : null;
  }
  if (key === "ArrowDown") {
    if (at < sameDay.length - 1) return sameDay[at + 1].id;
    const below = sameWeekday(items, cur.day, weekStep);
    return below ? below[0].id : null;
  }
  // Left / Right
  const days = [...new Set(items.map((i) => i.day))].sort((a, b) => a - b);
  const wanted = key === "ArrowRight" ? days.find((d) => d > cur.day) : [...days].reverse().find((d) => d < cur.day);
  if (wanted === undefined) return null;
  return closest(items.filter((i) => i.day === wanted), cur.minute).id;
}
