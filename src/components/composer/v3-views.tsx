import type { ReactNode, RefObject } from "react";
import { Buddy } from "@/components/sv/art";
import type { Chip, EditorView, Row, ScreenView, Tile } from "@/lib/composer-v3";
import { sleepNote } from "@/lib/composer-v3";
import type { PlatformId } from "@/platforms/rules/common";

// The pieces of the composer v3 screen (S-114), drawn from a ScreenView (src/lib/composer-v3.ts). No state in here, no browser
// calls: everything comes in as props, so a test draws every state with react-dom/server. Text is always a React child (never HTML).

const fmtN = (n: number) => n.toLocaleString("en-US");
const GLYPH: Record<PlatformId, string> = { bluesky: "B", x: "X", linkedin: "in", threads: "T" };

export function Mark({ p }: { p: PlatformId }) {
  return <span className={`c3-pl ${p}`} aria-hidden="true">{GLYPH[p]}</span>;
}

/** Connected / Coming soon / ... A chip that can be acted on (Connect Bluesky, Reconnect Bluesky) is a link to the connect screen. */
export function ChipView({ chip, connectHref, onConnect }: { chip: Chip; connectHref: string; onConnect: (e: React.MouseEvent<HTMLAnchorElement>) => void }) {
  if (chip.action) {
    return <a className={`c3-chip ${chip.tone}`} href={connectHref} onClick={onConnect}>{chip.text}</a>;
  }
  return <span className={`c3-chip ${chip.tone}`}>{chip.text}</span>;
}

type Conn = { connectHref: string; onConnect: (e: React.MouseEvent<HTMLAnchorElement>) => void };

/** The ONE switch. Its name and its description are the words of the current state, and they change with it (aria-labelledby / -describedby). */
export function ToggleSwitch({ view, busy, onChange }: { view: ScreenView; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="c3-sw" data-testid="text-toggle" data-on={String(view.on)} data-busy={String(busy)}>
      <input
        type="checkbox"
        role="switch"
        id="perPlatform"
        data-testid="per-platform-switch"
        checked={view.on}
        aria-labelledby="togT"
        aria-describedby="togHelp"
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="c3-track" aria-hidden="true" />
      <span>
        <b id="togT">{view.words.label}</b>
        <small id="togHelp">{view.words.help}</small>
      </span>
    </label>
  );
}

/** The blue helper above the tiles: only while a platform is REALLY over its limit. The retrying buddy lives here and nowhere else. */
export function TrimHelper({ view, onTrim, onSuggest }: { view: ScreenView; onTrim: (p: PlatformId) => void; onSuggest?: (p: PlatformId) => void }) {
  const h = view.helper;
  if (!h || !view.buddies.retrying) return null;
  const name = view.tiles.find((t) => t.p === h.platform)!.name;
  return (
    <div className="c3-help trim" data-testid="trim-helper">
      <Buddy art="retrying" />
      <div>
        <b>{name} is {fmtN(h.over)} over its limit</b>
        <span> Nothing is cut for you. {h.canTrim ? <button type="button" className="c3-lnk" data-testid="trim-it" onClick={() => onTrim(h.platform)}>Trim it for {name}</button> : null}{h.canTrim && onSuggest ? <>, or <button type="button" className="c3-lnk" data-testid="suggest-it" onClick={() => onSuggest(h.platform)}>suggest a fit</button></> : null}</span>
      </div>
    </div>
  );
}

