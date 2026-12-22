import Link from "next/link";
import { Face, artFor } from "@/components/sv/art";
import { PIcon } from "@/components/sv/icons";
import { sectionWords, type WeekRange, type WeekRow, type WeekSection } from "@/lib/week-view";
import { SECTION_CUT_WORDS } from "@/lib/week-view-calendar";

// One section of /week (Coming up, Live, Failed, Missed, Paused) and its rows. Split out of the page so a test can render it
// without a database (src/components/sv/week-list.test.ts). No state, no client code, no drag-and-drop: a plain list of links.
// One row = one platform of one post: the platform, a plain-words status, the time in the person's zone, then the links.
export function WeekSectionView({ section, rows, tense, graceMinutes, cut = false }: { section: WeekSection; rows: WeekRow[]; tense: WeekRange["tense"]; graceMinutes: number; /** The week held more lines than were read (see week-load.ts): an empty section says "none shown", never "nothing", and a count says "shown". */ cut?: boolean }) {
  const w = sectionWords(section, tense, graceMinutes, { notSeen: rows.some((r) => r.notSeen) });
  const id = `week-${section}`;
  return (
    <section className="wk-sec" id={id} aria-labelledby={`${id}-h`} data-testid={id}>
      <div className="stack-gap">
        <h2 className="sec" id={`${id}-h`}>
          {w.title} <span className="note-line" data-testid={`${id}-count`}>({rows.length}{cut ? " shown" : ""})</span>
        </h2>
        <p className="sec-sub">{w.what}</p>
      </div>
      {rows.length === 0 ? (
        <p className="empty" data-testid={`${id}-empty`}>{cut ? SECTION_CUT_WORDS : w.empty}</p>
      ) : (
        <ul className="wk-list">
          {rows.map((r) => (
            <WeekRowView key={r.key} row={r} />
          ))}
        </ul>
      )}
    </section>
  );
}

export function WeekRowView({ row: r }: { row: WeekRow }) {
  return (
    <li className="wk-row" data-state={r.state} data-testid="week-row">
      <Face art={artFor(r.state)} size={44} className="face" />
      <div className="wk-main">
        <div className="wk-top">
          <span className="wk-plat">
            {r.platform ? <PIcon id={r.platform} /> : null}
            {r.platformName}
          </span>
          <span className="tchip" data-state={r.state}>{r.label}</span>
          <span className="wk-when">{r.when}{r.zone ? <> <span className="wk-zone" data-testid="week-zone">{r.zone}</span></> : null}</span>
        </div>
        <p className="wk-text">{r.text}</p>
        {r.detail ? <p className="wk-detail">{r.detail}</p> : null}
        <div className="wk-links">
          <Link className="link-btn" href={r.openHref}>Open post</Link>
          {r.platformLink ? (
            <a className="link-btn" href={r.platformLink.href} target="_blank" rel="noopener noreferrer">{r.platformLink.text}</a>
          ) : null}
          {r.reconnectLink ? (
            <Link className="link-btn" href={r.reconnectLink.href} data-testid="week-reconnect">{r.reconnectLink.text}</Link>
          ) : null}
        </div>
      </div>
    </li>
  );
}
