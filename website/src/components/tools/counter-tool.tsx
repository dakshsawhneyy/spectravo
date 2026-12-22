"use client";

import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { PLATFORM_COPY, RULES_READ_ON } from "~/lib/tools/copy";
import { EXAMPLES } from "~/lib/tools/examples";
import { MAX_CHARS, TOOL_PLATFORMS, countAll, fitSummary, type CounterRow } from "~/lib/tools/counter";

const TONE: Record<CounterRow["level"], string> = {
  empty: "text-faint",
  ok: "text-accent-text",
  near: "text-warn",
  over: "text-fail",
  blocked: "text-fail",
};
const BAR: Record<CounterRow["level"], string> = { empty: "bg-line-strong", ok: "bg-accent", near: "bg-warn", over: "bg-fail", blocked: "bg-fail" };

function CountCard({ row }: { row: CounterRow }) {
  const pct = row.limit === 0 ? 0 : Math.min(100, Math.round((row.used / row.limit) * 100));
  return (
    <div className="panel p-4" data-platform={row.platform} data-level={row.level}>
      <h3 className="text-[1rem] leading-tight">{row.name}</h3>
      <p className="mt-2 font-heading text-[2rem] font-semibold leading-none tabular-nums" aria-label={`${row.name}: ${row.used} of ${row.limit}`}>
        <span data-testid={`used-${row.platform}`}>{row.used.toLocaleString("en-US")}</span>
        <span className="text-faint"> / {row.limit.toLocaleString("en-US")}</span>
      </p>
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-subtle" aria-hidden>
        <div className={`h-full rounded-full motion-safe:transition-[width] motion-safe:duration-200 ${BAR[row.level]}`} style={{ width: `${row.level === "empty" ? 0 : Math.max(pct, 2)}%` }} />
      </div>
      <p className={`mt-3 text-[14.5px] font-medium ${TONE[row.level]}`}>{row.status}</p>
      {row.extra.map((line) => (
        <p key={line} className="mt-1 text-[13.5px] text-muted">
          {line}
        </p>
      ))}
      {row.problems.length > 0 && (
        <ul className="mt-2 list-disc space-y-1 pl-5 text-[13.5px] text-muted">
          {row.problems.map((p) => (
            <li key={p.code}>{p.message}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function CounterTool() {
  const [text, setText] = useState("");
  const boxRef = useRef<HTMLTextAreaElement>(null);
  // The counting runs a moment after the typing, so a fast typist never waits on it.
  const deferred = useDeferredValue(text);
  const result = useMemo(() => countAll(deferred), [deferred]);
  const [heard, setHeard] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setHeard(fitSummary(result)), 700);
    return () => clearTimeout(t);
  }, [result]);

  function use(value: string) {
    setText(value);
    boxRef.current?.focus();
  }

  return (
    <div>
      <label htmlFor="post-text" className="text-[15px] font-semibold">
        Your post
      </label>
      <p id="post-help" className="mt-1 text-[14px] text-muted">
        Type or paste. The counts update as you go. Up to {MAX_CHARS.toLocaleString("en-US")} characters.
      </p>
      <textarea
        id="post-text"
        ref={boxRef}
        value={text}
        onChange={(e) => setText(e.target.value)}
        aria-describedby="post-help"
        rows={5}
        spellCheck
        autoComplete="off"
        className="field mt-3 min-h-[9rem] resize-y leading-relaxed"
        placeholder="Write or paste your post here"
      />
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <span className="text-[14px] text-muted">Try an example:</span>
        {EXAMPLES.map((e) => (
          <button key={e.id} type="button" className="btn btn-ghost btn-sm" onClick={() => use(e.text)}>
            {e.label}
          </button>
        ))}
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => use("")} disabled={text === ""}>
          Clear
        </button>
      </div>

      <h2 className="mt-8 text-[1.35rem] leading-tight">Counts</h2>
      {result.status === "refused" ? (
        <p className="mt-3 rounded-xl bg-fail-soft p-4 text-[15px] text-fail" role="alert">
          {result.message}
        </p>
      ) : (
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4" role="group" aria-label="Count for each platform">
          {result.rows.map((row) => (
            <CountCard key={row.platform} row={row} />
          ))}
        </div>
      )}
      <p className="sr-only" role="status" aria-live="polite">
        {heard}
      </p>

      <h2 className="mt-12 text-[1.35rem] leading-tight">How each platform counts</h2>
      <p className="mt-2 max-w-[44rem] text-[15px] leading-relaxed text-muted">
        The same text can be a different length on each platform. These are the rules this page uses, in plain words, and what it only estimates. The platforms&apos; own pages were last read on {RULES_READ_ON}; they can change, so check the source link.
      </p>
      <div className="mt-5 grid gap-4 md:grid-cols-2">
        {TOOL_PLATFORMS.map((p) => {
          const c = PLATFORM_COPY[p];
          return (
            <article key={p} className="panel p-5" aria-labelledby={`how-${p}`}>
              <h3 id={`how-${p}`} className="text-[1.1rem] leading-tight">
                {c.name}
              </h3>
              <p className="mt-2 text-[15px] font-medium">{c.limit}</p>
              <ul className="mt-2 list-disc space-y-1.5 pl-5 text-[14.5px] leading-relaxed text-muted">
                {c.how.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ul>
              <h4 className="mt-4 text-[13px] font-semibold uppercase tracking-wider text-faint">What this page assumes</h4>
              <ul className="mt-1.5 list-disc space-y-1.5 pl-5 text-[14.5px] leading-relaxed text-muted">
                {c.assumes.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ul>
              <h4 className="mt-4 text-[13px] font-semibold uppercase tracking-wider text-faint">What is only an estimate</h4>
              <p className="mt-1.5 text-[14.5px] leading-relaxed text-muted">{c.estimate}</p>
              <p className="mt-4 text-[14px]">
                Source:{" "}
                <a className="link" href={c.source.url} target="_blank" rel="noopener noreferrer">
                  {c.source.label}
                </a>
              </p>
            </article>
          );
        })}
      </div>
    </div>
  );
}
