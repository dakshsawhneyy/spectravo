"use client";

import { copyOnly, leftOut, modelFromDraft, nameList, platformName, postable } from "@/lib/composer-model";
import type { Blocked } from "@/lib/platform-status";
import { PLATFORM_IDS, type PlatformId } from "@/platforms/rules/common";
import type { ComposerInit, Review } from "./types";

// The insides of three dialogs (the <Modal> frames stay in composer.tsx). Moved out of composer.tsx, S-124 step 0: same code, no change in behaviour.

/** "This is exactly what goes out": the review before Schedule / Post now. */
export function ReviewBody({ review, zone, connections, busy, onBack, onGo }: { review: Review; zone: string; connections: ComposerInit["connections"]; busy: boolean; onBack: () => void; onGo: () => void }) {
  const m = modelFromDraft(review.saved, Object.fromEntries(PLATFORM_IDS.map((p) => [p, connections[p] !== null])) as Record<PlatformId, boolean>);
  const pl = postable(m);
  const co = copyOnly(m);
  const lo = leftOut(m);
  const w = review.kind === "now" || !review.when ? "right now" : `${review.when.date} ${review.when.time} (${zone})`;
  return (
    <>
      <div className="dlg-head">
        <div>
          <h3 id="rvTitle">This is exactly what goes out</h3>
          <p>{review.kind === "now" ? "Posting now" : `Scheduled for ${w}`}. Nothing else is posted.</p>
        </div>
      </div>
      <div className="dlg-body">
        {pl.map((p) => (
          <div key={p} className="out-item">
            <div>
              <b>{platformName(p)}</b>
              <small>{connections[p]?.label ? `@${connections[p]!.label.replace(/^@/, "")}` : ""} · {w}</small>
              <div className="t">{m.tabs[p].body}</div>
            </div>
          </div>
        ))}
        {co.length || lo.length ? (
          <p className="out-not">
            {co.length ? `Not sent: ${nameList(co)} (you copy the text yourself). ` : ""}
            {lo.length ? `Switched off: ${nameList(lo)}.` : ""}
          </p>
        ) : null}
      </div>
      <div className="dlg-foot">
        <button type="button" className="btn btn-ghost" onClick={onBack} disabled={busy}>Back to editing</button>
        <button type="button" className="btn btn-primary" onClick={onGo} disabled={busy} autoFocus>{review.kind === "now" ? "Post now" : "Schedule it"}</button>
      </div>
    </>
  );
}

/** The one-fix dialog (switch a platform on / reconnect / connect). */
export function BlockedBody({ blocked, busy, onStay, onFix }: { blocked: Blocked; busy: boolean; onStay: () => void; onFix: () => void }) {
  return (
    <>
      <div className="dlg-head" data-testid="blocked-dialog" data-kind={blocked.kind}>
        <div>
          <h3 id="blTitle">{blocked.title}</h3>
          <p>{blocked.body}</p>
        </div>
      </div>
      <div className="dlg-body" />
      <div className="dlg-foot">
        <button type="button" className="btn btn-ghost" onClick={onStay}>Stay here</button>
        <button type="button" className="btn btn-primary" autoFocus data-autofocus disabled={busy} data-testid="blocked-fix" onClick={onFix}>
          {blocked.action}
        </button>
      </div>
    </>
  );
}

export function DiscardBody({ onKeep, onDiscard }: { onKeep: () => void; onDiscard: () => void }) {
  return (
    <>
      <div className="dlg-head">
        <div><h3 id="dcTitle">Discard this draft?</h3><p>It was never scheduled or sent, so it is deleted for good. There is no trash.</p></div>
      </div>
      <div className="dlg-body" />
      <div className="dlg-foot">
        <button type="button" className="btn btn-ghost" onClick={onKeep}>Keep it</button>
        <button type="button" className="btn btn-primary" onClick={onDiscard}>Discard it</button>
      </div>
    </>
  );
}
