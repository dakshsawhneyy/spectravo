"use client";

import type { KeyboardEvent, RefObject } from "react";
import { platformName } from "@/lib/composer-model";
import { countText } from "@/platforms/rules";
import type { PlatformId } from "@/platforms/rules/common";
import type { DiffPiece, FitResult, ThreadResult, ThreadSplit } from "@/platforms/rules/fit";
import { fmtN } from "./format";

// "Suggest a fit" and the thread preview, drawn inside the picked platform's own box (S5b). No state and no hooks in here: everything
// comes in as props (the edits of the thread parts too, which are only copied, never saved), so a test draws every state with
// react-dom/server and can call every button. Text is always a React child (never HTML).
//
// The rules (what to suggest) are src/platforms/rules/fit.ts; what Accept and Undo do to the data is src/lib/fit-model.ts; the wiring
// (the log, the Undo message, the cursor) is use-fit.ts.

export type FitOpen =
  | { kind: "fit"; result: FitResult; base: string; n: number }
  /** `parts` = the texts as they are now (the person may edit them before copying; nothing here is saved or posted) */
  | { kind: "thread"; result: ThreadResult; base: string; n: number; parts: string[] };

/** The diff as shown: a removed run of only spaces or line breaks is invisible, so it is not drawn as "crossed out". */
export function shownDiff(diff: DiffPiece[]): DiffPiece[] {
  return diff.filter((d) => !(d.kind === "removed" && d.text.trim() === ""));
}

function DiffView({ diff }: { diff: DiffPiece[] }) {
  const pieces = shownDiff(diff);
  const hasAdded = pieces.some((d) => d.kind === "added" && d.text.trim() !== "");
  return (
    <>
      <p className="c3-diff" data-testid="fit-diff">
        {pieces.map((d, i) =>
          d.kind === "removed" ? <del key={i}>{d.text}</del> : d.kind === "added" && d.text.trim() !== "" ? <ins key={i}>{d.text}</ins> : <span key={i}>{d.text}</span>,
        )}
      </p>
      <p className="c3-diff-key">
        <del>Crossed out</del> goes. {hasAdded ? <><ins>Underlined</ins> is new. </> : null}Everything else stays.
      </p>
    </>
  );
}

/**
 * What Escape does inside the panel. In a text box (a part of the thread) it must NOT close the panel: that threw away the edits (S-128 F10).
 * It takes the cursor out of the box, onto the panel; Escape again (or Close) closes it, and the edited parts are kept anyway while the text
 * above does not change (fit-actions.ts, rememberEdits).
 */
export function escapeAction(target: EventTarget | null): "dismiss" | "leave-field" {
  return (target as { tagName?: string } | null)?.tagName === "TEXTAREA" ? "leave-field" : "dismiss";
}

/**
 * How tall a part's box starts: from the text it STARTED with. In a browser that sizes a box to its text (CSS field-sizing: content, Chrome
 * and Edge) the box then follows what the person types, in height only; the width never changes (composer-v3.css pins it to the column).
 * Elsewhere this number of rows is what you get, and the box scrolls inside.
 */
const partRows = (len: number) => Math.min(8, Math.max(3, Math.ceil(len / 50) + 1));

