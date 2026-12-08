"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon, PIcon } from "@/components/sv/icons";
import type { CounterState } from "@/platforms/rules/counter";
import { previewPieces } from "@/platforms/rules/preview";
import type { PlatformId } from "@/platforms/rules/common";
import type { PlatformStatus } from "@/lib/platform-status";

// One preview card of "How it lands" (S4a). It shows an APPROXIMATE preview of what an API post will look like.
// The text is rendered as React text children inside <span>s: never as HTML. Spectravo cannot turn a pasted
// "<script>" into anything but the characters you typed. (A test scans the composer for dangerouslySetInnerHTML.)

export const UNIT: Record<PlatformId, string> = { bluesky: "characters", x: "weighted", linkedin: "characters", threads: "characters" };
const ROT: Record<PlatformId, string> = { bluesky: "-.8deg", x: ".7deg", linkedin: ".6deg", threads: "-.7deg" };
const fmtN = (n: number) => n.toLocaleString("en-US");

/** The progress ring: the counter at a glance. `idle` = left out. */
export function Ring({ c, idle, label }: { c: CounterState; idle?: boolean; label?: boolean }) {
  const ratio = c.limit ? c.used / c.limit : 0;
  const cls = idle ? "idle" : c.used > c.limit || c.level === "blocked" ? "over" : ratio > 0.9 ? "warn" : "";
  const dash = (113.1 * (1 - Math.min(1, ratio))).toFixed(1);
  return (
    <span className={`ring ${cls}`} aria-hidden="true">
      <svg viewBox="0 0 44 44">
        <circle className="trk" cx="22" cy="22" r="18" />
        <circle className="bar" cx="22" cy="22" r="18" style={{ strokeDashoffset: dash }} />
      </svg>
      {label ? <b>{c.used >= 1000 ? `${(c.used / 1000).toFixed(1)}k` : c.used}</b> : null}
    </span>
  );
}

/** The text window of a card: fixed height, scrolls inside, and (when typing at the end) follows the end of the text. */
function PreviewText({ platform, text, followEnd }: { platform: PlatformId; text: string; followEnd: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const measure = () => {
    const el = ref.current;
    if (el) setMore(el.scrollHeight - el.clientHeight - el.scrollTop > 2);
  };
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && followEnd > 0) el.scrollTop = el.scrollHeight;
    measure();
  }, [text, followEnd]);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const pieces = previewPieces(platform, text);
  return (
    <div className={`pc-text${more ? " more" : ""}`} ref={ref} onScroll={measure}>
      {pieces.length === 0 ? (
        <span style={{ color: "var(--faint)" }}>Nothing to show yet.</span>
      ) : (
        pieces.map((p, i) => (p.kind === "text" ? <span key={i}>{p.text}</span> : <span key={i} className="lk">{p.text}</span>))
      )}
    </div>
  );
}

export type CardProps = {
  platform: PlatformId;
  name: string;
  /** "@handle" / "not connected" */
  account: string;
  who: string;
  initials: string;
  text: string;
  counter: CounterState;
  connected: boolean;
  left: boolean;
  edited: boolean;
  /** Already scheduled / sent / cancelled: shown as it is, the words of that state in the foot. */
  departedLabel: string | null;
  compact: boolean;
  active: boolean;
  /** One reserved line under the text (cost, link notes). */
  note: string;
  copied: boolean;
  followEnd: number;
  index: number;
  /** The float-in animation of the first second. */
  enter: boolean;
  /** What this place says about itself: the chip, the one line under it, and the "Send to this platform" switch (S-093). */
  status: PlatformStatus;
  /** S-106: false while "Write differently for each platform" is OFF: the card is a read-only preview (nothing to click to edit). */
  editable: boolean;
  /** S-106: the plain line + one-click fix when this place cannot take the text as written (only passed while the switch is OFF). */
  fix: { line: string; button: string } | null;
  onFix: () => void;
  /** Where "Connect Bluesky" goes (the connect screen, told to come back here). */
  connectHref: string;
  onConnect: (e: React.MouseEvent<HTMLAnchorElement>) => void;
  onToggleSend: () => void;
  onSelect: () => void;
  onCopy: () => void;
};

