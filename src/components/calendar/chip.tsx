import Link from "next/link";
import { PIcon } from "@/components/sv/icons";
import { dayNumber, monthShort, weekdayShort, type CalChip } from "@/lib/week-view-calendar";

// One post on one platform, as a chip on the calendar (S-188): the platform mark, the time, the state word and the first line of the post.
// The state word is `chip.label`, which comes from describeVariant (src/lib/status.ts) through toWeekRow: the same words as the list and the post page.
// A chip is a link to the post page (/posts/<id>), where the actions are. This file writes nothing and has no state of its own.
export function CalChipView({ chip, dayIndex, dated = false, arrows = true, style }: { chip: CalChip; dayIndex?: number; dated?: boolean; /** Part of the arrow-key set of the grid (not for chips in the day panel or the lane above the grid). */ arrows?: boolean; style?: React.CSSProperties }) {
  const when = dated ? `${weekdayShort(chip.day)} ${dayNumber(chip.day)} ${monthShort(chip.day)}, ${chip.time}` : chip.time;
  return (
    <Link
      className="cal-chip"
      href={chip.openHref}
      data-testid="cal-chip"
      data-id={chip.key}
      data-state={chip.state}
      data-late={chip.late ? "true" : undefined}
      data-check={chip.needsCheck ? "true" : undefined}
      data-cal-chip={arrows ? "" : undefined}
      data-day={arrows && dayIndex !== undefined ? dayIndex : undefined}
      data-min={arrows ? chip.minute : undefined}
      aria-label={chip.sentence}
      title={`${chip.platformName}: ${chip.text}`}
      style={style}
    >
      <span className="cc-top">
        <span className="cc-plat">{chip.platform ? <PIcon id={chip.platform} /> : <span className="cc-unknown" aria-hidden="true" />}</span>
        <time className="cc-time num" dateTime={chip.at.toISOString()}>{when}</time>
        <span className="cc-state" data-testid="cal-state">{chip.label}</span>
      </span>
      <span className="cc-text">{chip.text}</span>
    </Link>
  );
}
