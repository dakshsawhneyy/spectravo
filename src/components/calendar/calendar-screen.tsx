import Link from "next/link";
import { MonthGridView, DayPanel, OutsideLane } from "@/components/calendar/month-grid";
import { CalSwitch, CalToolbar } from "@/components/calendar/toolbar";
import { WeekGridView } from "@/components/calendar/week-grid";
import { Icon } from "@/components/sv/icons";
import type { WeekRange } from "@/lib/week-view";
import {
  calHref,
  emptyWords,
  DAY_EMPTY_WORDS,
  GRID_FIRST_STEPS,
  weekStartWords,
  type CalChip,
  type CalLocation,
  type CalView,
  type LoginMarker,
  type MonthGrid,
  type MonthRange,
  type TopLineWeeks,
  type WeekGrid,
  type WeekLink,
} from "@/lib/week-view-calendar";

type Targets = Record<CalView, CalLocation>;
type NowKey = { monday: string; month: string };
export type TopLines = { needs: string | null; unsure: string | null; looked: string | null };

/** At most this many weeks are linked from one line; more are said in words (the list has Earlier and Later). */
const MAX_WEEK_LINKS = 6;

/** "See them in the list": one link to the list, or (the month, S-197 L1) one link per week that holds what the line counted. */
function ListLinks({ weeks, listHref, weekHref }: { weeks?: WeekLink[]; listHref: string; weekHref?: (monday: string) => string }) {
  if (!weeks || !weekHref || weeks.length === 0) return <Link href={listHref}>See them in the list</Link>;
  const shown = weeks.slice(0, MAX_WEEK_LINKS);
  const rest = weeks.length - shown.length;
  return (
    <>
      See them in the list:{" "}
      {shown.map((w, i) => (
        <span key={w.monday}>
          {i > 0 ? ", " : null}
          <Link href={weekHref(w.monday)}>week of {weekStartWords(w.monday)}{weeks.length > 1 ? ` (${w.posts})` : ""}</Link>
        </span>
      ))}
      {rest > 0 ? `, and ${rest} more ${rest === 1 ? "week" : "weeks"} (use Earlier and Later in the list)` : null}
    </>
  );
}

/** The lines at the top that the list also has (what failed, what is not sure, what you looked for). Same sentences; the link goes to the list, where each one has its row. */
export function Attention({ lines, listHref, weeks, weekHref }: { lines: TopLines; listHref: string; /** The month: the weeks that hold what each line counted. */ weeks?: TopLineWeeks; weekHref?: (monday: string) => string }) {
  return (
    <>
      {lines.needs ? (
        <p className="alert bad" role="status" data-testid="needs-you" style={{ marginTop: 18, marginBottom: 0 }}>
          <span><strong>{lines.needs}</strong> <ListLinks weeks={weeks?.needs} listHref={listHref} weekHref={weekHref} /></span>
        </p>
      ) : null}
      {lines.looked ? (
        <p className="alert bad" role="status" data-testid="looked-not-seen" style={{ marginTop: 18, marginBottom: 0 }}>
          <span><strong>{lines.looked}</strong> <ListLinks weeks={weeks?.looked} listHref={listHref} weekHref={weekHref} /></span>
        </p>
      ) : null}
      {lines.unsure ? (
        <p className="alert bad" role="status" data-testid="needs-check" style={{ marginTop: 18, marginBottom: 0 }}>
          <span><strong>{lines.unsure}</strong> <ListLinks weeks={weeks?.unsure} listHref={listHref} weekHref={weekHref} /></span>
        </p>
      ) : null}
    </>
  );
}

