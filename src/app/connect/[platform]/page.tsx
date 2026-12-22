import { notFound, redirect } from "next/navigation";
import { headers } from "next/headers";
import { SvShell, whoIs } from "@/components/sv/sv-shell";
import { getCurrentUser } from "@/lib/auth";
import { getPool } from "@/lib/db";
import { platformName } from "@/lib/platform-name";
import { getAppSummary, isOAuthPlatform } from "@/lib/platform-apps";
import { CONNECT_OK_CODES, connectMessage } from "@/lib/oauth/messages";
import { SSH_TUNNEL_LINES, checkConnectAllowed, openAtLink, redirectUriFor } from "@/lib/oauth/origin";
import { endsInText, loginCountdown } from "@/lib/connections-countdown";
import { isValidTimeZone } from "@/lib/schedule-time";
import { getProvider } from "@/providers";
import { WizardSteps, ChecklistView } from "@/components/wizard/wizard-steps";
import { CheckPasted } from "@/components/wizard/check-pasted";
import { RESTART_HELP, oldAddressBox } from "@/wizard/address-note";
import { LINKEDIN_WIZARD } from "@/wizard/linkedin.steps";
import { X_WIZARD } from "@/wizard/x.steps";
import { keyMixText, linkedinChecklist, notReadyNote, savedIdHint, xChecklist } from "@/wizard/wizard-model";
import { acknowledgeCallbackAction, saveAppKeysAction, startOAuthAction } from "../actions";

export const dynamic = "force-dynamic";

