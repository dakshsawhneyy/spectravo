"use client";

import { useRef, useState } from "react";
import { Critter } from "./critter";
import { BlueskyIcon } from "./icons";
import type { DemoState } from "~/lib/demo-states";

const TONE: Record<string, { badge: string; box: string }> = {
  live: { badge: "badge-live", box: "bg-accent-soft" },
  failed: { badge: "badge-fail", box: "bg-fail-soft" },
  unknown: { badge: "badge-wip", box: "bg-warn-soft" },
  retrying: { badge: "badge-wip", box: "bg-warn-soft" },
};
const toneOf = (t: string) => TONE[t] ?? { badge: "badge-idle", box: "bg-subtle" };

export function StatusSwitcher({ states }: { states: DemoState[] }) {
  const [i, setI] = useState(0);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const s = states[i];
  const t = toneOf(s.tone);

  function onKey(e: React.KeyboardEvent) {
    const last = states.length - 1;
    const n =
      e.key === "ArrowRight" ? (i + 1) % states.length : e.key === "ArrowLeft" ? (i + last) % states.length : e.key === "Home" ? 0 : e.key === "End" ? last : -1;
    if (n < 0) return;
    e.preventDefault();
    setI(n);
    tabs.current[n]?.focus();
  }

  return (
    <div className="relative pt-16 sm:pt-0">
      {/* the crew member for this state, perched on the card's corner */}
      <div key={s.key} className="pop-in absolute right-4 top-0 z-10 sm:-right-4 sm:-top-16" aria-hidden>
        <Critter kind={s.critter} id={`sw-${s.key}`} className="size-[80px] drop-shadow-[0_14px_14px_#0000002e] sm:size-[124px]" />
      </div>

      <div className="shell">
        <div className="panel overflow-hidden">
          <div role="tablist" aria-label="Post states" onKeyDown={onKey} className="flex gap-1 overflow-x-auto border-b border-line p-2 pr-28 [scrollbar-width:none] sm:pr-28">
            {states.map((st, n) => {
              const on = n === i;
              return (
                <button
                  key={st.key}
                  ref={(el) => {
                    tabs.current[n] = el;
                  }}
                  role="tab"
                  id={`tab-${st.key}`}
                  aria-selected={on}
                  aria-controls="status-panel"
                  tabIndex={on ? 0 : -1}
                  onClick={() => setI(n)}
                  className={`h-9 shrink-0 rounded-full px-3.5 text-[13.5px] font-medium transition-colors ${on ? "bg-fg text-bg" : "text-muted hover:bg-subtle hover:text-fg"}`}
                >
                  {st.tab}
                </button>
              );
            })}
          </div>

          {/* A copy of the app's post page, made inert: you can look, not click. */}
          <div id="status-panel" role="tabpanel" tabIndex={0} aria-labelledby={`tab-${s.key}`} className="p-5 sm:p-7">
            <div>
              <div className="flex items-center gap-2.5">
                <span className="grid size-8 place-items-center rounded-lg bg-[#1185fe] text-white">
                  <BlueskyIcon className="size-4" />
                </span>
                <p className="text-[16px] font-[560] tracking-[-0.02em]">Post to Bluesky (@you.bsky.social)</p>
              </div>
              <blockquote className="mt-5 rounded-xl px-4 py-3 text-[14px] leading-relaxed shadow-[var(--sh-ring)]">
                Shipped scheduling today. Pick a time in your own time zone, and even on the night the clocks change, it
                posts once. Not twice. Not never.
              </blockquote>

              <div aria-live="polite" className="mt-4">
                <div key={s.key} className={`state-swap rounded-xl px-4 py-4 ${t.box}`}>
                  <span className={`badge ${t.badge}`}>{s.label}</span>
                  <p className="mt-3 text-[14.5px] leading-relaxed">{s.detail}</p>
                  {s.hasLink ? <p className="mt-3 text-[14px] font-medium underline underline-offset-4">View it on Bluesky</p> : null}
                </div>
              </div>

              <p className="sr-only">{s.actions.length ? `The post page offers: ${s.actions.join(", ")}.` : ""}</p>
              <div inert aria-hidden className="mt-4 flex min-h-9 select-none flex-wrap gap-2">
                {s.actions.map((a, n) => (
                  <span
                    key={a}
                    className={`inline-flex h-9 items-center rounded-lg px-3.5 text-[13.5px] font-medium ${
                      a.startsWith("Cancel") ? "bg-fail-soft text-fail" : n === 0 ? "bg-fg text-bg" : "shadow-[var(--sh-ring)]"
                    }`}
                  >
                    {a}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
