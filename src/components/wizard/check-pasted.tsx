"use client";

import { useState } from "react";
import { checkPastedNote, checkPasted, type PasteResult } from "@/wizard/wizard-model";

/** "Check what I pasted": reads the two key boxes of the form on this page (by id), in the browser. Nothing is sent anywhere, nothing is saved; the secret is never put in a message. */
export function CheckPasted({ name, idBox, secretBox }: { name: string; idBox: string; secretBox: string }) {
  const [result, setResult] = useState<PasteResult | null>(null);
  const value = (id: string) => (document.getElementById(id) as HTMLInputElement | null)?.value ?? "";
  return (
    <div className="stack-gap">
      <button type="button" className="btn btn-ghost" onClick={() => setResult(checkPasted(name, { clientId: value(idBox), clientSecret: value(secretBox) }))}>
        Check what I pasted
      </button>
      <p className="note-line">{checkPastedNote(name)}</p>
      {result ? (
        <ul className="note-line" role="status" aria-live="polite">
          {result.lines.map((l) => (
            <li key={`${l.field}-${l.text}`}>{l.ok ? "✓" : "✗"} {l.text}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
