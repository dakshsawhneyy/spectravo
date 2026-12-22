import Link from "next/link";
import { redirect } from "next/navigation";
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
import { FIRST_STEPS, WEEK_SECTIONS, buildWeek, laterLine, visibleSections, weekHref, weekRange, weekTopLines } from "@/lib/week-view";

export const dynamic = "force-dynamic";

// /week (M6, S-146): what is going out, what went out, what broke, what was missed, for one week. Read-only: the post page has the actions.
// The words and the grouping are in src/lib/week-view.ts (pure, tested); the query is src/lib/week-load.ts.
export default async function WeekPage({ searchParams }: { searchParams: Promise<{ week?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const q = await searchParams;

  const u = await getPool().query("select display_name, timezone from users where id = $1 and workspace_id = $2", [user.userId, user.workspaceId]);
  const stored = (u.rows[0]?.timezone as string | undefined) ?? "UTC";
  const timeZone = isValidTimeZone(stored) ? stored : "UTC";
  const now = new Date();
  const range = weekRange({ now, timeZone, param: typeof q.week === "string" ? q.week : null });
  const currentMonday = weekRange({ now, timeZone }).monday;

  const data = await loadWeek(user.workspaceId, range);
  const graceMinutes = Math.round(missedGraceSeconds() / 60);
  const sections = buildWeek(data.rows, { timeZone, now, graceMinutes, maxAttempts: MAX_ATTEMPTS });
  const total = WEEK_SECTIONS.reduce((n, s) => n + sections[s].length, 0);
  const { needs, unsure, looked } = weekTopLines(sections);
  const later = laterLine(data.later);

  return (
    <SvShell active="week" user={whoIs(user.email, (u.rows[0]?.display_name as string | null) ?? null)}>
      <section className="page-hero">
        <h1 className="mid">Your <em>week.</em></h1>
        <div className="tc-acts">
          <Link className="btn btn-primary" href="/compose"><Icon id="pencil" />Write a post</Link>
        </div>
      </section>

      <nav className="wk-nav" aria-label="Choose a week">
        <div className="wk-title">
          <h2 className="sec" data-testid="week-label">{range.label}</h2>
          {range.isCurrent ? <span className="tchip" data-state="scheduled">This week</span> : null}
        </div>
        <div className="wk-steps">
          <Link className="btn btn-ghost btn-sm" href={weekHref(range.prev, currentMonday)} data-testid="week-earlier"><Icon id="left" />Earlier</Link>
          {!range.isCurrent ? <Link className="btn btn-ghost btn-sm" href="/week" data-testid="week-today">This week</Link> : null}
          <Link className="btn btn-ghost btn-sm" href={weekHref(range.next, currentMonday)} data-testid="week-later">Later<Icon id="right" /></Link>
        </div>
      </nav>
      <p className="note-line">
        Monday to Sunday, times in <strong>{timeZone}</strong>. One line per platform of each post. Change the time zone in <Link className="link-btn" href="/settings">Settings</Link>.
      </p>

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
        <WeekSectionView key={s} section={s} rows={sections[s]} tense={range.tense} graceMinutes={graceMinutes} />
      ))}

      {later ? (
        <p className="note-line wk-later" data-testid="week-later-line">
          {later} <Link className="link-btn" href={weekHref(range.next, currentMonday)}>See next week</Link>
        </p>
      ) : null}
      {data.truncated ? (
        <p className="note-line" role="status" data-testid="week-truncated">
          This week has more than {WEEK_ROW_LIMIT} lines, so the oldest ones are left out here. <a className="link-btn" href={`#${EXPORT_CARD_ID}`}>Download everything</a> to see all of them.
        </p>
      ) : null}
      <p className="note-line wk-later">Drafts and cancelled posts are not on this screen: they are on <Link className="link-btn" href="/">Posts</Link>.</p>
      <ExportCard />
    </SvShell>
  );
}
