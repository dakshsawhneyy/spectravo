"use client";

import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { PLATFORM_COPY, RULES_READ_ON } from "~/lib/tools/copy";
import { THREAD_PLATFORMS, copyAllText, countCards, initialThread, postText, statusLine, threadReducer, threadSummary, type CardCount, type ThreadPlatform } from "~/lib/tools/thread";

const TONE: Record<CardCount["level"], string> = { empty: "text-faint", ok: "text-accent-text", near: "text-warn", over: "text-fail", blocked: "text-fail", heavy: "text-fail" };
const NAMES: Record<ThreadPlatform, string> = { x: "X", bluesky: "Bluesky" };

type Focus = { id: number; ctl: "text" | "up" | "down" | "merge" | "cut" };

/** Copy to the clipboard; false when the browser refuses (the text is still on screen to select by hand). */
async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function ThreadTool({ counterHref }: { counterHref: string }) {
  const [state, dispatch] = useReducer(threadReducer, undefined, initialThread);
  const [copied, setCopied] = useState<string | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const boxes = useRef(new Map<number, HTMLTextAreaElement>());
  const pendingFocus = useRef<Focus | null>(null);

  const counts = useMemo(() => countCards(state), [state]);
  const summary = threadSummary(state);
  const status = statusLine(state.announce, copyFailed);

  // After a move / merge / cut the thing the person was using has a new place: put the keyboard focus back on it.
  useEffect(() => {
    const f = pendingFocus.current;
    if (!f) return;
    pendingFocus.current = null;
    const root = document.querySelector(`[data-card="${f.id}"]`);
    const el = root?.querySelector<HTMLElement>(`[data-ctl="${f.ctl}"]:not(:disabled)`) ?? root?.querySelector<HTMLElement>(`[data-ctl="text"]`);
    el?.focus();
  }, [state.cards]);

  async function doCopy(key: string, text: string) {
    const ok = await copy(text);
    setCopyFailed(!ok);
    setCopied(ok ? key : null);
    if (ok) setTimeout(() => setCopied((c) => (c === key ? null : c)), 1800);
  }

  const splitFor = state.splitFor;
  const platformName = NAMES[state.platform];

  return (
    <div>
      <label htmlFor="thread-source" className="text-[15px] font-semibold">
        Your long text
      </label>
      <p id="thread-help" className="mt-1 text-[14px] text-muted">
        Paste what you want to say. It is cut at the end of sentences, never inside a link, @name, #tag or emoji.
      </p>
      <textarea
        id="thread-source"
        value={state.source}
        onChange={(e) => dispatch({ type: "source", text: e.target.value })}
        aria-describedby="thread-help"
        rows={7}
        spellCheck
        autoComplete="off"
        className="field mt-3 min-h-[9rem] resize-y leading-relaxed"
        placeholder="Paste a long text here"
      />

      <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-3">
        <fieldset className="flex items-center gap-4">
          <legend className="sr-only">Split for</legend>
          <span aria-hidden className="text-[14px] text-muted">
            Split for
          </span>
          {THREAD_PLATFORMS.map((p) => (
            <label key={p} className="flex min-h-[44px] cursor-pointer items-center gap-2 text-[15px]">
              <input type="radio" name="thread-platform" value={p} checked={state.platform === p} onChange={() => dispatch({ type: "platform", platform: p })} className="size-5 accent-[var(--accent)]" />
              {NAMES[p]}
            </label>
          ))}
        </fieldset>
        <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-[15px]">
          <input type="checkbox" checked={state.numbered} onChange={(e) => dispatch({ type: "numbered", on: e.target.checked })} className="size-5 accent-[var(--accent)]" />
          Add 1/2, 2/2 numbers
        </label>
        <button type="button" className="btn btn-primary" onClick={() => dispatch({ type: "split" })} disabled={state.source.trim() === ""}>
          {state.cards.length ? "Split again from the box" : "Split into posts"}
        </button>
      </div>

      {state.confirmReplace && (
        <div className="mt-4 rounded-xl bg-warn-soft p-4 text-[15px]" role="alert">
          <p className="font-medium text-warn">Splitting again replaces the posts you changed.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className="btn btn-primary btn-sm" onClick={() => dispatch({ type: "confirm_split" })}>
              Replace my posts
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => dispatch({ type: "cancel_split" })}>
              Keep my posts
            </button>
          </div>
        </div>
      )}

      {state.refused && (
        <p className="mt-4 rounded-xl bg-fail-soft p-4 text-[15px] text-fail" role="alert">
          {state.refused}
        </p>
      )}

      {state.cards.length > 0 && (
        <section aria-labelledby="posts-title" className="mt-10">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 id="posts-title" className="text-[1.35rem] leading-tight">
                Your posts
              </h2>
              <p className="mt-1 text-[15px] text-muted" data-testid="thread-summary">
                {summary}
              </p>
              {state.notes.map((n) => (
                <p key={n} className="mt-1 text-[14px] text-muted">
                  {n}
                </p>
              ))}
              {splitFor && splitFor !== state.platform && (
                <p className="mt-1 text-[14px] font-medium text-warn">
                  These posts were cut for {NAMES[splitFor]}. The counts are for {platformName}. Press &ldquo;Split again from the box&rdquo; to cut them for {platformName}.
                </p>
              )}
            </div>
            <button type="button" className="btn btn-ghost" onClick={() => doCopy("all", copyAllText(state))}>
              {copied === "all" ? "Copied all" : "Copy all"}
            </button>
          </div>
          <p className="mt-2 text-[13.5px] text-faint">Copy all puts a blank line between the posts. Paste them one at a time into {platformName}&apos;s own thread box: this page never posts for you.</p>
          {/* The live region always exists (screen readers only announce changes to one that was already there), but with nothing to say it takes no room:
              an empty sticky strip used to sit over the cards while you scrolled (S-193 L6). */}
          <p
            className={status ? "sticky top-[4.5rem] z-10 mt-3 rounded-lg bg-bg/90 px-1 py-1 text-[14.5px] font-medium backdrop-blur" : "sr-only"}
            role="status"
            aria-live="polite"
            data-testid="thread-status"
          >
            {status}
          </p>

          <ol className="mt-3 space-y-4">
            {state.cards.map((card, i) => {
              const c = counts[i];
              const n = state.cards.length;
              const label = c.numberLabel ? `Post ${i + 1} of ${n} (${c.numberLabel})` : `Post ${i + 1} of ${n}`;
              return (
                <li key={card.id} data-card={card.id} className="panel p-4" aria-label={`Post ${i + 1} of ${n}`}>
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <label htmlFor={`post-${card.id}`} className="text-[15px] font-semibold">
                      {label}
                    </label>
                    <p className={`text-[14.5px] font-medium tabular-nums ${TONE[c.level]}`} data-testid={`count-${i + 1}`}>
                      <span className="font-heading text-[1.15rem] font-semibold">{c.label}</span> <span aria-hidden>·</span> {c.status}
                    </p>
                  </div>
                  <textarea
                    id={`post-${card.id}`}
                    ref={(el) => {
                      if (el) boxes.current.set(card.id, el);
                      else boxes.current.delete(card.id);
                    }}
                    data-ctl="text"
                    value={card.text}
                    onChange={(e) => dispatch({ type: "edit", id: card.id, text: e.target.value })}
                    spellCheck
                    rows={3}
                    style={{ fieldSizing: "content" } as React.CSSProperties}
                    className="field mt-2 min-h-[5.5rem] resize-y leading-relaxed"
                  />
                  {card.mid && <p className="mt-2 text-[13.5px] text-warn">One sentence here was longer than a whole post, so it was cut between words. Check where it breaks.</p>}
                  {c.problems.length > 0 && (
                    <ul className="mt-2 list-disc space-y-1 pl-5 text-[13.5px] text-muted">
                      {c.problems.map((p) => (
                        <li key={p.code}>{p.message}</li>
                      ))}
                    </ul>
                  )}
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" className="btn btn-ghost btn-sm" data-ctl="copy" onClick={() => doCopy(`c${card.id}`, postText(state.cards, i, state.numbered))} disabled={c.level === "empty"} aria-label={`Copy post ${i + 1}`}>
                      {copied === `c${card.id}` ? "Copied" : "Copy"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      data-ctl="cut"
                      aria-label={`Split at cursor, post ${i + 1}`}
                      onClick={() => {
                        pendingFocus.current = { id: card.id, ctl: "text" };
                        dispatch({ type: "cut", id: card.id, at: boxes.current.get(card.id)?.selectionStart ?? 0 });
                      }}
                    >
                      Split at cursor
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      data-ctl="merge"
                      aria-label={`Merge with next, post ${i + 1} with post ${i + 2}`}
                      disabled={i === n - 1}
                      onClick={() => {
                        pendingFocus.current = { id: card.id, ctl: "merge" };
                        dispatch({ type: "merge", id: card.id });
                      }}
                    >
                      Merge with next
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      data-ctl="up"
                      aria-label={`Move up, post ${i + 1}`}
                      disabled={i === 0}
                      onClick={() => {
                        pendingFocus.current = { id: card.id, ctl: i === 1 ? "down" : "up" };
                        dispatch({ type: "move", id: card.id, dir: -1 });
                      }}
                    >
                      Move up
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      data-ctl="down"
                      aria-label={`Move down, post ${i + 1}`}
                      disabled={i === n - 1}
                      onClick={() => {
                        pendingFocus.current = { id: card.id, ctl: i === n - 2 ? "up" : "down" };
                        dispatch({ type: "move", id: card.id, dir: 1 });
                      }}
                    >
                      Move down
                    </button>
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      )}

      <h2 className="mt-14 text-[1.35rem] leading-tight">How it splits, and what to know</h2>
      <ul className="mt-3 max-w-[46rem] list-disc space-y-2 pl-5 text-[15px] leading-relaxed text-muted">
        <li>Whole sentences go into each post, as many as fit. A post is never cut inside a word, a link, an @name, a #tag or an emoji.</li>
        <li>One sentence longer than a whole post is cut between words, and the post says so, so you can fix it by hand.</li>
        <li>Every post is kept short enough to carry its number (up to &ldquo;99/99&rdquo;) even when numbering is off, so with numbering off a post can have a few characters of spare room.</li>
        <li>
          The counts are the same as on the{" "}
          <a className="link" href={counterHref}>
            character counter
          </a>
          : on X emoji and CJK characters count 2 and every link counts 23; on Bluesky 300 characters as you see them (and 3,000 bytes), links counted in full. Rules last read on {RULES_READ_ON}: {THREAD_PLATFORMS.map((p, i) => (
            <span key={p}>
              {i > 0 ? ", " : ""}
              <a className="link" href={PLATFORM_COPY[p].source.url} target="_blank" rel="noopener noreferrer">
                {PLATFORM_COPY[p].source.label}
              </a>
            </span>
          ))}
          .
        </li>
        <li>Splitting a post by hand uses the cursor: click where the new post should start, then press &ldquo;Split at cursor&rdquo;. It refuses a spot inside a link, @name, #tag or emoji.</li>
        <li>Free to use, nothing is posted from here. You copy each post and paste it where you write.</li>
      </ul>
    </div>
  );
}