// /connect/<x|linkedin>: the guided wizard (M5; X = B2, LinkedIn = A4): numbered steps with the platform's own clicks, the callback address with a Copy button,
// the keys form with "Check what I pasted", the Connect button, and the "what was checked" list. The page shows no secret: the Client Secret box is
// write-only and the page only ever says "saved". Every guard is computed here from APP_BASE_URL and the page's own origin (src/lib/oauth/origin.ts).
export default async function ConnectPage({ params, searchParams }: { params: Promise<{ platform: string }>; searchParams: Promise<{ e?: string; done?: string; why?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const { platform } = await params;
  if (!isOAuthPlatform(platform)) notFound();
  const { e, done, why } = await searchParams;
  const name = platformName(platform);

  const h = await headers();
  const host = h.get("host");
  const pageOrigin = host ? `${h.get("x-forwarded-proto") === "https" ? "https" : "http"}://${host}` : null;
  const guard = checkConnectAllowed({ appBaseUrl: process.env.APP_BASE_URL, pageOrigin });
  const callback = guard.ok ? redirectUriFor(guard.base, platform) : null;

  const pool = getPool();
  const u = await pool.query("select display_name, timezone from users where id = $1 and workspace_id = $2", [user.userId, user.workspaceId]);
  const storedZone = (u.rows[0]?.timezone as string | null) ?? "UTC";
  const timeZone = isValidTimeZone(storedZone) ? storedZone : "UTC";
  const conn = await pool.query("select account_label, status, scopes, last_check, hard_expires_at from connections where workspace_id = $1 and platform = $2 order by created_at limit 1", [user.workspaceId, platform]);
  const connection = conn.rows[0] as
    | { account_label: string; status: string; scopes: string | null; last_check: { creditsUsd?: number | null; creditsCheckedAt?: string | null; error?: string | null } | null; hard_expires_at: Date | null }
    | undefined;
  const app = await getAppSummary(user.workspaceId, platform);
  const available = Boolean(getProvider(platform)?.oauth);
  const callbackChanged = Boolean(app && callback && app.redirectUri !== callback);

  // S-169 L3: a doubled or swapped paste says WHY (only the two known words are ever read from the address; anything else is ignored)
  const notice = (e === "bad_keys" ? keyMixText(why) : null) ?? connectMessage(e, platform);
  const block = guard.ok ? null : guard.block;
  // "restart Spectravo" is said by the two APP_BASE_URL messages (src/lib/oauth/messages.ts); the command goes under them (S-169 L5)
  const needsRestartHelp = block?.code === "no_base_url" || block?.code === "bad_base_url" || e === "no_base_url" || e === "bad_base_url";
  const canPressConnect = guard.ok && available && Boolean(app) && !callbackChanged;

  const isX = platform === "x";
  const def = isX ? X_WIZARD : LINKEDIN_WIZARD;
  const callbackStep = def.steps.find((s) => s.copy === "callback")?.n ?? null;
  const connectStep = def.steps.find((s) => s.connect)?.n ?? def.steps.length;
  const addressBox = oldAddressBox(process.env.APP_BASE_URL, name);
  // A name from the platform is shown as text (React escapes it); LinkedIn names have no "@", X handles do.
  const who = connection ? (isX ? `@${connection.account_label}` : connection.account_label) : null;
  const countdown = connection && !isX ? loginCountdown({ status: connection.status, hardExpiresAt: connection.hard_expires_at ? new Date(connection.hard_expires_at) : null, now: new Date(), timeZone }) : null;

  // The same blocks go into the wizard's steps for both platforms.
  const keysBlock = (
    <>
      <form action={saveAppKeysAction} className="form-col">
        <input type="hidden" name="platform" value={platform} />
        <label className="sr-only" htmlFor="cid">Client ID</label>
        <input id="cid" className="in" name="clientId" required placeholder={app ? `Client ID (saved: ${savedIdHint(app.clientId)}; paste it again to replace it)` : "Client ID"} autoComplete="off" />
        <label className="sr-only" htmlFor="csec">Client Secret</label>
        <input id="csec" className="in" name="clientSecret" type="password" required placeholder={app ? "Client Secret (saved; paste a new one to replace it)" : "Client Secret"} autoComplete="off" />
        <div><button type="submit" className="btn btn-primary">{app ? "Replace keys" : "Save keys"}</button></div>
      </form>
      <CheckPasted name={name} idBox="cid" secretBox="csec" />
      {/* after "Save keys" the notice above already says this; the note stays for every other visit (S-135 F8: it was shown twice) */}
      {app && e !== "keys_saved" ? <p className="note-line">Saved. The secret is stored encrypted and is never shown again.</p> : null}
      {callbackChanged ? (
        <form action={acknowledgeCallbackAction} className="form-col">
          <input type="hidden" name="platform" value={platform} />
          <p className="alert bad" role="alert" data-testid="callback-changed">{connectMessage("callback_changed", platform)}{callbackStep ? ` The address goes in step ${callbackStep} below.` : ""}</p>
          <div><button type="submit" className="btn btn-ghost">I updated it in {name}</button></div>
        </form>
      ) : null}
    </>
  );
  const connectBlock = (
    <>
      {connection ? (
        <p className="sec-sub">
          {connection.status === "active" ? "Connected as" : "The saved login stopped working for"} <strong>{who}</strong>
          {countdown && (countdown.kind === "ok" || countdown.kind === "amber" || countdown.kind === "red") ? <> {endsInText(countdown, timeZone)}.</> : null}
        </p>
      ) : (
        <p className="sec-sub">Not connected yet.</p>
      )}
      <form action={startOAuthAction}>
        <input type="hidden" name="platform" value={platform} />
        <button type="submit" className="btn btn-primary" disabled={!canPressConnect}>{connection ? `Reconnect ${name}` : `Connect ${name}`}</button>
      </form>
    </>
  );
  // Which step to open first: where the person is (no keys yet -> 1; keys saved -> Connect; connected -> the checklist).
  const openStep = connection ? def.steps.length : app ? connectStep : 1;
  const checklist = (
    <ChecklistView
      items={
        isX
          ? xChecklist({ connected: Boolean(connection), status: connection?.status ?? null, scopes: connection?.scopes ?? null, accountLabel: connection?.account_label ?? null, lastCheck: connection?.last_check ?? null })
          : linkedinChecklist({ connected: Boolean(connection), status: connection?.status ?? null, scopes: connection?.scopes ?? null, accountLabel: connection?.account_label ?? null, hardExpiresAt: connection?.hard_expires_at ? new Date(connection.hard_expires_at) : null, timeZone })
      }
    />
  );
  const wizard = <WizardSteps def={def} name={name} callback={callback} openStep={openStep} slots={{ paste: keysBlock, connect: connectBlock, checklist }} />;

  return (
    <SvShell active="posts" user={whoIs(user.email, (u.rows[0]?.display_name as string | null) ?? null)}>
      <section className="page-hero">
        <h1 className="mid">Connect <em>{name}.</em></h1>
        <p className="lede">Spectravo posts with your own {name} developer app. Your keys are saved encrypted in your own database.</p>
      </section>

      {done === "1" ? <p className="alert good" role="status">{name} is connected.</p> : null}
      {notice ? (
        <p className={`alert ${e && CONNECT_OK_CODES.has(e) ? "good" : "bad"}`} role={e && CONNECT_OK_CODES.has(e) ? "status" : "alert"}>{notice}</p>
      ) : null}
      {!available ? <p className="alert plain" role="status">{connectMessage("unavailable", platform)}</p> : null}

      {block ? (
        <section className="card pad stack-gap" aria-label="Connect is blocked">
          <p className="alert bad" role="alert">{connectMessage(block.code, platform)}</p>
          {block.code === "origin_mismatch" ? (
            <p className="note-line">
              You opened Spectravo at <code>{block.pageOrigin ?? "an unknown address"}</code>, but {name} must call back to <code>{block.appOrigin}</code>.{" "}
              <a className="link-btn" href={openAtLink(new URL(block.appOrigin), platform)}>Open this page at {new URL(block.appOrigin).host}</a>, then sign in once more.
            </p>
          ) : null}
          {block.code === "non_loopback" ? (
            <ol className="note-line">
              {SSH_TUNNEL_LINES.map((l) => (
                <li key={l}><code>{l}</code></li>
              ))}
            </ol>
          ) : null}
        </section>
      ) : null}

      {needsRestartHelp ? <p className="note-line" data-testid="restart-help">{RESTART_HELP}</p> : null}

      {addressBox ? (
        <section className="card pad stack-gap" aria-label="The address Spectravo uses" data-testid="old-address-box">
          <p className="alert plain" role="status"><strong>{addressBox.title}.</strong> {addressBox.why}</p>
          <ol className="note-line">
            {addressBox.lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ol>
        </section>
      ) : null}

      {isX && !available ? (
        // S-151 F10: no X provider in this version, so Connect cannot work: the steps (which include buying credits) stay folded behind a warning
        <section className="card pad stack-gap" aria-label="Connecting X is not ready">
          <p className="alert plain" role="status">{notReadyNote(name)}</p>
          <details>
            <summary>Show the steps anyway (preview)</summary>
            <WizardSteps def={X_WIZARD} name={name} callback={callback} openStep={0} slots={{ paste: keysBlock, connect: connectBlock, checklist }} />
          </details>
        </section>
      ) : (
        wizard
      )}
    </SvShell>
  );
}
