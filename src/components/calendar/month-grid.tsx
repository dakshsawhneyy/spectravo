import Link from "next/link";
import { CalKeys } from "@/components/calendar/cal-keys";
import { CalChipView } from "@/components/calendar/chip";
import { PIcon } from "@/components/sv/icons";
import { LoginFlag } from "@/components/calendar/week-grid";
import { countWords, dayCountWords, dayLong, dayVisible, laneCountWords, laneNoneShownWords, MONTH_DOT_LIMIT, weekdayShort, type CalChip, type MonthCell, type MonthGrid, type MonthRange } from "@/lib/week-view-calendar";

/**
 * What a day link says to a screen reader: first what is drawn on it (the number, and the month word on the first of a month; WCAG 2.5.3 Label in Name, S-197 L3),
 * then the date, today, and how much is on it: the day's true number, not the number of chips drawn, and in LINES (one per platform of a post) where that is
 * not the number of posts ("4 posts, 7 lines", S-200 N2).
 */
function dayWords(cell: MonthCell): string {
  return `${dayVisible(cell.num, cell.monthWord)}, ${dayLong(cell.ymd)}${cell.isToday ? ", today" : ""}: ${cell.count === 0 ? "nothing planned" : countWords(cell.count, cell.posts)}`;
}

// The month: whole weeks, Monday first (S-188). A day shows up to three chips and "+N more", which opens that day below the grid (?day=). On a phone the chips
// are not drawn: each day is a number with one coloured dot per post, and tapping it opens the day below the grid.
export function MonthGridView({ grid, range, dayHrefs, selected }: { grid: MonthGrid; range: MonthRange; /** the address that opens each day, by date */ dayHrefs: Record<string, string>; selected: string | null }) {
  const dayIndex = new Map(range.days.map((d, i) => [d, i]));
  return (
    <CalKeys weekStep={7}>
      <div className="cal-month" role="group" aria-label={`Your posts, ${range.label}`} data-testid="cal-month">
        <div className="cal-mhead" aria-hidden="true">
          {range.weeks[0].map((d) => (
            <span key={d}>{weekdayShort(d)}</span>
          ))}
        </div>
        {grid.weeks.map((week) => (
          <div key={week[0].ymd} className="cal-mweek">
            {week.map((cell) => (
              <div
                key={cell.ymd}
                className="cal-mcell"
                id={`day-${cell.ymd}`}
                data-today={cell.isToday ? "true" : undefined}
                data-out={cell.inMonth ? undefined : "true"}
                data-selected={selected === cell.ymd ? "true" : undefined}
                data-count={cell.count}
                data-testid="cal-mday"
                data-ymd={cell.ymd}
              >
                <Link className="cal-mday" href={dayHrefs[cell.ymd]} aria-label={dayWords(cell)} aria-current={selected === cell.ymd ? "true" : undefined} prefetch={false} scroll={false}>
                  <span className="cal-dn num">{cell.num}</span>{" "}
                  {cell.monthWord ? <span className="cal-mo">{cell.monthWord}</span> : null}
                  <span className="cal-dots" aria-hidden="true">
                    {cell.chips.slice(0, MONTH_DOT_LIMIT).map((c) => (
                      <i key={c.key} data-state={c.state} data-late={c.late ? "true" : undefined} data-check={c.needsCheck ? "true" : undefined} />
                    ))}
                    {cell.count > MONTH_DOT_LIMIT ? <b>+</b> : null}
                  </span>
                  {cell.marker ? <span className="cal-dot-li" aria-hidden="true"><PIcon id="linkedin" /></span> : null}
                </Link>
                {cell.marker ? <LoginFlag marker={cell.marker} /> : null}
                <div className="cal-mchips">
                  {cell.shown.map((c) => (
                    <CalChipView key={c.key} chip={c} dayIndex={dayIndex.get(cell.ymd)} />
                  ))}
                  {cell.more > 0 ? (
                    <Link className="cal-more" href={dayHrefs[cell.ymd]} data-testid="cal-more" prefetch={false} scroll={false}>
                      +{cell.more} more<span className="sr-only"> on {dayLong(cell.ymd)}</span>
                    </Link>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </CalKeys>
  );
}

/** The day opened under the month grid: the posts of that day, in time order, as wide chips. `matched` is how many lines the day really has (up to the cap all of them are listed); `posts` how many posts those are (null = not known). */
export function DayPanel({ ymd, chips, matched, posts, marker, weekHref, closeHref, emptyWords }: { ymd: string; chips: readonly CalChip[]; matched: number; posts: number | null; marker: MonthCell["marker"]; weekHref: string; closeHref: string; emptyWords: string }) {
  return (
    <section className="cal-panel" id="cal-day" aria-labelledby="cal-day-h" data-testid="cal-day-panel" data-ymd={ymd}>
      <div className="cal-panel-head">
        <h2 id="cal-day-h" className="cal-h">{dayLong(ymd)}</h2>
        <span className="note-line" data-testid="cal-day-count">{dayCountWords(matched, chips.length, posts)}</span>
        <span className="sp" />
        <Link className="link-btn" href={weekHref} prefetch={false}>See this week</Link>
        <Link className="link-btn" href={closeHref} prefetch={false} scroll={false}>Close</Link>
      </div>
      {marker ? <LoginFlag marker={marker} /> : null}
      {matched === 0 && chips.length === 0 ? (
        <p className="empty">{emptyWords}</p>
      ) : (
        <ul className="cal-plist">
          {chips.map((c) => (
            <li key={c.key}>
              <CalChipView chip={c} arrows={false} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Posts that belong to no day on screen (carried from before, or paused until later). Shown above the grid with their date, never moved onto a day.
 * `count` is how many there really are, counted by the database in the same query as the lines (the month and the week read only the newest few). It is the
 * lane's own number, never a week-wide flag (S-219 N5); when it is more than the chips, the lane says so with the true numbers. When not one line was read, the lane
 * still shows and says how many are not shown.
 */
export function OutsideLane({ chips, count, unit }: { chips: readonly CalChip[]; count?: number; unit: "week" | "month" }) {
  const total = Math.max(count ?? 0, chips.length);
  if (total === 0) return null;
  const cut = chips.length < total;
  const none = chips.length === 0;
  const lead = `These are not on a day of this ${unit}`;
  return (
    <section className="cal-outside" aria-labelledby="cal-outside-h" data-testid="cal-outside">
      <div className="stack-gap">
        <h2 className="sec" id="cal-outside-h">From other days <span className="note-line" data-testid="cal-outside-count">({laneCountWords(chips.length, total)})</span></h2>
        <p className="sec-sub">
          {none
            ? `${lead}. ${laneNoneShownWords(total)}`
            : cut
              ? `${lead}, so they are listed here with their own date. Only the newest are listed here.`
              : `${lead}, so they are listed here with their own date. Nothing is hidden.`}
        </p>
      </div>
      <ul className="cal-plist">
        {chips.map((c) => (
          <li key={c.key}>
            <CalChipView chip={c} arrows={false} dated />
          </li>
        ))}
      </ul>
    </section>
  );
}
