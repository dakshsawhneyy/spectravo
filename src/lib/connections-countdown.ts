// How long a saved login has left, in words a person can act on (M5a slice A4, design 5a). Pure: the caller passes `now`.
//
// LinkedIn gives a login that lasts about 60 days and no way to renew it without the person (a0-facts: "design says ~60 days, no refresh
// token (VERIFIED earlier from docs, not by this run)"). So the Settings card counts down, turns amber when 7 days are left and red when
// 1 day is left (day 59 of 60), and says "Reconnect" once it has ended. This file only DISPLAYS that. The push alert (ntfy/Discord) at 7 and 1 days
// is a separate slice (C1), and the pausing of posts when the date passes is the health job's (A3): nothing here writes anything.
import { formatInZone, isValidTimeZone } from "@/lib/schedule-time";

/** Platforms whose login has an end date a person must act on. Bluesky renews itself and X has a refresh token: no countdown for them. */
export const COUNTDOWN_PLATFORMS: readonly string[] = ["linkedin"];

/** Amber from this many days left, red from this many (design 5a: "amber from day 53 (7 days left), red from day 59"). */
export const AMBER_FROM_DAYS_LEFT = 7;
export const RED_FROM_DAYS_LEFT = 1;

const DAY_MS = 86_400_000;

export type Countdown =
  /** The login is active but no end date is stored (never invent one). */
  | { kind: "no_date" }
  /**
   * `kind` (the colour) follows the EXACT time left: `daysLeft` is whole 24-hour days rounded UP (6 days 3 hours left = 7), so amber at 7 days and
   * red at 1 day are exact to the millisecond. `calendarDays` is what the WORDS say (S-169 L2): the number of calendar days between today's date and
   * the end date in the person's zone (0 = today, 1 = tomorrow), so the count can never disagree with the date printed beside it.
   */
  | { kind: "ok" | "amber" | "red"; daysLeft: number; calendarDays: number; ends: Date }
  /** The login is not active, or its end date has passed. */
  | { kind: "ended"; ends: Date | null };

const dayFormatters = new Map<string, Intl.DateTimeFormat>();
/** The calendar date (as whole days since 1970-01-01) of an instant in a zone: the same zone and the same calendar the printed date uses. */
function calendarDay(instant: Date, zone: string): number {
  let f = dayFormatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", { timeZone: zone, year: "numeric", month: "numeric", day: "numeric" });
    dayFormatters.set(zone, f);
  }
  const parts = f.formatToParts(instant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(get("year"), get("month") - 1, get("day")) / DAY_MS;
}

/** Calendar days from today's date to the end date, in the person's zone (a bad zone falls back to UTC, as the printed date does). A 23- or 25-hour day is still one day. */
export function calendarDaysBetween(now: Date, ends: Date, timeZone: string): number {
  const zone = isValidTimeZone(timeZone) ? timeZone : "UTC";
  return calendarDay(ends, zone) - calendarDay(now, zone);
}

export function loginCountdown(input: { status: string; hardExpiresAt: Date | null; now: Date; timeZone?: string }): Countdown {
  const ends = input.hardExpiresAt && !Number.isNaN(input.hardExpiresAt.getTime()) ? input.hardExpiresAt : null;
  if (input.status !== "active") return { kind: "ended", ends };
  if (!ends) return { kind: "no_date" };
  const left = ends.getTime() - input.now.getTime();
  // The health job flips the row within 5 minutes of the date; until then the date itself is the truth.
  if (left <= 0) return { kind: "ended", ends };
  const daysLeft = Math.ceil(left / DAY_MS);
  const calendarDays = calendarDaysBetween(input.now, ends, input.timeZone ?? "UTC");
  return { kind: daysLeft <= RED_FROM_DAYS_LEFT ? "red" : daysLeft <= AMBER_FROM_DAYS_LEFT ? "amber" : "ok", daysLeft, calendarDays, ends };
}

/** "IST" for India (the runtime says "GMT+5:30"), "UTC" for UTC, else what the runtime calls it ("GMT+1", "CET"). */
export function zoneLabel(zone: string, at: Date): string {
  const z = isValidTimeZone(zone) ? zone : "UTC";
  if (z === "Asia/Kolkata" || z === "Asia/Calcutta") return "IST";
  if (z === "UTC") return "UTC";
  const part = new Intl.DateTimeFormat("en-GB", { timeZone: z, timeZoneName: "short" }).formatToParts(at).find((p) => p.type === "timeZoneName");
  return part?.value ?? z;
}

/** "Mon, 1 Feb 2027, 14:20 IST": the date a login ends, in the person's own zone, with the zone named. */
export function endDateText(ends: Date, timeZone: string): string {
  return `${formatInZone(ends, timeZone)} ${zoneLabel(timeZone, ends)}`;
}

export const daysWord = (n: number) => `${n} day${n === 1 ? "" : "s"}`;

/** "today", "tomorrow" or "in 5 days": the ONE place that turns calendar days into words (the card, the banner and the connect page all use it). */
export function whenWords(calendarDays: number): string {
  return calendarDays <= 0 ? "today" : calendarDays === 1 ? "tomorrow" : `in ${daysWord(calendarDays)}`;
}

/** "Login ends in 41 days (Mon, 1 Feb 2027, 14:20 IST)"; "Login ends tomorrow (...)"; "Login ends today (...)". The date carries the hour. */
export function endsInText(c: { calendarDays: number; ends: Date }, timeZone: string): string {
  return `Login ends ${whenWords(c.calendarDays)} (${endDateText(c.ends, timeZone)})`;
}
