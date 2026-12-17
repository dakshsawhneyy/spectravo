import Link from "next/link";
import { redirect } from "next/navigation";
import { Face, artFor } from "@/components/sv/art";
import { Icon, PIcon } from "@/components/sv/icons";
import { SvShell, whoIs } from "@/components/sv/sv-shell";
import { getCurrentUser } from "@/lib/auth";
import { getPool } from "@/lib/db";
import { MAX_ATTEMPTS } from "@/lib/retry-policy";
import { missedGraceSeconds } from "@/lib/schedule-policy";
import { isValidTimeZone } from "@/lib/schedule-time";
import { loadWeek, WEEK_ROW_LIMIT } from "@/lib/week-load";
import { FIRST_STEPS, WEEK_SECTIONS, buildWeek, laterLine, needsYouLine, sectionWords, weekHref, weekRange, type WeekRow, type WeekSection } from "@/lib/week-view";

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
  const needs = needsYouLine(sections.failed.length, sections.missed.length);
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

      {WEEK_SECTIONS.map((s) => (
        <Section key={s} section={s} rows={sections[s]} range={range} graceMinutes={graceMinutes} />
      ))}

      {later ? (
        <p className="note-line wk-later" data-testid="week-later-line">
          {later} <Link className="link-btn" href={weekHref(range.next, currentMonday)}>See next week</Link>
        </p>
      ) : null}
      {data.truncated ? (
        <p className="note-line" role="status" data-testid="week-truncated">
          This week has more than {WEEK_ROW_LIMIT} lines, so the oldest ones are left out here. Download everything from Settings to see all of them.
        </p>
      ) : null}
      <p className="note-line wk-later">Drafts and cancelled posts are not on this screen: they are on <Link className="link-btn" href="/">Posts</Link>.</p>
    </SvShell>
  );
}

function Section({ section, rows, range, graceMinutes }: { section: WeekSection; rows: WeekRow[]; range: { tense: "past" | "current" | "future" }; graceMinutes: number }) {
  const w = sectionWords(section, range.tense, graceMinutes);
  const id = `week-${section}`;
  return (
    <section className="wk-sec" id={id} aria-labelledby={`${id}-h`} data-testid={id}>
      <div className="stack-gap">
        <h2 className="sec" id={`${id}-h`}>
          {w.title} <span className="note-line" data-testid={`${id}-count`}>({rows.length})</span>
        </h2>
        <p className="sec-sub">{w.what}</p>
      </div>
      {rows.length === 0 ? (
        <p className="empty" data-testid={`${id}-empty`}>{w.empty}</p>
      ) : (
        <ul className="wk-list">
          {rows.map((r) => (
            <li key={r.key} className="wk-row" data-state={r.state} data-testid="week-row">
              <Face art={artFor(r.state)} size={44} className="face" />
              <div className="wk-main">
                <div className="wk-top">
                  <span className="wk-plat">
                    {r.platform ? <PIcon id={r.platform} /> : null}
                    {r.platformName}
                  </span>
                  <span className="tchip" data-state={r.state}>{r.label}</span>
                  <span className="wk-when">{r.when}</span>
                </div>
                <p className="wk-text">{r.text}</p>
                {r.detail ? <p className="wk-detail">{r.detail}</p> : null}
                <div className="wk-links">
                  <Link className="link-btn" href={r.openHref}>Open post</Link>
                  {r.platformLink ? (
                    <a className="link-btn" href={r.platformLink.href} target="_blank" rel="noopener noreferrer">{r.platformLink.text}</a>
                  ) : null}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
