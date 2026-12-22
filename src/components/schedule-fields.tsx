"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import { formatUtc, isValidTimeZone, resolveLocalTime } from "@/lib/schedule-time";

// The date/time + time zone part of the "change the time" / "schedule again" forms on the post page.
//
// The user types a wall-clock time ("22:00") in a zone; below the inputs we show what that means
// in UTC, and warn about the two awkward DST cases. The SERVER recomputes everything with the same
// function (src/lib/schedule-time.ts) and is the only authority: this is just a preview, so the
// user can see what will be saved before pressing the button.
// (Styled by `.sf` in src/app/sv/sv-pages.css, the composer look.)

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
    <div className="sf">
      <div className="flex">
        <label htmlFor={`${idPrefix}-when`}>
          Date and time
          <input id={`${idPrefix}-when`} name="localDateTime" type="datetime-local" required value={local} onChange={(e) => setLocal(e.target.value)} />
        </label>
        <label htmlFor={`${idPrefix}-zone`}>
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
          />
          <datalist id={`${idPrefix}-zones`}>
            {zones.map((z) => (
              <option key={z} value={z} />
            ))}
          </datalist>
        </label>
      </div>
      <p aria-live="polite" data-testid="schedule-preview">
        {preview === null ? "Pick a date and time." : preview.ok ? `That is ${formatUtc(preview.utc)}.${preview.note ? ` ${preview.note}` : ""}` : preview.message}
      </p>
    </div>
  );
}