function TileView({ t, conn, onTrim, onSend, onCopy, onSuggest }: { t: Tile; conn: Conn; onTrim: (p: PlatformId) => void; onSend: (p: PlatformId) => void; onCopy: (p: PlatformId) => void; onSuggest?: (p: PlatformId) => void }) {
  const copy = t.copyable ? <button type="button" className="c3-lnk" onClick={() => onCopy(t.p)}>Copy text</button> : null;
  let line: ReactNode;
  if (t.state === "gone") line = <>{t.chip.text}. This text can no longer change here.</>;
  else if (t.state === "off") line = <>Not sending. <button type="button" className="c3-lnk" onClick={() => onSend(t.p)}>Send to {t.name}</button></>;
  else if (t.over > 0) line = <>Over by {fmtN(t.over)}. {t.canTrim ? <button type="button" className="c3-lnk" data-testid={`trim-${t.p}`} onClick={() => onTrim(t.p)}>Trim it</button> : null}{t.canTrim && onSuggest ? <button type="button" className="c3-lnk" data-testid={`suggest-${t.p}`} onClick={() => onSuggest(t.p)}>Suggest a fit</button> : null}{copy}</>;
  else if (t.needs) line = <>{t.needs}{copy}</>;
  else line = <>Fits ({fmtN(t.used)} / {fmtN(t.limit)}){copy}</>;
  return (
    <article className={`c3-tile${t.over > 0 && t.state === "main" ? " over" : ""}${t.state === "off" ? " off" : ""}`} id={`tile-${t.p}`} tabIndex={-1} aria-labelledby={`tile-${t.p}-h`} data-testid={`tile-${t.p}`} data-p={t.p} data-state={t.state}>
      <div className="c3-th">
        <h3 id={`tile-${t.p}-h`}><Mark p={t.p} />{t.name}</h3>
        <span className="c3-sp" />
        <ChipView chip={t.chip} {...conn} />
      </div>
      <div className="c3-ex">{t.text ? t.text : <i data-testid="empty-words">{t.empty}</i>}</div>
      <div className={`c3-meter${t.over > 0 && t.state === "main" ? " bad" : ""}`} aria-hidden="true"><i style={{ width: `${t.pct}%` }} /></div>
      <div className={`c3-ln${t.needs && t.over === 0 && t.state === "main" ? " bad" : ""}`}>{line}</div>
    </article>
  );
}

/** Switch OFF: ONE text goes to every included platform, and ALL platforms are on screen as tiles. */
export function AllView({ view, conn, onTrim, onSend, onCopy, onSuggest }: { view: ScreenView; conn: Conn; onTrim: (p: PlatformId) => void; onSend: (p: PlatformId) => void; onCopy: (p: PlatformId) => void; onSuggest?: (p: PlatformId) => void }) {
  const note = view.sleeping.length ? sleepNote(view.sleeping) : null;
  return (
    <div data-testid="all-view">
      <div className="c3-tiles">{view.tiles.map((t) => <TileView key={t.p} t={t} conn={conn} onTrim={onTrim} onSend={onSend} onCopy={onCopy} onSuggest={onSuggest} />)}</div>
      {note ? (
        <div className="c3-help sleep" data-testid="sleep-note">
          <div><b>{note.title}</b>{note.text}</div>
        </div>
      ) : null}
    </div>
  );
}

function RowView({ r, conn, onPick, onSend }: { r: Row; conn: Conn; onPick: (p: PlatformId) => void; onSend: (p: PlatformId) => void }) {
  return (
    <li className="c3-row" data-testid={`row-${r.p}`} data-p={r.p} data-selected={String(r.selected)} data-state={r.state}>
      <button type="button" className="c3-pick" aria-pressed={r.selected} aria-describedby={`chips-${r.p}`} onClick={() => onPick(r.p)}>
        <Mark p={r.p} />
        <b>{r.name}</b>
      </button>
      <span className="c3-chips" id={`chips-${r.p}`}>
        <ChipView chip={r.chip} {...conn} />
        <span className={`c3-chip ${r.state === "own" ? "own" : r.state === "off" || !r.canSwitch ? "off" : ""}`} data-testid={`state-${r.p}`}>{r.stateWord}</span>
        {r.over > 0 ? <span className="c3-chip bad">over {fmtN(r.over)}</span> : r.needsChange ? <span className="c3-chip bad">needs a change</span> : null}
      </span>
      {r.canSwitch ? (
        <label className="c3-mini" title={`Send to ${r.name}`}>
          <input type="checkbox" role="switch" data-testid={`send-${r.p}`} checked={r.sending} aria-label={`Send to ${r.name}`} onChange={() => onSend(r.p)} />
          <span className="c3-track" aria-hidden="true" />
        </label>
      ) : null}
    </li>
  );
}

