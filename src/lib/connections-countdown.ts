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
  /** `daysLeft` is whole days, rounded UP (6 days 3 hours left = "7 days"), so "amber at 7 days" and the number on screen agree. */
  | { kind: "ok" | "amber" | "red"; daysLeft: number; ends: Date }
  /** The login is not active, or its end date has passed. */
  | { kind: "ended"; ends: Date | null };

export function loginCountdown(input: { status: string; hardExpiresAt: Date | null; now: Date }): Countdown {
  const ends = input.hardExpiresAt && !Number.isNaN(input.hardExpiresAt.getTime()) ? input.hardExpiresAt : null;
  if (input.status !== "active") return { kind: "ended", ends };
  if (!ends) return { kind: "no_date" };
  const left = ends.getTime() - input.now.getTime();
  // The health job flips the row within 5 minutes of the date; until then the date itself is the truth.
  if (left <= 0) return { kind: "ended", ends };
  const daysLeft = Math.ceil(left / DAY_MS);
  return { kind: daysLeft <= RED_FROM_DAYS_LEFT ? "red" : daysLeft <= AMBER_FROM_DAYS_LEFT ? "amber" : "ok", daysLeft, ends };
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

/** "Login ends in 41 days (Mon, 1 Feb 2027, 14:20 IST)"; in the last day "Login ends in 1 day (...)", the date carrying the hour. */
export function endsInText(c: { daysLeft: number; ends: Date }, timeZone: string): string {
  return `Login ends in ${daysWord(c.daysLeft)} (${endDateText(c.ends, timeZone)})`;
}