function ThreadParts({ result, parts, onEditPart, onCopyPart, onCopyAll }: { result: ThreadSplit; parts: string[]; onEditPart: (i: number, text: string) => void; onCopyPart: (i: number, text: string) => void; onCopyAll: (texts: string[]) => void }) {
  const n = parts.length;
  return (
    <>
      <ul className="c3-notes" data-testid="thread-notes">{result.notes.map((t) => <li key={t}>{t}</li>)}</ul>
      <ol className="c3-parts" data-testid="thread-parts">
        {parts.map((t, i) => {
          const used = countText(result.platform, t);
          const over = Math.max(0, used - result.limit);
          return (
            <li key={i} data-testid={`part-${i + 1}`}>
              <label htmlFor={`part-ta-${i + 1}`}>Part {i + 1} of {n}</label>
              <textarea id={`part-ta-${i + 1}`} data-testid={`part-ta-${i + 1}`} value={t} rows={partRows(result.parts[i]?.text.length ?? t.length)} onChange={(e) => onEditPart(i, e.target.value)} />
              <div className="c3-cnt">
                <span>
                  {fmtN(used)} / {fmtN(result.limit)} {over > 0 ? <span className="c3-chip bad">over by {fmtN(over)}</span> : <span className="c3-chip ok">fits</span>}
                  {result.parts[i]?.midSentence ? <span className="c3-chip off">starts or ends inside a long sentence</span> : null}
                </span>
                <button type="button" className="c3-lnk" data-testid={`copy-part-${i + 1}`} onClick={() => onCopyPart(i, t)}>Copy part {i + 1}</button>
              </div>
            </li>
          );
        })}
      </ol>
      <div className="c3-fit-acts">
        <button type="button" className="btn btn-primary btn-xs" data-testid="copy-all-parts" onClick={() => onCopyAll(parts)}>Copy all parts</button>
      </div>
    </>
  );
}

export type FitAreaProps = {
  platform: PlatformId;
  /** what is in the platform's box now */
  text: string;
  /** the platform's box is read-only (it already left): nothing to suggest */
  readOnly: boolean;
  /** this platform has threads (Threads only once connected): the thread button is DRAWN, whatever the length (no jump while typing) */
  canSplit: boolean;
  /** ... and it can be PRESSED: the text has a length problem here (characters, or Bluesky bytes) and the box can still change */
  splitEnabled: boolean;
  open: FitOpen | null;
  panelRef: RefObject<HTMLElement | null>;
  onSuggest: () => void;
  onSplit: () => void;
  onAccept: () => void;
  onDismiss: () => void;
  onAgain: () => void;
  onEditPart: (i: number, text: string) => void;
  onCopyPart: (i: number, text: string) => void;
  onCopyAll: (texts: string[]) => void;
};

export function FitArea({ platform, text, readOnly, canSplit, splitEnabled, open: o, panelRef, onSuggest, onSplit, onAccept, onDismiss, onAgain, onEditPart, onCopyPart, onCopyAll }: FitAreaProps) {
  const name = platformName(platform);
  const stale = o !== null && text !== o.base;
  const empty = text.trim() === "";
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    if (escapeAction(e.target) === "leave-field") (e.currentTarget as HTMLElement).focus({ preventScroll: true });
    else onDismiss();
  };
  return (
    <div className="c3-fit-wrap" data-testid="fit-area">
      <div className="c3-fit-bar">
        <button type="button" className="btn btn-ghost btn-xs" id="fit-suggest" data-testid="fit-suggest" onClick={onSuggest} disabled={readOnly || empty} aria-expanded={o?.kind === "fit"} aria-controls={o?.kind === "fit" ? "fit-panel" : undefined}>
          Suggest a fit
        </button>
        {canSplit ? (
          <button type="button" className="btn btn-ghost btn-xs" id="fit-split" data-testid="fit-split" onClick={onSplit} disabled={!splitEnabled} title={splitEnabled ? undefined : readOnly ? `${name} already left, so its text cannot change.` : `Nothing is over the ${name} limit, so there is nothing to split.`} aria-expanded={o?.kind === "thread"} aria-controls={o?.kind === "thread" ? "fit-panel" : undefined}>
            Split into a thread
          </button>
        ) : null}
        <span className="c3-fit-hint">A version for {name} only. Nothing changes until you accept it.</span>
      </div>
      {o ? (
        <section id="fit-panel" ref={panelRef} className="c3-fit" tabIndex={-1} aria-labelledby="fitH" data-testid="fit-panel" data-kind={o.kind} data-result={o.result.kind} onKeyDown={onKey}>
          <h4 id="fitH">{o.kind === "fit" ? `A version that fits ${name}` : `${name} thread: preview`}</h4>
          {stale ? (
            <>
              <p className="c3-fit-msg" role="status" data-testid="fit-stale">Your text changed after this was made, so it no longer matches. Ask again for a new one.</p>
              <div className="c3-fit-acts">
                <button type="button" className="btn btn-primary btn-xs" onClick={onAgain}>{o.kind === "fit" ? "Suggest again" : "Split again"}</button>
                <button type="button" className="btn btn-ghost btn-xs" onClick={onDismiss}>Close</button>
              </div>
            </>
          ) : o.kind === "fit" ? (
            <FitBody open={o} name={name} canSplit={canSplit && splitEnabled} onAccept={onAccept} onDismiss={onDismiss} onSplit={onSplit} />
          ) : (
            <ThreadBody key={o.n} result={o.result} parts={o.parts} name={name} onDismiss={onDismiss} onEditPart={onEditPart} onCopyPart={onCopyPart} onCopyAll={onCopyAll} />
          )}
        </section>
      ) : null}
    </div>
  );
}

