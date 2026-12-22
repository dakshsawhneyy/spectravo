import Link from "next/link";
import { redirect } from "next/navigation";
import { MonthCalendar, WeekCalendar } from "@/components/calendar/calendar-screen";
import { CalSwitch } from "@/components/calendar/toolbar";
import { Icon } from "@/components/sv/icons";
import { ExportCard, EXPORT_CARD_ID } from "@/components/sv/export-links";
import { SvShell, whoIs } from "@/components/sv/sv-shell";
import { WeekSectionView } from "@/components/sv/week-list";
import { getCurrentUser } from "@/lib/auth";
import { getPool } from "@/lib/db";
import { MAX_ATTEMPTS } from "@/lib/retry-policy";
import { missedGraceSeconds } from "@/lib/schedule-policy";
import { isValidTimeZone } from "@/lib/schedule-time";
import { loadWeek, WEEK_ROW_LIMIT } from "@/lib/week-load";
import { loadDay, loadMonth, monthWindow } from "@/lib/month-load";
import { FIRST_STEPS, WEEK_SECTIONS, buildWeek, laterLine, mondayOf, visibleSections, weekRange, weekTopLines, type WeekRange } from "@/lib/week-view";
import {
  attentionCutLine,
  attentionWeeks,
  buildMonthGrid,
  buildWeekGrid,
  byMoment,
  calHref,
  cutLine,
  dayAndTime,
  hasMovingChip,
  laterAfterMonth,
  loginMarker,
  monthRange,
  parseView,
  selectedDayOf,
  startOfDay,
  switchTargets,
  toChip,
  type CalChip,
} from "@/lib/week-view-calendar";
import { loadLoginEnds } from "@/lib/week-view-load";
import "@/app/sv/sv-calendar.css";

export const dynamic = "force-dynamic";

type Query = { view?: string | string[]; week?: string | string[]; month?: string | string[]; day?: string | string[] };
const one = (v: string | string[] | undefined): string | null => (typeof v === "string" ? v : null);