export function PreviewCard(p: CardProps) {
  const c = p.counter;
  const over = Math.max(0, c.used - c.limit);
  const blocked = c.level === "blocked";
  const miniSt = p.departedLabel ?? (p.left ? "Left out today" : over ? `Over by ${fmtN(over)}` : blocked ? "Needs a change" : p.edited ? "Edited" : "Follows main text");
  const bad = !p.left && !p.departedLabel && (over > 0 || blocked);
  const who =
    p.platform === "linkedin" ? (
      <>
        <div className="pc-name">{p.who}<span className="pc-sub">&middot; You</span></div>
        <div className="pc-sub">{p.account}</div>
        <div className="pc-sub" style={{ display: "flex", alignItems: "center", gap: 4 }}>Just now &middot; <Icon id="globe" /></div>
      </>
    ) : p.platform === "threads" ? (
      <>
        <div className="pc-name">{p.who}<span className="pc-sub">now</span></div>
        <div className="pc-sub">{p.account}</div>
      </>
    ) : (
      <>
        <div className="pc-name">{p.who}</div>
        <div className="pc-sub">{p.account} &middot; now</div>
      </>
    );
  const acts =
    p.platform === "linkedin" ? (
      <><span><Icon id="heart" />Like</span><span><Icon id="reply" />Comment</span><span><Icon id="repost" />Repost</span><span><Icon id="send" />Send</span></>
    ) : p.platform === "x" ? (
      <><span><Icon id="reply" /></span><span><Icon id="repost" /></span><span><Icon id="heart" /></span><span><Icon id="chart" /></span><span><Icon id="share" /></span></>
    ) : p.platform === "bluesky" ? (
      <><span><Icon id="reply" /></span><span><Icon id="repost" /></span><span><Icon id="heart" /></span><span><Icon id="dots" /></span></>
    ) : (
      <><span><Icon id="heart" /></span><span><Icon id="reply" /></span><span><Icon id="repost" /></span><span><Icon id="send" /></span></>
    );

  let st: React.ReactNode;
  if (p.departedLabel) st = <div className="st"><b>{p.departedLabel}</b><span className="sd">This text can no longer change.</span></div>;
  else if (p.left) st = <div className="st"><b>Left out today</b><span className="sd">Not sent to {p.name}</span></div>;
  else if (over > 0) st = <div className="st over" title={`${fmtN(c.used)} of ${fmtN(c.limit)} ${UNIT[p.platform]}`}><b>Over by {fmtN(over)}</b><span className="sd">{fmtN(c.used)} of {fmtN(c.limit)} {p.platform === "x" ? "(link = 23)" : UNIT[p.platform]}</span></div>;
  else if (blocked) st = <div className="st over"><b>Needs a change</b><span className="sd">{c.problems.find((x) => x.severity === "error")?.message.slice(0, 60) ?? "See the check under the box."}</span></div>;
  else st = <div className="st"><b>{fmtN(c.used)} / {fmtN(c.limit)}</b><span className="sd">{p.connected ? "Fits. Goes out as shown." : "Fits. Not sent."}</span></div>;

  const label = !p.editable
    ? `${p.name} preview${over ? `, ${fmtN(c.used)} of ${fmtN(c.limit)}, over by ${fmtN(over)}` : ""}`
    : p.compact
      ? `${p.name}, ${fmtN(c.used)} of ${fmtN(c.limit)}${over ? `, over by ${fmtN(over)}` : ""}. Press Enter to edit this version.`
      : `${p.name} preview. Press Enter to edit this version.`;

  return (
    <article
      className={`pc ${p.platform}${p.active && p.editable ? " is-active" : ""}${p.left ? " leftout" : ""}${p.enter ? " enter" : ""}`}
      data-p={p.platform}
      data-compact={String(p.compact)}
      data-editable={String(p.editable)}
      style={{ ["--r" as string]: ROT[p.platform], animationDelay: `${p.index * 90}ms` }}
      tabIndex={p.editable ? 0 : undefined}
      role="group"
      aria-label={label}
      title={p.compact && !p.connected ? `${p.name} is not sent` : undefined}
      onClick={(e) => {
        if (!p.editable || (e.target as HTMLElement).closest("[data-act]")) return;
        p.onSelect();
      }}
      onKeyDown={(e) => {
        if (p.editable && (e.key === "Enter" || e.key === " ") && e.target === e.currentTarget) {
          e.preventDefault();
          p.onSelect();
        }
      }}
    >
      <div className="pc-mini" aria-hidden={!p.compact}>
        <div className="pc-mini-in">
          <div className="mini-row">
            <span className="mini-tile"><PIcon id={p.platform} /></span>
            <span className="mini-t"><b>{p.name}</b><span className={`mini-s${bad ? " over" : ""}`}>{miniSt}</span></span>
            <span className={`mini-n num${bad ? " over" : ""}`}>{fmtN(c.used)}/{fmtN(c.limit)}</span>
          </div>
        </div>
      </div>
      <div className="pc-full" inert={p.compact}>
        <div className="pc-full-in">
          <div className="pc-body">
            <div className="pc-who">
              <span className="avatar" aria-hidden="true">{p.initials}</span>
              <div>{who}</div>
              <span className="pc-brand" style={{ color: p.platform === "bluesky" ? "#1185fe" : p.platform === "linkedin" ? "#0a66c2" : "currentColor" }}><PIcon id={p.platform} /></span>
            </div>
            <PreviewText platform={p.platform} text={p.text} followEnd={p.followEnd} />
            <div className="pc-acts" aria-hidden="true">{acts}</div>
          </div>
          <div className="pc-note">
            {p.fix ? (
              <div className="pc-fix" data-testid={`fix-${p.platform}`}>
                <span className="pc-fix-line">{p.fix.line}</span>
                <button type="button" className="link-btn pc-fix-btn" data-act="fix" onClick={p.onFix}>{p.fix.button}</button>
              </div>
            ) : (
              <span className={p.note ? "" : "quiet"} title={p.note}>{p.note || "Nothing to flag for this platform."}</span>
            )}
          </div>
          <PlatformStatusBlock p={p} />
          <div className="pc-foot">
            <Ring c={c} idle={p.left || !!p.departedLabel} />
            {st}
            {!p.connected && !p.departedLabel ? (
              <button type="button" className="btn btn-ghost btn-xs" data-act="copy" onClick={p.onCopy}>
                <Icon id={p.copied ? "check" : "copy"} />
                {p.copied ? "Copied" : "Copy"}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </article>
  );
}

/** The status chip, its one-line meaning, and the "Send to this platform" switch. Fixed height: nothing moves when the state changes. */
function PlatformStatusBlock({ p }: { p: CardProps }) {
  const s = p.status;
  const lineId = `ps-line-${p.platform}`;
  return (
    <div className="pc-status" data-kind={s.kind} data-p={p.platform}>
      {s.connectLabel ? (
        <a className="ps-chip is-link" href={p.connectHref} data-act="connect" onClick={p.onConnect} aria-describedby={lineId}>{s.chip}</a>
      ) : (
        <span className="ps-chip" aria-describedby={lineId}>{s.chip}</span>
      )}
      <label className="ps-send" data-act="toggle" data-disabled={String(!s.canToggle)}>
        <input
          type="checkbox"
          role="switch"
          checked={s.sendOn}
          aria-disabled={!s.canToggle}
          aria-describedby={lineId}
          onChange={() => {
            if (s.canToggle) p.onToggleSend();
          }}
        />
        <span className="ps-track" aria-hidden="true"><i /></span>
        <span className="ps-text">Send to this platform<span className="sr-only"> ({p.name})</span></span>
      </label>
      <p className="ps-line" id={lineId}>{s.line}</p>
    </div>
  );
}