function FitBody({ open, name, canSplit, onAccept, onDismiss, onSplit }: { open: Extract<FitOpen, { kind: "fit" }>; name: string; canSplit: boolean; onAccept: () => void; onDismiss: () => void; onSplit: () => void }) {
  const r = open.result;
  if (r.kind === "suggestion") {
    return (
      <>
        <p className="c3-fit-msg" role="status">One suggestion. It does not change anything until you press Accept.</p>
        <ul className="c3-notes" data-testid="fit-changes">{r.changes.map((t) => <li key={t}>{t}</li>)}</ul>
        <DiffView diff={r.diff} />
        <p className="c3-fit-count" data-testid="fit-count">
          {fmtN(r.usedBefore)} / {fmtN(r.limit)} now, {fmtN(r.used)} / {fmtN(r.limit)} after. {r.fits ? <span className="c3-chip ok">fits</span> : <span className="c3-chip bad">still over</span>}
        </p>
        <p className="c3-fit-fine">Your main text and the other platforms stay as they are. You can undo this.</p>
        <div className="c3-fit-acts">
          <button type="button" className="btn btn-primary btn-xs" data-testid="fit-accept" onClick={onAccept}>Accept</button>
          <button type="button" className="btn btn-ghost btn-xs" data-testid="fit-dismiss" onClick={onDismiss}>Dismiss</button>
        </div>
      </>
    );
  }
  const message = r.kind === "cannot" ? r.reason : r.message;
  return (
    <>
      <p className="c3-fit-msg" role="status" data-testid="fit-none" data-reason={r.kind === "cannot" ? "cannot" : r.reason}>{message}</p>
      {r.kind === "cannot" && canSplit ? <p className="c3-fit-fine">{name} can take a thread: <button type="button" className="c3-lnk" onClick={onSplit}>split it into a thread</button> instead.</p> : null}
      <div className="c3-fit-acts"><button type="button" className="btn btn-ghost btn-xs" data-testid="fit-dismiss" onClick={onDismiss}>Close</button></div>
    </>
  );
}

function ThreadBody({ result, parts, name, onDismiss, onEditPart, onCopyPart, onCopyAll }: { result: ThreadResult; parts: string[]; name: string; onDismiss: () => void; onEditPart: (i: number, text: string) => void; onCopyPart: (i: number, text: string) => void; onCopyAll: (texts: string[]) => void }) {
  if (result.kind !== "thread") {
    const message = result.kind === "cannot" ? result.reason : result.message;
    return (
      <>
        <p className="c3-fit-msg" role="status" data-testid="thread-none" data-reason={result.kind}>{message}</p>
        <div className="c3-fit-acts"><button type="button" className="btn btn-ghost btn-xs" data-testid="fit-dismiss" onClick={onDismiss}>Close</button></div>
      </>
    );
  }
  return (
    <>
      <p className="c3-fit-msg" role="status" data-testid="thread-says">Spectravo cannot post a thread yet. Copy the parts and post them one after the other on {name} yourself.</p>
      <ThreadParts result={result} parts={parts} onEditPart={onEditPart} onCopyPart={onCopyPart} onCopyAll={onCopyAll} />
      <p className="c3-fit-fine">The text in the box above is not changed.</p>
      <div className="c3-fit-acts"><button type="button" className="btn btn-ghost btn-xs" data-testid="fit-dismiss" onClick={onDismiss}>Close</button></div>
    </>
  );
}
