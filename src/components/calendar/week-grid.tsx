import { CalKeys } from "@/components/calendar/cal-keys";
import { CalChipView } from "@/components/calendar/chip";
import { PIcon } from "@/components/sv/icons";
import { DAY_CUT_WORDS, DAY_EMPTY_WORDS, dayLong, type LoginMarker, type WeekColumn, type WeekGrid } from "@/lib/week-view-calendar";

const hourWord = (h: number) => `${String(h).padStart(2, "0")}:00`;

/** "LinkedIn login ends 14:00": the day a login ends, in the hour it ends. Display only. */
export function LoginFlag({ marker }: { marker: LoginMarker }) {
  return (
    <p className="cal-flag" data-testid="login-ends" data-ended={marker.ended ? "true" : undefined}>
      <PIcon id="linkedin" />
      <span><strong>{marker.text}</strong> <span className="num">{marker.time}</span></span>
    </p>
  );
}

// The week as seven days with an hour axis (S-188). Each day is a column (a section in the page, so a screen reader and Tab go day by day); the hour rows are shared
// by all columns with a CSS subgrid. Below 1000 px the very same markup is laid out as a day-by-day agenda (see sv-calendar.css): no second copy of the chips.
export function WeekGridView({ grid, label }: { grid: WeekGrid; label: string }) {
  return (
    <CalKeys weekStep={0}>
      <div className="cal-week" style={{ "--cal-hours": grid.hours.length } as React.CSSProperties} role="group" aria-label={`Your posts, ${label}`} data-testid="cal-week">
        <div className="cal-axis" aria-hidden="true">
          <div className="cal-corner" />
          {grid.hours.map((h) => (
            <div key={h} className="cal-hr num">{hourWord(h)}</div>
          ))}
        </div>
        {grid.columns.map((col, i) => (
          <DayColumn key={col.ymd} col={col} index={i} hours={grid.hours} now={grid.now} cut={grid.cut} />
        ))}
      </div>
    </CalKeys>
  );
}

function DayColumn({ col, index, hours, now, cut }: { col: WeekColumn; index: number; hours: number[]; now: WeekGrid["now"]; cut: boolean }) {
  const empty = col.chips.length === 0 && !col.marker;
  return (
    <section className="cal-day" id={`day-${col.ymd}`} aria-labelledby={`day-${col.ymd}-h`} data-today={col.isToday ? "true" : undefined} data-weekend={index >= 5 ? "true" : undefined} data-empty={empty ? "true" : undefined} data-testid="cal-day" data-ymd={col.ymd}>
      <header className="cal-dh">
        <h3 id={`day-${col.ymd}-h`} className="cal-dh-t">
          <span className="cal-wd">{col.weekday}</span>
          <span className="cal-dn num">{col.num}</span>
          {col.monthWord ? <span className="cal-mo">{col.monthWord}</span> : null}
          <span className="sr-only">, {dayLong(col.ymd)}{col.isToday ? ", today" : ""}</span>
        </h3>
        {col.marker ? <span className="cal-dot-li" aria-hidden="true" title={col.marker.text}><PIcon id="linkedin" /></span> : null}
      </header>
      {hours.map((h) => {
        const chips = col.byHour.get(h) ?? [];
        const flag = col.marker && col.marker.hour === h ? col.marker : null;
        const nowHere = col.isToday && now && now.hour === h ? now : null;
        return (
          <div key={h} className="cal-cell" data-hour={h} data-has={chips.length > 0 || flag ? "true" : undefined}>
            {nowHere ? (
              <span className="cal-now" style={{ top: `${Math.round(nowHere.fraction * 100)}%` }} data-testid="cal-now" aria-hidden="true">
                <span className="sr-only">Now, <span className="num">{nowHere.time}</span></span>
              </span>
            ) : null}
            {flag ? <LoginFlag marker={flag} /> : null}
            {chips.map((c) => (
              <CalChipView key={c.key} chip={c} dayIndex={index} style={{ "--i": index } as React.CSSProperties} />
            ))}
          </div>
        );
      })}
      <p className="cal-none" data-testid={cut ? "cal-none-cut" : undefined}>{cut ? DAY_CUT_WORDS : DAY_EMPTY_WORDS}</p>
    </section>
  );
}
