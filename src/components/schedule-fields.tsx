"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import { formatUtc, isValidTimeZone, resolveLocalTime } from "@/lib/schedule-time";

// The date/time + time zone part of the schedule forms.
//
// The user types a wall-clock time ("22:00") in a zone; below the inputs we show what that means
// in UTC, and warn about the two awkward DST cases. The SERVER recomputes everything with the same
// function (src/lib/schedule-time.ts) and is the only authority: this is just a preview, so the
// user can see what will be saved before pressing the button.
const field =
  "w-full rounded-lg border border-input bg-background px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

// The browser's own zone and the list of zone names. A server render cannot know them, so they are
// read with useSyncExternalStore: the server (and the first client render) gets the fallback, the
// browser then gets the real values, with no hydration mismatch.
const noSubscription = () => () => {};
const NO_ZONES: string[] = [];
let zoneListCache: string[] | null = null;
const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const allZones = () => (zoneListCache ??= (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? NO_ZONES);

export function ScheduleFields({ defaultTimeZone, idPrefix = "s" }: { defaultTimeZone: string; idPrefix?: string }) {
  const fromBrowser = useSyncExternalStore(noSubscription, browserZone, () => "");
  const zones = useSyncExternalStore(noSubscription, allZones, () => NO_ZONES);
  // What the user typed wins; until then the browser's zone, then the account's saved one.
  const [typedZone, setTypedZone] = useState<string | null>(null);
  const timeZone = typedZone ?? (fromBrowser && isValidTimeZone(fromBrowser) ? fromBrowser : defaultTimeZone);
  const [local, setLocal] = useState("");

  const preview = useMemo(() => (local ? resolveLocalTime(local, timeZone) : null), [local, timeZone]);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <label className="flex min-w-48 flex-1 flex-col gap-1 text-xs text-muted-foreground" htmlFor={`${idPrefix}-when`}>
          Date and time
          <input
            id={`${idPrefix}-when`}
            name="localDateTime"
            type="datetime-local"
            required
            value={local}
            onChange={(e) => setLocal(e.target.value)}
            className={field}
          />
        </label>
        <label className="flex min-w-48 flex-1 flex-col gap-1 text-xs text-muted-foreground" htmlFor={`${idPrefix}-zone`}>
          Time zone
          <input
            id={`${idPrefix}-zone`}
            name="timeZone"
            required
            list={`${idPrefix}-zones`}
            value={timeZone}
            onChange={(e) => setTypedZone(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            className={field}
          />
          <datalist id={`${idPrefix}-zones`}>
            {zones.map((z) => (
              <option key={z} value={z} />
            ))}
          </datalist>
        </label>
      </div>
      <p className="text-xs text-muted-foreground" aria-live="polite" data-testid="schedule-preview">
        {preview === null
          ? "Pick a date and time."
          : preview.ok
            ? `That is ${formatUtc(preview.utc)}.${preview.note ? ` ${preview.note}` : ""}`
            : preview.message}
      </p>
    </div>
  );
}
