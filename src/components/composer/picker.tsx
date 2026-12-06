"use client";

import { useState } from "react";
import { Icon } from "@/components/sv/icons";
import { wallInZone } from "@/lib/schedule-time";

// The date + time picker of the approved look (composer-v2.1), ported. It only says WHEN in the user's own time zone;
// the server turns it into a UTC instant with the same function (src/lib/schedule-time.ts) and is the only authority.
const pad = (n: number) => String(n).padStart(2, "0");
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONFULL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const parseD = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
};
export const fmtD = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d: Date, n: number) => {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
};

export type When = { date: string; time: string };

const TIMES = ["09:00", "12:30", "14:00", "18:30"];

export function Picker({ value, zone, onChange, onDone }: { value: When; zone: string; onChange: (w: When) => void; onDone: () => void }) {
  const today = wallInZone(new Date(), zone).slice(0, 10);
  const start = parseD(value.date);
  const [view, setView] = useState({ y: start.getFullYear(), m: start.getMonth() });
  const first = new Date(view.y, view.m, 1);
  const startDow = (first.getDay() + 6) % 7; // weeks start on Monday
  const cells = Array.from({ length: 42 }, (_, i) => addDays(first, i - startDow));
  const move = (n: number) =>
    setView((v) => {
      let m = v.m + n;
      let y = v.y;
      if (m < 0) {
        m = 11;
        y -= 1;
      }
      if (m > 11) {
        m = 0;
        y += 1;
      }
      return { y, m };
    });

  return (
    <div className="picker" id="picker" role="dialog" aria-label="Pick a date and time">
      <div className="pk-head">
        <h4>{MONFULL[view.m]} {view.y}</h4>
        <div className="pk-nav">
          <button type="button" onClick={() => move(-1)} aria-label="Previous month"><Icon id="left" /></button>
          <button type="button" onClick={() => move(1)} aria-label="Next month"><Icon id="right" /></button>
        </div>
      </div>
      <div className="pk-grid" role="group" aria-label="Day">
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
          <span key={d} className="dow" aria-hidden="true">{d}</span>
        ))}
        {cells.map((d) => {
          const ds = fmtD(d);
          const past = ds < today;
          return (
            <button
              key={ds}
              type="button"
              className={`pk-day${d.getMonth() !== view.m ? " out" : ""}${ds === today ? " today" : ""}`}
              aria-pressed={ds === value.date}
              disabled={past}
              aria-label={`${DOW[d.getDay()]} ${d.getDate()} ${MONFULL[d.getMonth()]}`}
              onClick={() => onChange({ ...value, date: ds })}
            >
              {d.getDate()}
            </button>
          );
        })}
      </div>
      <div className="pk-time">
        <div className="row" role="group" aria-label="Time">
          {TIMES.map((t) => (
            <button key={t} type="button" className="chip-opt" aria-pressed={value.time === t} onClick={() => onChange({ ...value, time: t })}>{t}</button>
          ))}
          <input
            className="time-input"
            type="time"
            value={value.time}
            aria-label="Exact time"
            onChange={(e) => {
              if (e.target.value) onChange({ ...value, time: e.target.value });
            }}
          />
        </div>
        <div className="pk-foot">
          <span>Times are in {zone}.</span>
          <button type="button" className="btn btn-primary btn-xs" onClick={onDone}>Done</button>
        </div>
      </div>
    </div>
  );
}