// /week (M6 S-146; the calendar is S-188): Week and Month are calendars, List is the M6 screen (what is going out, what went out, what broke, what was missed).
// ?view=week (the default) | month | list. Read-only: no form, no Server Action and no write on this page; the post page has the actions.
// The rows are the SAME for all three views: loadWeek (src/lib/week-load.ts) is asked for the days on screen, and every state word comes from describeVariant
// (src/lib/status.ts) through toWeekRow. The grids and their words are in src/lib/week-view-calendar.ts (pure, tested) and src/components/calendar/.
export default async function WeekPage({ searchParams }: { searchParams: Promise<Query> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const q = await searchParams;
  const view = parseView(one(q.view));

  const u = await getPool().query("select display_name, timezone from users where id = $1 and workspace_id = $2", [user.userId, user.workspaceId]);
  const stored = (u.rows[0]?.timezone as string | undefined) ?? "UTC";
  const timeZone = isValidTimeZone(stored) ? stored : "UTC";
  const who = whoIs(user.email, (u.rows[0]?.display_name as string | null) ?? null);
  const now = new Date();
  const today = dayAndTime(now, timeZone).ymd;
  const currentMonday = weekRange({ now, timeZone }).monday;
  const nowKey = { monday: currentMonday, month: today.slice(0, 7) };
  const graceMinutes = Math.round(missedGraceSeconds() / 60);
  const opts = { timeZone, now, graceMinutes, maxAttempts: MAX_ATTEMPTS };

  if (view === "week") {
    const range = weekRange({ now, timeZone, param: one(q.week) });
    const data = await loadWeek(user.workspaceId, range, now);
    const logins = await loadLoginEnds(user.workspaceId);
    const marker = loginMarker(logins.find((l) => l.platform === "linkedin") ?? null, now, timeZone);
    const grid = buildWeekGrid({ rows: data.rows, range, now, opts, marker, cut: data.truncated });
    const chips: CalChip[] = [...grid.columns.flatMap((c) => c.chips), ...grid.outside];
    const targets = switchTargets({ view, monday: range.monday, month: nowKey.month, today });
    return (
      <SvShell active="week" user={who}>
        <Hero word="week" />
        <WeekCalendar
          range={range}
          grid={grid}
          targets={targets}
          nowKey={nowKey}
          lines={weekTopLines(buildWeek(data.rows, opts))}
          listHref={calHref(targets.list, nowKey)}
          later={laterLine(data.later)}
          truncatedLine={data.truncated ? <CutWords data={data} tense={range.tense} /> : null}
          attentionCut={data.attentionCut}
          hasAnyPost={data.hasAnyPost}
          moving={hasMovingChip(chips)}
          marker={marker}
        />
        <ExportCard />
      </SvShell>
    );
  }

  if (view === "month") {
    const range = monthRange({ now, timeZone, param: one(q.month) ?? one(q.day) });
    const selected = selectedDayOf(one(q.day), range);
    const win = monthWindow(range, (ymd) => startOfDay(ymd, timeZone));
    // The month has its own loader (src/lib/month-load.ts): counts from the database for the whole window, only the first few chips of each day, every row that can
    // need you for the lines at the top, and the whole opened day. It never depends on the week's 300-line cap (S-192 F1).
    const [data, opened, logins] = await Promise.all([loadMonth(user.workspaceId, win, now), selected ? loadDay(user.workspaceId, win, selected) : Promise.resolve(null), loadLoginEnds(user.workspaceId)]);
    const marker = loginMarker(logins.find((l) => l.platform === "linkedin") ?? null, now, timeZone);
    const grid = buildMonthGrid({ rows: data.rows, range, opts, marker, counts: data.counts, postCounts: data.postCounts, outsideCount: data.outsideCount });
    const cells = grid.weeks.flat();
    const needing = buildWeek(data.attention, opts);
    const chips: CalChip[] = [...cells.flatMap((c) => c.chips), ...grid.outside];
    const targets = switchTargets({ view, monday: currentMonday, month: range.month, today, selectedDay: selected });
    const selectedCell = selected ? cells.find((c) => c.ymd === selected) : undefined;
    const selectedChips = (opened?.rows ?? []).map((r) => toChip(r, opts)).sort(byMoment);
    return (
      <SvShell active="week" user={who}>
        <Hero word="month" />
        <MonthCalendar
          range={range}
          grid={grid}
          targets={targets}
          nowKey={nowKey}
          lines={weekTopLines(needing)}
          weeks={attentionWeeks(needing, timeZone)}
          listHref={calHref(targets.list, nowKey)}
          later={laterAfterMonth(data.later)}
          truncatedLine={data.attentionMatched > data.attention.length ? <>{attentionCutLine(data.attention.length, data.attentionMatched)} <a className="link-btn" href={`#${EXPORT_CARD_ID}`}>Download everything</a> to see all of them.</> : null}
          hasAnyPost={data.hasAnyPost}
          moving={hasMovingChip([...chips, ...needing.coming])}
          selected={selected}
          selectedChips={selectedChips}
          selectedMatched={opened?.matched ?? 0}
          selectedPosts={opened?.postsMatched ?? 0}
          selectedMarker={selectedCell?.marker ?? null}
          weekOf={(ymd) => `${calHref({ view: "week", week: mondayOf(ymd) }, nowKey)}#day-${ymd}`}
        />
        <ExportCard />
      </SvShell>
    );
  }

  // ---- the list: the M6 screen as it was. Only its own links carry ?view=list, so "Earlier", "Later" and "This week" stay on the list. ----
  const range = weekRange({ now, timeZone, param: one(q.week) });
  const listAt = (monday: string) => calHref({ view: "list", week: monday }, nowKey);
  const targets = switchTargets({ view, monday: range.monday, month: nowKey.month, today });

  const data = await loadWeek(user.workspaceId, range, now);
  const sections = buildWeek(data.rows, opts);
  const total = WEEK_SECTIONS.reduce((n, s) => n + sections[s].length, 0);
  const { needs, unsure, looked } = weekTopLines(sections);
  const later = laterLine(data.later);

  return (
    <SvShell active="week" user={who}>
      <Hero word="week" />

      <div className="cal-switch-row">
        <CalSwitch view="list" targets={targets} now={nowKey} />
      </div>
      <nav className="wk-nav" aria-label="Choose a week">
        <div className="wk-title">
          <h2 className="sec" data-testid="week-label">{range.label}</h2>
          {range.isCurrent ? <span className="tchip" data-state="scheduled">This week</span> : null}
        </div>
        <div className="wk-steps">
          <Link className="btn btn-ghost btn-sm" href={listAt(range.prev)} data-testid="week-earlier"><Icon id="left" />Earlier</Link>
          {!range.isCurrent ? <Link className="btn btn-ghost btn-sm" href={listAt(currentMonday)} data-testid="week-today">This week</Link> : null}
          <Link className="btn btn-ghost btn-sm" href={listAt(range.next)} data-testid="week-later">Later<Icon id="right" /></Link>
        </div>
      </nav>
      <p className="note-line">
        Monday to Sunday, times in <strong>{timeZone}</strong>. One line per platform of each post. Change the time zone in <Link className="link-btn" href="/settings">Settings</Link>.
      </p>

      {data.truncated ? (
        <p className="note-line cal-cut" role="status" data-testid="week-truncated" style={{ marginTop: 18 }}>
          <CutWords data={data} tense={range.tense} />
        </p>
      ) : null}

      {needs ? (
        <p className="alert bad" role="status" data-testid="needs-you" style={{ marginTop: 18, marginBottom: 0 }}>
          <span>
            <strong>{needs}</strong>{" "}
            {sections.failed.length > 0 ? <a href="#week-failed">See failed</a> : null}
            {sections.failed.length > 0 && sections.missed.length > 0 ? " · " : null}
            {sections.missed.length > 0 ? <a href="#week-missed">See missed</a> : null}
            {(sections.failed.length > 0 || sections.missed.length > 0) && sections.paused.length > 0 ? " · " : null}
            {sections.paused.length > 0 ? <a href="#week-paused">See paused</a> : null}
            {sections.late.length > 0 ? (
              <>
                {sections.failed.length + sections.missed.length + sections.paused.length > 0 ? " · " : null}
                <a href="#week-late">See late</a>
              </>
            ) : null}
          </span>
        </p>
      ) : null}

      {looked ? (
        <p className="alert bad" role="status" data-testid="looked-not-seen" style={{ marginTop: 18, marginBottom: 0 }}>
          <span>
            <strong>{looked}</strong> <a href="#week-failed">See them</a>
          </span>
        </p>
      ) : null}

      {unsure ? (
        <p className="alert bad" role="status" data-testid="needs-check" style={{ marginTop: 18, marginBottom: 0 }}>
          <span>
            <strong>{unsure}</strong> <a href="#week-coming">See them</a>
          </span>
        </p>
      ) : null}

      {total === 0 && !data.hasAnyPost ? (
        <section className="card pad stack-gap" style={{ marginTop: 24 }} aria-labelledby="firstH" data-testid="week-first-steps">
          <h2 className="sec" id="firstH">Nothing here yet. This is how it works.</h2>
          <ol className="wk-first">
            {FIRST_STEPS.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
          <div><Link className="btn btn-primary" href="/compose"><Icon id="pencil" />Write your first post</Link></div>
        </section>
      ) : null}

      {visibleSections(sections).map((s) => (
        // Failed, Missed, Paused and Late are rows that need you: they are read first, so they were cut only when MORE than 300 of them exist (S-214 N4).
        // Coming up and Live also hold rows that do not need you: they were cut whenever the week was.
        <WeekSectionView key={s} section={s} rows={sections[s]} tense={range.tense} graceMinutes={graceMinutes} cut={s === "coming" || s === "live" ? data.truncated : data.attentionCut} />
      ))}

      {later ? (
        <p className="note-line wk-later" data-testid="week-later-line">
          {later} <Link className="link-btn" href={listAt(range.next)}>See next week</Link>
        </p>
      ) : null}
      <p className="note-line wk-later">Drafts and cancelled posts are not on this screen: they are on <Link className="link-btn" href="/">Posts</Link>.</p>
      <ExportCard />
    </SvShell>
  );
}

/** What the week's cut says (the grid and the list share it): how many were read of how many there are, which ones come first, and where to get everything. */
function CutWords({ data, tense }: { data: { rows: unknown[]; matched: number; attentionCut: boolean }; tense: WeekRange["tense"] }) {
  return (
    <>
      {cutLine(data.rows.length, data.matched, tense)}
      {data.attentionCut ? ` More than ${WEEK_ROW_LIMIT} lines need you, so the lines at the top count only the ones that were read.` : ""}{" "}
      <a className="link-btn" href={`#${EXPORT_CARD_ID}`}>Download everything</a> to see all of them.
    </>
  );
}

function Hero({ word }: { word: "week" | "month" }) {
  return (
    <section className="page-hero">
      <h1 className="mid">Your <em>{word}.</em></h1>
      <div className="tc-acts">
        <Link className="btn btn-primary" href="/compose"><Icon id="pencil" />Write a post</Link>
      </div>
    </section>
  );
}
