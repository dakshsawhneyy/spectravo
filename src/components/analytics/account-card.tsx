// One card per account (S-299 R6, design 1.4): platform mark and handle, "Updated ...", the state line, followers now and the gain, the follower line (a picture with its
// words under it), then Posts / Views / Interactions for that account with the same coverage lines as the tiles. No number is shown that a network did not give.
import type { CardState } from "@/lib/analytics/card-state";
import type { UnreadableNext } from "@/lib/analytics/lines";
import { agoText, asOfLines, coverageText, dayInZone, followerSeriesText, followersLine, interactionsTileLines, nameOf, notesFor, stateLine, viewsTileLines, dayText } from "@/lib/analytics/lines";
import type { CardTotals, RangeDays } from "@/lib/analytics/totals";
import { utcDay } from "@/lib/analytics/utc";

const DAY = 86_400_000;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);

/** The follower line: a day nobody counted is a GAP (the path is broken), not a bridge; nothing before the first counted day is drawn (a hatched zone says so). */
export function FollowerLine({ series, windowStartDay, days, countingSince }: { series: Array<{ day: string; followers: number }>; windowStartDay: string; days: RangeDays; countingSince: string | null }) {
  if (series.length < 2) {
    return <div className="an-chart-ng" data-testid="follower-line-empty">{series.length === 0 ? "The follower line starts after the first read." : "Counting starts tomorrow: a line needs two days."}</div>;
  }
  const x = (day: string) => (daysBetween(windowStartDay, day) / days) * 100;
  const lo = Math.min(...series.map((s) => s.followers));
  const hi = Math.max(...series.map((s) => s.followers));
  const y = (v: number) => (hi === lo ? 50 : 90 - ((v - lo) / (hi - lo)) * 80);
  const runs: Array<typeof series> = [];
  for (const s of series) {
    const run = runs[runs.length - 1];
    if (run && daysBetween(run[run.length - 1].day, s.day) <= 1) run.push(s);
    else runs.push([s]);
  }
  const path = runs.filter((r) => r.length > 1).map((r) => r.map((s, i) => `${i === 0 ? "M" : "L"}${x(s.day).toFixed(2)} ${y(s.followers).toFixed(2)}`).join(" ")).join(" ");
  const last = series[series.length - 1];
  const first = series[0];
  return (
    <div className="an-chart" data-testid="follower-line">
      {countingSince ? (
        <div className="pre" style={{ width: `${x(first.day)}%` }} aria-hidden="true">{x(first.day) >= 14 ? <span>Before {dayText(countingSince)}: not counted</span> : null}</div>
      ) : null}
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label={followerSeriesText({ series, countingSince }, days)} focusable="false">
        <path className="ln" d={path} />
      </svg>
      {countingSince ? <i className="flag" style={{ left: `${x(first.day)}%`, top: `${y(first.followers)}%` }} aria-hidden="true" /> : null}
      <i className="dot" style={{ left: `${x(last.day)}%`, top: `${y(last.followers)}%` }} aria-hidden="true" />
    </div>
  );
}

export function AccountCard({ card, state, lastOkAt, unreadable, now, timeZone, days, windowStartDay, monthResetAt }: { card: CardTotals; state: CardState; lastOkAt: Date | null; unreadable: { posts: UnreadableNext; followers: UnreadableNext }; now: Date; timeZone: string; days: RangeDays; windowStartDay: string; monthResetAt: Date }) {
  const today = utcDay(now);
  const name = nameOf(card.platform);
  const line = stateLine(state, { name, timeZone, now, monthResetAt, unreadable });
  const f = followersLine(card.followers, days);
  const v = viewsTileLines(card.views);
  const i = interactionsTileLines(card.interactions);
  const notes = notesFor(card.platform, card.coverage, unreadable.posts, timeZone);
  const dates = asOfLines(card.asOf, name, timeZone);
  // [S-305 M1] a follower count that is not from today's UTC day says which day it is from. [S-309 L7] The day is written like the dates of the posts: the day of the READ
  // in the person's zone (a 00:00 UTC read is the day before in New York), never the snapshot's UTC day. A snapshot with no read time keeps its UTC day.
  const followerNow = card.followers.now;
  const fromDay = followerNow && followerNow.day < today ? (followerNow.readAt ? dayInZone(followerNow.readAt, timeZone) : dayText(followerNow.day)) : null;
  const gainTone = card.followers.gain ? (card.followers.gain.value > 0 ? "up" : card.followers.gain.value < 0 ? "down" : "flat") : "flat";
  const quiet = state.word === "ok" || state.word === "no_first_read" || state.word === "not_read";
  return (
    <li className="an-card" data-testid={`card-${card.platform}`} data-connection={card.connectionId}>
      <article aria-labelledby={`h-${card.connectionId}`} style={{ display: "contents" }}>
        <header className="an-head">
          <span className="an-ptile" aria-hidden="true"><svg className="i" focusable="false"><use href={`#i-${card.platform}`} /></svg></span>
          <div className="an-who">
            <h3 id={`h-${card.connectionId}`}>{name}</h3>
            <p className="an-label">{card.label}</p>
            <p className="an-upd">{lastOkAt ? <time dateTime={lastOkAt.toISOString()} title={lastOkAt.toISOString()}>Updated {agoText(lastOkAt, now)}</time> : "Not read yet"}</p>
          </div>
          {line.pill ? <span className="an-pill" data-testid="card-pill">{line.pill}</span> : null}
        </header>
        {line.line ? <p className={`an-state${quiet ? " quiet" : ""}`} data-testid="card-state" data-state={state.word}>{line.line}</p> : null}
        <div className="an-fol">
          {f.big !== null ? <b data-testid="followers-now">{f.big}</b> : null}
          {f.big !== null ? <span className="u">followers</span> : null}
          {f.big !== null && fromDay ? <span className="u" data-testid="followers-asof">as of {fromDay}</span> : null}
          {f.gain ? <span className={`gain ${gainTone}`} data-testid="followers-gain">{f.gain}</span> : null}
          {f.ng ? <span className="ng">{f.ng}</span> : null}
        </div>
        <div className="an-chart-box">
          <FollowerLine series={card.followers.series} windowStartDay={windowStartDay} days={days} countingSince={card.followers.countingSince} />
        </div>
        <p className="an-axis" data-testid="follower-text">{followerSeriesText(card.followers, days)}</p>
        <div className="an-wells">
          <div className="an-well">
            <dl className="an-stats">
              <div className="an-stat"><dt>Posts</dt><dd data-testid="card-posts">{card.posts.toLocaleString("en-GB")}</dd></div>
              <div className="an-stat"><dt>Views</dt>{v.big !== null ? <dd>{v.big}</dd> : <dd className="ng">{v.ng}</dd>}</div>
              <div className="an-stat"><dt>Interactions</dt>{i.big !== null ? <dd data-testid="card-interactions">{i.big}</dd> : <dd className="ng">{i.ng}</dd>}</div>
            </dl>
            <p className="an-cov">{coverageText(card.coverage).from}</p>
            {dates.asOf ? <p className="an-asof" data-testid="card-asof">{dates.asOf}</p> : null}
            {dates.kept.map((k) => <p key={k} className="an-asof kept" data-testid="card-kept">{k}</p>)}
          </div>
          {notes.length > 0 ? (
            <div className="an-well">
              <ul className="an-notes" data-testid="card-notes">
                {notes.slice(0, 3).map((n) => <li key={n}>{n}</li>)}
              </ul>
            </div>
          ) : null}
        </div>
      </article>
    </li>
  );
}
