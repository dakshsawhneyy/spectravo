// The check-by-hand screen (M5a A5): what a person sees when a platform did not confirm a post and nobody can look it up for them.
// PLATFORM-NEUTRAL by construction: it contains no platform name and no platform rule. Every sentence arrives as a prop (src/lib/check-by-hand-words.ts,
// which takes the display name as a parameter), and the three Server Actions arrive as props too, so the next platform renders the very same component with its own
// words and its own minutes. A test reads this file and fails if a platform name appears in it.
//
// No client code: "Send again" asks twice with a plain <details> (the first click opens the confirmation, the second one sends), which also works with
// JavaScript off. The server enforces everything the screen shows (the gate, the confirm, the attempt it was drawn from): this is only the words.
import type { CheckWords } from "@/lib/check-by-hand-words";

export type CheckAction = (form: FormData) => void | Promise<void>;

export type CheckByHandProps = {
  variantId: string;
  /** The attempt this screen was drawn from. A page that is out of date is refused by the server. */
  attemptId: string;
  words: CheckWords;
  /** The waiting time has passed: the two "it is not there" choices are offered. Before that, only "It is live" and a note. */
  open: boolean;
  /** "Let me edit" is allowed (design 6d). When false the screen says why instead of offering it. */
  canEdit: boolean;
  actions: { live: CheckAction; again: CheckAction; edit: CheckAction };
};

export function CheckByHand({ variantId, attemptId, words, open, canEdit, actions }: CheckByHandProps) {
  const ids = (
    <>
      <input type="hidden" name="variantId" value={variantId} />
      <input type="hidden" name="attemptId" value={attemptId} />
    </>
  );
  return (
    <section className="check-by-hand" data-testid="check-by-hand" data-gate={open ? "open" : "closed"} aria-label={words.heading}>
      <h4>{words.heading}</h4>
      {words.lines.map((line) => (
        <p key={line}>{line}</p>
      ))}

      <form action={actions.live} className="cbh-form" data-testid="cbh-live">
        {ids}
        <label className="cbh-field">
          <span>{words.linkLabel}</span>
          <input type="text" name="link" inputMode="url" autoComplete="off" spellCheck={false} maxLength={2048} placeholder="https://" data-testid="cbh-link" />
          <small>{words.linkHint}</small>
        </label>
        <div className="tc-acts">
          <button type="submit" className="btn btn-primary btn-xs" data-testid="cbh-live-button">{words.liveButton}</button>
        </div>
      </form>

      {open ? (
        <div className="cbh-not-there" data-testid="cbh-not-there">
          <details className="cbh-again" data-testid="cbh-again">
            <summary className="btn btn-ghost btn-xs" data-testid="cbh-again-open">{words.againSummary}</summary>
            <form action={actions.again} className="cbh-confirm">
              {ids}
              <input type="hidden" name="confirm" value="yes" />
              <p className="frozen-note">{words.againWarning}</p>
              <div className="tc-acts">
                <button type="submit" className="btn btn-primary btn-xs" data-testid="cbh-again-confirm">{words.againConfirm}</button>
              </div>
            </form>
          </details>
          {canEdit ? (
            <form action={actions.edit} className="cbh-form" data-testid="cbh-edit">
              {ids}
              <p className="cbh-note">{words.editNote}</p>
              <div className="tc-acts">
                <button type="submit" className="btn btn-ghost btn-xs" data-testid="cbh-edit-button">{words.editButton}</button>
              </div>
            </form>
          ) : (
            <p className="frozen-note" data-testid="cbh-edit-blocked">{words.editBlocked}</p>
          )}
        </div>
      ) : (
        <p className="frozen-note" data-testid="cbh-gate-note">{words.gateNote}</p>
      )}
    </section>
  );
}