function FirstSteps() {
  return (
    <section className="card pad stack-gap" style={{ marginTop: 24 }} aria-labelledby="firstH" data-testid="week-first-steps">
      <h2 className="sec" id="firstH">Nothing here yet. This is how it works.</h2>
      <ol className="wk-first">
        {GRID_FIRST_STEPS.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ol>
      <div><Link className="btn btn-primary" href="/compose"><Icon id="pencil" />Write your first post</Link></div>
    </section>
  );
}

/** "Showing the first 300 of 412 lines ..." at the TOP of a screen that did not read everything, so nobody reads the empty places below it as "nothing". */
function CutNote({ children }: { children: React.ReactNode }) {
  return children ? <p className="note-line cal-cut" role="status" data-testid="week-truncated">{children}</p> : null;
}

function Footnotes({ later, laterHref, laterText, moving }: { later: string | null; laterHref: string; laterText: string; moving: boolean }) {
  return (
    <>
      {later ? (
        <p className="note-line wk-later" data-testid="week-later-line">
          {later} <Link className="link-btn" href={laterHref}>{laterText}</Link>
        </p>
      ) : null}
      {moving ? <p className="note-line" data-testid="cal-refresh-note">A post is being sent or is being checked. This screen does not refresh by itself: reload it to see the latest.</p> : null}
      <p className="note-line cal-keys-tip">With the keyboard: Tab goes through everything. On a post, the arrow keys move to the next one and Enter opens it.</p>
      <p className="note-line wk-later">Drafts and cancelled posts are not on this screen: they are on <Link className="link-btn" href="/">Posts</Link>.</p>
    </>
  );
}

const showGrid = (total: number, hasAnyPost: boolean, marker: LoginMarker | null) => total > 0 || hasAnyPost || marker !== null;

export function WeekCalendar(props: {
  range: WeekRange;
  grid: WeekGrid;
  targets: Targets;
  nowKey: NowKey;
  lines: TopLines;
  listHref: string;
  later: string | null;
  truncatedLine: React.ReactNode;
  /** How many lines belong to no day of this week, read or not: the lane "From other days" holds only the newest of them when the week was cut (S-219 N5). */
  laneMatched: number;
  hasAnyPost: boolean;
  moving: boolean;
  marker: LoginMarker | null;
}) {
  const { range, grid, targets, nowKey } = props;
  const hrefOf = (monday: string) => calHref({ view: "week", week: monday }, nowKey);
  const empty = grid.total === 0;
  return (
    <>
      <CalToolbar title={range.label} isCurrent={range.isCurrent} currentWord="This week" prev={hrefOf(range.prev)} next={hrefOf(range.next)} today={hrefOf(nowKey.monday)} unit="week" zone={range.timeZone}>
        <CalSwitch view="week" targets={targets} now={nowKey} />
      </CalToolbar>
      {grid.now ? <p className="cal-jump"><a className="link-btn" href={`#day-${grid.now.day}`} data-testid="cal-jump">Go to today</a></p> : null}
      <CutNote>{props.truncatedLine}</CutNote>
      <Attention lines={props.lines} listHref={props.listHref} />
      {empty && !props.hasAnyPost ? <FirstSteps /> : null}
      {empty && props.hasAnyPost ? <p className="empty cal-empty" data-testid="cal-empty">{emptyWords("week", range.tense)}</p> : null}
      <OutsideLane chips={grid.outside} count={props.laneMatched} unit="week" />
      {showGrid(grid.total, props.hasAnyPost, props.marker) ? <WeekGridView grid={grid} label={range.label} /> : null}
      <Footnotes later={props.later} laterHref={hrefOf(range.next)} laterText="See next week" moving={props.moving} />
    </>
  );
}

export function MonthCalendar(props: {
  range: MonthRange;
  grid: MonthGrid;
  targets: Targets;
  nowKey: NowKey;
  lines: TopLines;
  listHref: string;
  later: string | null;
  truncatedLine: React.ReactNode;
  hasAnyPost: boolean;
  moving: boolean;
  selected: string | null;
  selectedChips: readonly CalChip[];
  /** How many lines the opened day really has (the panel lists up to a cap). */
  selectedMatched: number;
  /** How many posts those lines are (null = not known). */
  selectedPosts: number | null;
  selectedMarker: LoginMarker | null;
  /** The weeks of the list that hold what each line at the top counted (S-197 L1). */
  weeks?: TopLineWeeks;
  /** The address of the week that holds a day (for "See this week"). */
  weekOf: (ymd: string) => string;
}) {
  const { range, grid, nowKey } = props;
  const monthHref = (m: string, day?: string) => calHref({ view: "month", month: m, day }, nowKey);
  const dayHrefs = Object.fromEntries(range.days.map((d) => [d, `${monthHref(range.month, d)}#cal-day`]));
  const empty = grid.total === 0;
  return (
    <>
      <CalToolbar title={range.label} isCurrent={range.isThisMonth} currentWord="This month" prev={monthHref(range.prev)} next={monthHref(range.next)} today={monthHref(nowKey.month)} unit="month" zone={range.timeZone}>
        <CalSwitch view="month" targets={props.targets} now={nowKey} />
      </CalToolbar>
      <Attention lines={props.lines} listHref={props.listHref} weeks={props.weeks} weekHref={(monday) => calHref({ view: "list", week: monday }, nowKey)} />
      <CutNote>{props.truncatedLine}</CutNote>
      {empty && !props.hasAnyPost ? <FirstSteps /> : null}
      {empty && props.hasAnyPost ? <p className="empty cal-empty" data-testid="cal-empty">{emptyWords("month", range.tense)}</p> : null}
      <OutsideLane chips={grid.outside} count={grid.outsideCount} unit="month" />
      <MonthGridView grid={grid} range={range} dayHrefs={dayHrefs} selected={props.selected} />
      {props.selected ? (
        <DayPanel ymd={props.selected} chips={props.selectedChips} matched={props.selectedMatched} posts={props.selectedPosts} marker={props.selectedMarker} weekHref={props.weekOf(props.selected)} closeHref={monthHref(range.month)} emptyWords={DAY_EMPTY_WORDS} />
      ) : (
        <p className="note-line cal-tap-tip" data-testid="cal-tap-tip">Tap a day to see its posts.</p>
      )}
      <Footnotes later={props.later} laterHref={monthHref(range.next)} laterText="See next month" moving={props.moving} />
    </>
  );
}

