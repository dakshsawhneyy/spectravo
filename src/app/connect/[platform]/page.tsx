import { notFound, redirect } from "next/navigation";
import { headers } from "next/headers";
import { SvShell, whoIs } from "@/components/sv/sv-shell";
import { getCurrentUser } from "@/lib/auth";
import { getPool } from "@/lib/db";
import { platformName } from "@/lib/platform-name";
import { getAppSummary, isOAuthPlatform } from "@/lib/platform-apps";
import { CONNECT_OK_CODES, connectMessage } from "@/lib/oauth/messages";
import { SSH_TUNNEL_LINES, checkConnectAllowed, openAtLink, redirectUriFor } from "@/lib/oauth/origin";
import { getProvider } from "@/providers";
import { WizardSteps, ChecklistView } from "@/components/wizard/wizard-steps";
import { CheckPasted } from "@/components/wizard/check-pasted";
import { X_WIZARD } from "@/wizard/x.steps";
import { notReadyNote, xChecklist } from "@/wizard/wizard-model";
import { acknowledgeCallbackAction, saveAppKeysAction, startOAuthAction } from "../actions";

export const dynamic = "force-dynamic";

// /connect/<x|linkedin> (M5, slice A1): the plain engine screen: paste the app's keys, see the callback address, press Connect, see the
// answer. The guided step-by-step wizards with the platform's own screenshots are A4 (LinkedIn) and B2 (X); this page is what they stand on.
// It shows no secret: the Client Secret box is write-only and the page only ever says "saved".
export default async function ConnectPage({ params, searchParams }: { params: Promise<{ platform: string }>; searchParams: Promise<{ e?: string; done?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const { platform } = await params;
  if (!isOAuthPlatform(platform)) notFound();
  const { e, done } = await searchParams;
  const name = platformName(platform);

  const h = await headers();
  const host = h.get("host");
  const pageOrigin = host ? `${h.get("x-forwarded-proto") === "https" ? "https" : "http"}://${host}` : null;
  const guard = checkConnectAllowed({ appBaseUrl: process.env.APP_BASE_URL, pageOrigin });
  const callback = guard.ok ? redirectUriFor(guard.base, platform) : null;

  const pool = getPool();
  const u = await pool.query("select display_name from users where id = $1 and workspace_id = $2", [user.userId, user.workspaceId]);
  const conn = await pool.query("select account_label, status, scopes, last_check from connections where workspace_id = $1 and platform = $2 order by created_at limit 1", [user.workspaceId, platform]);
  const connection = conn.rows[0] as { account_label: string; status: string; scopes: string | null; last_check: { creditsUsd?: number | null; creditsCheckedAt?: string | null; error?: string | null } | null } | undefined;
  const app = await getAppSummary(user.workspaceId, platform);
  const available = Boolean(getProvider(platform)?.oauth);
  const callbackChanged = Boolean(app && callback && app.redirectUri !== callback);

  const notice = connectMessage(e, platform);
  const block = guard.ok ? null : guard.block;
  const canPressConnect = guard.ok && available && Boolean(app) && !callbackChanged;

  const isX = platform === "x";
  // The same two blocks serve both layouts: inside the wizard's steps (X) and in the two plain cards (everything else, unchanged).
  const keysBlock = (
    <>
      <form action={saveAppKeysAction} className="form-col">
        <input type="hidden" name="platform" value={platform} />
        <label className="sr-only" htmlFor="cid">Client ID</label>
        <input id="cid" className="in" name="clientId" required placeholder="Client ID" autoComplete="off" defaultValue={app?.clientId ?? ""} />
        <label className="sr-only" htmlFor="csec">Client Secret</label>
        <input id="csec" className="in" name="clientSecret" type="password" required placeholder={app ? "Client Secret (saved; paste a new one to replace it)" : "Client Secret"} autoComplete="off" />
        <div><button type="submit" className="btn btn-primary">{app ? "Replace keys" : "Save keys"}</button></div>
      </form>
      {isX ? <CheckPasted name={name} idBox="cid" secretBox="csec" /> : null}
      {/* after "Save keys" the notice above already says this; the note stays for every other visit (S-135 F8: it was shown twice) */}
      {app && e !== "keys_saved" ? <p className="note-line">Saved. The secret is stored encrypted and is never shown again.</p> : null}
      {callbackChanged ? (
        <form action={acknowledgeCallbackAction} className="form-col">
          <input type="hidden" name="platform" value={platform} />
          <p className="alert bad" role="alert">{connectMessage("callback_changed", platform)}</p>
          <div><button type="submit" className="btn btn-ghost">I updated it in {name}</button></div>
        </form>
      ) : null}
    </>
  );
  const connectBlock = (
    <>
      {connection ? (
        <p className="sec-sub">{connection.status === "active" ? "Connected as" : "The saved login stopped working for"} <strong>@{connection.account_label}</strong></p>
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
  const openStep = connection ? 11 : app ? 10 : 1;
  const checklist = (
    <ChecklistView
      items={xChecklist({ connected: Boolean(connection), status: connection?.status ?? null, scopes: connection?.scopes ?? null, accountLabel: connection?.account_label ?? null, lastCheck: connection?.last_check ?? null })}
    />
  );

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

      {isX && !available ? (
        // S-151 F10: no X provider in this version, so Connect cannot work: the steps (which include buying credits) stay folded behind a warning
        <section className="card pad stack-gap" aria-label="Connecting X is not ready">
          <p className="alert plain" role="status">{notReadyNote(name)}</p>
          <details>
            <summary>Show the steps anyway (preview)</summary>
            <WizardSteps def={X_WIZARD} name={name} callback={callback} openStep={0} slots={{ paste: keysBlock, connect: connectBlock, checklist }} />
          </details>
        </section>
      ) : isX ? (
        <WizardSteps def={X_WIZARD} name={name} callback={callback} openStep={openStep} slots={{ paste: keysBlock, connect: connectBlock, checklist }} />
      ) : (
        <>
          <section className="card pad stack-gap" aria-labelledby="appH">
            <h2 className="sec" id="appH">1. Your {name} app</h2>
            {callback ? (
              <>
                <label className="note-line" htmlFor="cb">The address {name} must send you back to (copy it into your app&apos;s settings exactly):</label>
                <input id="cb" className="in" readOnly value={callback} />
              </>
            ) : null}
            {keysBlock}
          </section>

          <section className="card pad stack-gap" aria-labelledby="connH">
            <h2 className="sec" id="connH">2. {connection ? "Reconnect" : "Connect"}</h2>
            {connectBlock}
          </section>
        </>
      )}
    </SvShell>
  );
}
