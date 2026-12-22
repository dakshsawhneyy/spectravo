"use client";

import { HOWTO_COOKIE, HOWTO_STEPS } from "@/lib/platform-status";

/** The "how this works" strip. Shown until it is dismissed (a cookie, read on the server so the page is drawn right the first time). */
export function HowTo({ onHide }: { onHide: () => void }) {
  return (
    <section className="howto" aria-labelledby="howtoH" data-testid="howto">
      <div className="howto-head">
        <h2 id="howtoH">How this works</h2>
        <button
          type="button"
          className="btn btn-ghost btn-xs"
          data-testid="howto-dismiss"
          onClick={() => {
            document.cookie = `${HOWTO_COOKIE}=1; path=/; max-age=31536000; samesite=lax`;
            onHide();
          }}
        >
          Got it, hide this
        </button>
      </div>
      <ol className="howto-steps">
        {HOWTO_STEPS.map((s, i) => (
          <li key={s.title}>
            <span className="n" aria-hidden="true">{i + 1}</span>
            <span><b>{s.title}.</b> {s.text}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
