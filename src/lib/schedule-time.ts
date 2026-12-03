// "22:00 in my time zone" -> one UTC instant. The ONLY place that does this conversion.
//
// What is stored: a UTC instant (post_variants.scheduled_at) and the IANA zone the user
// picked it in (scheduled_timezone). The worker only compares instants; the zone is for
// showing the time back and for the record. No library: `Intl` knows every zone's rules.
//
// The two awkward days of a year, decided ONCE here (work/builder/m3-design.md, section 1):
//   * GAP (the wall time does not exist: 02:30 when clocks jump 02:00 -> 03:00):
//       move FORWARD by the length of the gap, i.e. use the offset from BEFORE the change.
//       02:30 -> 03:30 local. Never earlier, never an error.
//   * OVERLAP (the wall time happens twice: 01:30 when clocks go 02:00 -> 01:00):
//       the FIRST occurrence (the earlier instant, still on summer time).
// The schedule form shows the result before saving, and the server recomputes it, so
// what the user sees is what is stored.
//
// This file is also imported by the browser (the live "= ... UTC" preview), so it must
// stay free of Node-only APIs.

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** The furthest ahead a post may be scheduled: a typo guard (2062 instead of 2026). */
export const MAX_SCHEDULE_AHEAD_DAYS = 366;

const formatters = new Map<string, Intl.DateTimeFormat>();

function wallFormatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

export function isValidTimeZone(timeZone: string): boolean {
  if (!timeZone || timeZone.length > 64) return false;
  try {
    wallFormatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

type Wall = { y: number; mo: number; d: number; h: number; mi: number };

/** The wall clock in `timeZone` at `instantMs`, as milliseconds-since-epoch-if-it-were-UTC. */
function wallAsUtcMs(instantMs: number, timeZone: string): number {
  const parts = wallFormatter(timeZone).formatToParts(new Date(Math.floor(instantMs / 1000) * 1000));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
}

/** Minutes the zone is ahead of UTC at that instant (India: 330, New York in summer: -240). */
export function offsetMinutesAt(instantMs: number, timeZone: string): number {
  return Math.round((wallAsUtcMs(instantMs, timeZone) - Math.floor(instantMs / 1000) * 1000) / MINUTE);
}

const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/;

/** "2026-03-08T02:30" (what <input type="datetime-local"> sends) -> its parts, or null. */
export function parseLocal(local: string): Wall | null {
  const m = LOCAL_RE.exec(local.trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1, 6).map(Number);
  // Reject 2026-02-30 and 25:00: build it and read it back.
  const check = new Date(Date.UTC(y, mo - 1, d, h, mi));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d || check.getUTCHours() !== h || check.getUTCMinutes() !== mi) {
    return null;
  }
  return { y, mo, d, h, mi };
}

const pad = (n: number) => String(n).padStart(2, "0");
const wallToString = (ms: number) => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
};

/** The wall clock of an instant in a zone, as "YYYY-MM-DDTHH:mm" (what datetime-local wants). */
export function wallInZone(instant: Date, timeZone: string): string {
  return wallToString(wallAsUtcMs(instant.getTime(), timeZone));
}

export type Resolution =
  | {
      ok: true;
      utc: Date;
      timeZone: string;
      /** normal = the wall time exists once; gap/overlap = one of the two DST cases. */
      kind: "normal" | "gap" | "overlap";
      /** What the clock on the wall shows at that instant (differs from the input only in a gap). */
      resolvedLocal: string;
      /** A plain sentence for the user when kind is not "normal". */
      note: string | null;
    }
  | { ok: false; code: "bad_time" | "bad_zone"; message: string };

export function resolveLocalTime(local: string, timeZone: string): Resolution {
  if (!isValidTimeZone(timeZone)) {
    return { ok: false, code: "bad_zone", message: `"${timeZone.slice(0, 40)}" is not a time zone name Spectravo knows. Use a name like Asia/Kolkata or America/New_York.` };
  }
  const w = parseLocal(local);
  if (!w) {
    return { ok: false, code: "bad_time", message: "Pick a date and a time." };
  }
  const target = Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi);
  const inputLocal = wallToString(target);

  // The offset a day before and a day after bracket any single DST change.
  const before = offsetMinutesAt(target - DAY, timeZone);
  const after = offsetMinutesAt(target + DAY, timeZone);
  const valid = new Set<number>();
  for (const off of new Set([before, after])) {
    const candidate = target - off * MINUTE;
    if (offsetMinutesAt(candidate, timeZone) === off) valid.add(candidate);
  }

  if (valid.size === 0) {
    // GAP: apply the offset from BEFORE the change, which lands after the gap.
    const utc = new Date(target - before * MINUTE);
    const resolvedLocal = wallInZone(utc, timeZone);
    return {
      ok: true,
      utc,
      timeZone,
      kind: "gap",
      resolvedLocal,
      note: `${inputLocal.replace("T", " ")} does not exist on that day in ${timeZone} (the clocks jump forward), so it will go out at ${resolvedLocal.replace("T", " ")}.`,
    };
  }
  if (valid.size === 2) {
    // OVERLAP: the first of the two occurrences.
    const utc = new Date(Math.min(...valid));
    return {
      ok: true,
      utc,
      timeZone,
      kind: "overlap",
      resolvedLocal: inputLocal,
      note: `${inputLocal.replace("T", " ")} happens twice that day in ${timeZone} (the clocks go back). Spectravo uses the first one.`,
    };
  }
  return { ok: true, utc: new Date([...valid][0]), timeZone, kind: "normal", resolvedLocal: inputLocal, note: null };
}

export type FutureCheck = { ok: true } | { ok: false; code: "in_the_past" | "too_far"; message: string };

/** A scheduled time must be in the future, and not absurdly far away. `now` is injectable for tests. */
export function checkScheduleWindow(utc: Date, now: Date = new Date()): FutureCheck {
  if (utc.getTime() <= now.getTime()) {
    return { ok: false, code: "in_the_past", message: "That time has already passed. Pick a time in the future, or use Post now." };
  }
  if (utc.getTime() > now.getTime() + MAX_SCHEDULE_AHEAD_DAYS * DAY) {
    return { ok: false, code: "too_far", message: `That is more than ${MAX_SCHEDULE_AHEAD_DAYS} days away. Check the year.` };
  }
  return { ok: true };
}

// ---- showing times back to the user -------------------------------------------------

/** "Sun, 8 Mar 2026, 03:30" in that zone. Falls back to UTC if the zone name is bad. */
export function formatInZone(instant: Date, timeZone: string | null): string {
  const zone = timeZone && isValidTimeZone(timeZone) ? timeZone : "UTC";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(instant);
}

/** "2026-03-08 07:30 UTC" */
export function formatUtc(instant: Date): string {
  const iso = instant.toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}
