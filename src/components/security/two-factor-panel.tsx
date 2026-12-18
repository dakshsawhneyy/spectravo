"use client";

import { useState } from "react";
import { useFormStatus } from "react-dom";
import { cancelTwoFactorSetupAction, confirmTwoFactorAction, disableTwoFactorAction, startTwoFactorAction } from "@/app/security-actions";
import { groupSecret, type PanelState } from "@/lib/security-panel";

// The two-factor panel on /security (S-136 step 7). The page draws the first state from the server; every button is a Server Action and
// its answer replaces the state, so the recovery codes are shown ONCE and never travel in an address or sit in the page afterwards.
// No QR code (that would need a library): the secret is shown to type into the authenticator app, and the address opens apps that accept it.

function Submit({ children, className = "btn btn-primary" }: { children: React.ReactNode; className?: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className={className} disabled={pending}>
      {children}
    </button>
  );
}

export function TwoFactorPanel({ initial }: { initial: PanelState }) {
  const [s, setS] = useState<PanelState>(initial);
  const run = (act: (prev: PanelState, form: FormData) => Promise<PanelState>) => async (form: FormData) => setS(await act(s, form));

  return (
    <section className="card pad stack-gap" aria-labelledby="tfaH" data-testid="two-factor-panel">
      <h2 className="sec" id="tfaH">Two-factor sign-in</h2>
      {s.message ? (
        <p className={`alert ${s.ok ? "good" : "bad"}`} role={s.ok ? "status" : "alert"}>{s.message}</p>
      ) : null}

      {s.recoveryCodes ? (
        <div className="stack-gap" data-testid="recovery-codes">
          <p className="alert plain" role="status">
            <strong>Two-factor sign-in is on.</strong> Save these recovery codes now. Each works once if you lose your phone, and they are shown only this one time.
          </p>
          <ul className="note-line" style={{ columnCount: 2, fontFamily: "var(--font-geist-mono), monospace", listStyle: "none", padding: 0 }}>
            {s.recoveryCodes.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {s.state === "off" ? (
        <>
          <p className="sec-sub">Off. Signing in needs only your password. Turn it on to also ask for a 6-digit code from an authenticator app (1Password, Authy, Google Authenticator and others).</p>
          <form action={run(startTwoFactorAction)}>
            <Submit>Turn on two-factor sign-in</Submit>
          </form>
        </>
      ) : null}

      {s.state === "pending" && s.secret ? (
        <>
          <p className="sec-sub">1. In your authenticator app add an account by <strong>entering a setup key</strong> and type this key (spaces do not matter):</p>
          <p className="note-line" data-testid="totp-secret" style={{ fontFamily: "var(--font-geist-mono), monospace", fontSize: 18, letterSpacing: "0.05em" }}>{groupSecret(s.secret)}</p>
          {s.uri ? <p className="note-line"><a className="link-btn" href={s.uri}>Open it in an app on this device</a></p> : null}
          <p className="sec-sub">2. Type your password and the 6-digit code the app now shows:</p>
          <form action={run(confirmTwoFactorAction)} className="form-col">
            <label className="sr-only" htmlFor="tfaPw">Your password</label>
            <input id="tfaPw" className="in" name="password" type="password" required autoComplete="current-password" placeholder="Your password" />
            <label className="sr-only" htmlFor="tfaCode">Code from the app</label>
            <input id="tfaCode" className="in" name="code" inputMode="numeric" required autoComplete="one-time-code" placeholder="6-digit code" />
            <div><Submit>Turn it on</Submit></div>
          </form>
          <form action={run(cancelTwoFactorSetupAction)}>
            <Submit className="link-btn">Cancel setup</Submit>
          </form>
        </>
      ) : null}

      {s.state === "on" ? (
        <>
          <p className="sec-sub">On. Signing in asks for your password and a code.{typeof s.unused === "number" ? ` Recovery codes left: ${s.unused}.` : ""}</p>
          <details>
            <summary className="link-btn">Turn it off</summary>
            <form action={run(disableTwoFactorAction)} className="form-col" style={{ marginTop: 12 }}>
              <label className="sr-only" htmlFor="tfaOffPw">Your password</label>
              <input id="tfaOffPw" className="in" name="password" type="password" required autoComplete="current-password" placeholder="Your password" />
              <label className="sr-only" htmlFor="tfaOffCode">Code from the app or a recovery code</label>
              <input id="tfaOffCode" className="in" name="code" required autoComplete="one-time-code" placeholder="Code from the app, or a recovery code" />
              <div><Submit>Turn off two-factor sign-in</Submit></div>
            </form>
          </details>
        </>
      ) : null}
    </section>
  );
}
