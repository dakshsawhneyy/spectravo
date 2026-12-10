"use client";

import Link from "next/link";
import { copyIntoNewPostAction } from "@/app/compose-actions";
import { Icon } from "@/components/sv/icons";
import type { GoesTo } from "@/lib/composer-v3";
import { zoneShort } from "./format";
import { Picker, type When } from "./picker";

// The bottom bar: what will happen, the time, Schedule / Post now. (Moved out of composer.tsx, S-124 step 0: same code, no change in behaviour.)
// The element with id "dockWrap" is the one "Trim it" measures (use-trim-reveal.ts): it is fixed over the page.

export function Dock({ goes, dockNote, shaking, onShakeEnd, when, zone, pkOpen, onTogglePicker, onWhen, onPickerDone, nothingLeft, postId, busy, onGo }: {
  goes: GoesTo;
  dockNote: string;
  shaking: boolean;
  onShakeEnd: () => void;
  when: When | null;
  zone: string;
  pkOpen: boolean;
  onTogglePicker: () => void;
  onWhen: (w: When) => void;
  onPickerDone: () => void;
  nothingLeft: boolean;
  postId: string | null;
  busy: boolean;
  onGo: (kind: "now" | "later") => void;
}) {
  const whenNice = (() => {
    if (!when) return "Pick a time";
    const d = new Date(`${when.date}T12:00:00`);
    const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    return `${DOW[d.getDay()]} ${d.getDate()} ${MON[d.getMonth()]}, ${when.time}`;
  })();
  return (
    <div className={`c3-dock${shaking ? " shake" : ""}`} id="dockWrap" role="group" aria-label="Schedule" onAnimationEnd={onShakeEnd}>
      <div className="c3-go">
        <b id="goT">{goes.title}</b>
        <span id="goS">{goes.sub}</span>
        <span className="c3-note" id="dockNote" role="status">{dockNote}</span>
      </div>
      <div className="c3-acts" id="dockActs">
        <div className="when">
          <button type="button" className="when-btn" id="whenBtn" aria-haspopup="dialog" aria-expanded={pkOpen} aria-controls="picker" onClick={onTogglePicker} disabled={nothingLeft}>
            <span className="ic"><Icon id="cal" /></span>
            <span><small>When</small><b id="whenText">{when ? `${whenNice} ${zoneShort(zone)}` : "Pick a time"}</b></span>
          </button>
          {pkOpen && when ? <Picker value={when} zone={zone} onChange={onWhen} onDone={onPickerDone} /> : null}
        </div>
        {nothingLeft ? (
          <>
            {postId ? <Link className="btn btn-ghost" href={`/posts/${postId}`}>See the post</Link> : null}
            {postId ? (
              <form action={copyIntoNewPostAction}>
                <input type="hidden" name="postId" value={postId} />
                <button type="submit" className="btn btn-primary">Copy into new post</button>
              </form>
            ) : null}
          </>
        ) : (
          <>
            <button type="button" className="btn btn-ghost" onClick={() => onGo("later")} disabled={busy}>Schedule</button>
            <button type="button" className="btn btn-primary" onClick={() => onGo("now")} disabled={busy}>Post now</button>
          </>
        )}
      </div>
    </div>
  );
}
