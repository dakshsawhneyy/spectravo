import type { Block } from "~/lib/docs/types";
import { quoted } from "~/lib/docs/app-facts";
import { Inline } from "./inline";

const TONE = {
  today: { label: "True today", box: "bg-accent-soft", chip: "text-accent-text" },
  untested: { label: "Untested", box: "bg-warn-soft", chip: "text-warn" },
  careful: { label: "Careful", box: "bg-fail-soft", chip: "text-fail" },
} as const;

/** Draws the blocks of a docs page. Layout only: the words are data (src/lib/docs/content). */
export function Blocks({ blocks }: { blocks: Block[] }) {
  return (
    <>
      {blocks.map((b, i) => {
        switch (b.t) {
          case "h2":
            return (
              <h2 key={i} id={b.id} className="mt-12 scroll-mt-24 text-[1.5rem] leading-tight sm:text-[1.75rem]">
                {b.text}
              </h2>
            );
          case "p":
            return (
              <p key={i} className="mt-4 text-[16px] leading-relaxed text-muted">
                <Inline text={b.text} />
              </p>
            );
          case "steps":
            return (
              <ol key={i} className="mt-4 grid list-decimal gap-3 pl-6 text-[16px] leading-relaxed text-muted marker:font-medium marker:text-fg">
                {b.items.map((s, j) => (
                  <li key={j} className="pl-1">
                    <Inline text={s} />
                  </li>
                ))}
              </ol>
            );
          case "list":
            return (
              <ul key={i} className="mt-4 grid list-disc gap-3 pl-6 text-[16px] leading-relaxed text-muted marker:text-faint">
                {b.items.map((s, j) => (
                  <li key={j} className="pl-1">
                    <Inline text={s} />
                  </li>
                ))}
              </ul>
            );
          case "code":
            return (
              <figure key={i} className="mt-4">
                {b.caption ? <figcaption className="mb-1.5 text-[13px] text-faint">{b.caption}</figcaption> : null}
                <pre tabIndex={0} aria-label={b.caption ? `${b.caption} (scrolls sideways)` : "Code (scrolls sideways)"} className="overflow-x-auto rounded-xl bg-[var(--code-bg)] p-4 font-mono text-[13px] leading-[1.8] text-[var(--code-fg)]">
                  {b.lines.join("\n")}
                </pre>
              </figure>
            );
          case "note": {
            const t = TONE[b.tone];
            return (
              <div key={i} role="note" className={`mt-6 rounded-2xl p-5 ${t.box}`}>
                <p className={`font-mono text-[12px] uppercase tracking-wider ${t.chip}`}>{t.label}</p>
                <p className="mt-1 text-[16px] font-semibold text-fg">{b.title}</p>
                <p className="mt-1 text-[15.5px] leading-relaxed text-fg/80">
                  <Inline text={b.text} />
                </p>
              </div>
            );
          }
          case "table":
            return (
              <div key={i} className="mt-4 overflow-x-auto rounded-xl shadow-[var(--sh-ring)]" role="region" aria-label="Table (scrolls sideways)" tabIndex={0}>
                <table className="w-full min-w-[32rem] border-collapse text-left text-[15px]">
                  <thead>
                    <tr className="bg-subtle">
                      {b.head.map((h) => (
                        <th key={h} scope="col" className="px-4 py-2.5 font-medium text-fg">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((r, j) => (
                      <tr key={j} className="border-t border-line align-top">
                        {r.map((c, k) => (
                          <td key={k} className="px-4 py-2.5 leading-relaxed text-muted">
                            <Inline text={c} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "app":
            return (
              <figure key={i} className="mt-4">
                <figcaption className="mb-1.5 text-[13px] text-faint">{b.caption}</figcaption>
                <blockquote className="rounded-xl border-l-4 border-accent bg-surface px-4 py-3 text-[15.5px] leading-relaxed text-fg shadow-[var(--sh-ring)]">{quoted(b.fact, b.fill)}</blockquote>
              </figure>
            );
        }
      })}
    </>
  );
}
