// UTC day arithmetic for the analytics reader: day and month limits are UTC (design R12), the screen converts for display only.

const DAY_MS = 86_400_000;

/** 00:00 UTC of the day `d` falls on. */
export function startOfUtcDay(d: Date): Date {
  return new Date(Math.floor(d.getTime() / DAY_MS) * DAY_MS);
}

/** `M(now)` of the design (5.3 step 6): the first 00:00 UTC strictly after `d`. */
export function nextUtcMidnight(d: Date): Date {
  return new Date(startOfUtcDay(d).getTime() + DAY_MS);
}

/** The UTC date of `d` as `YYYY-MM-DD` (the `account_snapshots.day` value). */
export function utcDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function sameUtcDay(a: Date, b: Date): boolean {
  return startOfUtcDay(a).getTime() === startOfUtcDay(b).getTime();
}

/** 00:00 UTC on the 1st of the month `d` falls in (the monthly cap is our own accounting window: the UTC calendar month, design 3.3). */
export function startOfUtcMonth(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}

/** 00:00 UTC on the 1st of the NEXT month (when a reached monthly cap lets reading start again, R12). */
export function nextUtcMonth(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
}
