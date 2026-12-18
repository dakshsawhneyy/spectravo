"use client";

import { useRef, useState } from "react";
import { copyAndSay } from "@/lib/clipboard";

/** A box with a value in it and a Copy button that says "Copied" only when the browser really copied (src/lib/clipboard.ts, S-128 F4). Generic: the wizard uses it for the callback address; LinkedIn's can use it too. */
export function CopyValue({ value, label }: { value: string; label: string }) {
  const box = useRef<HTMLInputElement>(null);
  const [said, setSaid] = useState("");
  return (
    <div className="form-col">
      <label className="note-line" htmlFor={`copy-${label}`}>{label}</label>
      <input id={`copy-${label}`} ref={box} className="in" readOnly value={value} />
      <div>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={async () => setSaid(await copyAndSay(value, "Copied.", () => { box.current?.select(); return Boolean(box.current); }))}
        >
          Copy
        </button>
        <span className="note-line" role="status" aria-live="polite"> {said}</span>
      </div>
    </div>
  );
}