/** The picked platform: "Writing for <platform>", its OWN box, its own counter and its own preview. */
function Editor({ e, who, value, taRef, conn, fit, onChange, onUseMain, onCopy }: {
  e: EditorView; who: { name: string; initials: string }; value: string; taRef: RefObject<HTMLTextAreaElement | null>; conn: Conn; fit?: ReactNode;
  onChange: (text: string) => void; onUseMain: (p: PlatformId) => void; onCopy: (p: PlatformId) => void;
}) {
  return (
    <div className="c3-ed" id="ed" data-testid="editor" data-p={e.p}>
      <h3><Mark p={e.p} />Writing for {e.name}</h3>
      <textarea ref={taRef} id="own" data-testid="own-text" aria-label={`${e.name} text`} value={value} readOnly={e.readOnly} onChange={(ev) => onChange(ev.target.value)} />
      <div className="c3-cnt">
        <span>
          {fmtN(e.used)} / {fmtN(e.limit)} {e.over > 0 ? <span className="c3-chip bad">over by {fmtN(e.over)}</span> : <span className="c3-chip ok">fits</span>}
        </span>
        {e.gone ? <span>{e.gone}. This text can no longer change here.</span> : e.own ? <button type="button" className="c3-lnk" data-testid="use-main-again" onClick={() => onUseMain(e.p)}>Use the main text again</button> : <span>Starts from your main text</span>}
      </div>
      {fit}
      <div className="c3-mock" data-testid="preview">
        <div className="who">
          <span className="c3-av" aria-hidden="true">{who.initials}</span>
          <b>{who.name}</b>
          <ChipView chip={e.chip} {...conn} />
          {e.copyable ? <span className="c3-chip soon">copy only for now</span> : null}
        </div>
        <p>
          {e.preview[0] || e.preview[1] ? <>{e.preview[0]}{e.preview[1] ? <span className="cut" data-testid="cut">{e.preview[1]}</span> : null}</> : <i data-testid="empty-words">{e.empty}</i>}
        </p>
      </div>
      {e.notes.length ? <ul className="c3-notes">{e.notes.map((n) => <li key={n.text} className={n.bad ? "bad" : undefined}>{n.text}</li>)}</ul> : null}
      {e.copyable ? <div className="c3-ed-acts"><button type="button" className="c3-lnk" onClick={() => onCopy(e.p)}>Copy this version</button></div> : null}
    </div>
  );
}

/** Switch ON: a list of platforms. Nothing is picked until the user picks one (then the unsure buddy goes and the platform's own box opens). */
export function EachView({ view, conn, who, editorValue, taRef, fit, onPick, onSend, onEdit, onUseMain, onCopy }: {
  view: ScreenView; conn: Conn; who: { name: string; initials: string }; editorValue: string; taRef: RefObject<HTMLTextAreaElement | null>; /** the "Suggest a fit" buttons and panel for the picked platform (S5b) */ fit?: ReactNode;
  onPick: (p: PlatformId) => void; onSend: (p: PlatformId) => void; onEdit: (text: string) => void; onUseMain: (p: PlatformId) => void; onCopy: (p: PlatformId) => void;
}) {
  return (
    <div data-testid="each-view">
      {view.buddies.unsure ? (
        <div className="c3-help pick" data-testid="pick-help">
          <Buddy art="unsure" />
          <div><b>Which platform is this for?</b>Pick one from the list, then write just for it. Switch a platform off to skip it.</div>
        </div>
      ) : null}
      <ul className="c3-rows" aria-label="Platforms">
        {view.rows.map((r) => <RowView key={r.p} r={r} conn={conn} onPick={onPick} onSend={onSend} />)}
      </ul>
      {view.editor ? <Editor e={view.editor} who={who} value={editorValue} taRef={taRef} conn={conn} fit={fit} onChange={onEdit} onUseMain={onUseMain} onCopy={onCopy} /> : null}
    </div>
  );
}
