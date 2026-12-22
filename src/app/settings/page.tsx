import Link from "next/link";
import { redirect } from "next/navigation";
import { saveTimezoneAction } from "@/app/settings-actions";
import { Icon, PIcon } from "@/components/sv/icons";
import { SvShell, whoIs } from "@/components/sv/sv-shell";
import { configuredChannels } from "@/lib/alerts";
import { getCurrentUser } from "@/lib/auth";
import { getPool } from "@/lib/db";
import { isOAuthPlatform } from "@/lib/platform-apps";
import { CONNECTABLE_NOW } from "@/lib/platform-status";
import { isValidTimeZone } from "@/lib/schedule-time";
import { getProvider } from "@/providers";
import { SETTINGS_NOTICES, accountRows, alertWords, currentZoneName, timeZoneChoices, type ConnectionRow } from "@/lib/settings-view";

export const dynamic = "force-dynamic";

// /settings (M6, S-146): only what is needed. Time zone, the alert channel, the connected accounts. Nothing else: the export's entry points
// are wired in by the integration card, not on this page.
// The alert channel is READ here, not written: its address and topic are secrets and live in .env (work/builder/m3-design.md, section 6).
export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ c?: string; e?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const q = await searchParams;
  const notice = SETTINGS_NOTICES[q.c ?? q.e ?? ""] ?? null;

  const pool = getPool();
  const u = await pool.query("select display_name, timezone from users where id = $1 and workspace_id = $2", [user.userId, user.workspaceId]);
  const stored = (u.rows[0]?.timezone as string | undefined) ?? "UTC";
  const timeZone = isValidTimeZone(stored) ? stored : "UTC";
  // Explicit columns on purpose: the token columns of this table are never selected by any screen.
  const c = await pool.query(
    "select platform, account_label, status, status_reason, hard_expires_at from connections where workspace_id = $1 order by platform, created_at",
    [user.workspaceId],
  );
  // How many posts wait paused for each platform's login (M5a A3 pauses them when a login ends). One login per platform, so a count per platform is a count per login.
  const pausedRows = await pool.query(
    "select c.platform, count(*)::int as n from post_variants v join connections c on c.id = v.connection_id and c.workspace_id = v.workspace_id where v.workspace_id = $1 and v.status = 'paused' group by c.platform",
    [user.workspaceId],
  );
  const pausedBy = new Map<string, number>(pausedRows.rows.map((x) => [x.platform as string, Number(x.n)]));
  const connections: ConnectionRow[] = c.rows.map((x) => ({
    platform: x.platform as string,
    accountLabel: x.account_label as string,
    status: x.status as string,
    statusReason: (x.status_reason as string | null) ?? null,
    hardExpiresAt: x.hard_expires_at ? new Date(x.hard_expires_at) : null,
    pausedPosts: pausedBy.get(x.platform as string) ?? 0,
  }));
  // A platform with a connect wizard that works in this version can be connected from here (the composer's own switch is a separate thing).
  const accounts = accountRows(connections, timeZone, { canConnect: (p) => CONNECTABLE_NOW[p] || (isOAuthPlatform(p) && Boolean(getProvider(p)?.oauth)) });
  const alerts = alertWords(configuredChannels(), { discord: Boolean(process.env.DISCORD_WEBHOOK_URL?.trim()), ntfy: Boolean(process.env.NTFY_TOPIC?.trim()) });
  const zones = timeZoneChoices(timeZone);

  return (
    <SvShell active="settings" user={whoIs(user.email, (u.rows[0]?.display_name as string | null) ?? null)}>
      <section className="page-hero">
        <h1 className="mid"><em>Settings.</em></h1>
        <p className="lede">Only what Spectravo needs: your time zone, where alerts go, and which accounts are connected. Two-factor sign-in and &quot;sign out everywhere&quot; are on the <Link className="link-btn" href="/security" data-testid="to-security-link">Security</Link> page.</p>
      </section>

      {notice ? (
        <p className={`alert ${notice.good ? "good" : "bad"}`} role={notice.good ? "status" : "alert"} data-testid="settings-notice">{notice.text}</p>
      ) : null}

      <section className="card pad stack-gap st-block" aria-labelledby="tzH" data-testid="settings-timezone">
        <div className="conn-line">
          <span className="ptile"><Icon id="clock" /></span>
          <div>
            <h2 className="sec" id="tzH">Time zone</h2>
            <p className="sec-sub">Your clock for the Week screen. The composer uses your browser&apos;s clock, and falls back to this one when the browser does not say.</p>
          </div>
        </div>
        <form action={saveTimezoneAction} className="st-form">
          <label>
            Time zone
            <select name="timezone" defaultValue={currentZoneName(timeZone)} className="st-select" aria-describedby="tzNote">
              {zones.map((z) => (
                <option key={z} value={z}>{z}</option>
              ))}
            </select>
          </label>
          <p className="note-line" id="tzNote">Posts you already scheduled keep the time zone they were scheduled in.</p>
          <div><button type="submit" className="btn btn-primary">Save time zone</button></div>
        </form>
      </section>

      <section className="card pad stack-gap st-block" aria-labelledby="alertsH" data-testid="settings-alerts">
        <div className="conn-line">
          <span className="ptile"><Icon id="plug" /></span>
          <div>
            <h2 className="sec" id="alertsH">Alerts</h2>
            <p className="sec-sub">{alerts.headline}</p>
          </div>
        </div>
        {alerts.lines.map((l) => (
          <p key={l} className="note-line">{l}</p>
        ))}
      </section>

      <section className="card pad stack-gap st-block" aria-labelledby="accH" data-testid="settings-accounts">
        <div className="conn-line">
          <span className="ptile"><Icon id="globe" /></span>
          <div>
            <h2 className="sec" id="accH">Connected accounts</h2>
            <p className="sec-sub">Where Spectravo can send your posts. Only the account name is shown; the saved login is kept encrypted and never displayed.</p>
          </div>
        </div>
        <ul className="acc-list">
          {accounts.map((a) => (
            <li key={a.key} className="acc-row" data-kind={a.kind} data-testid="account-row">
              <span className="ptile"><PIcon id={a.platform} /></span>
              <div className="acc-main">
                <span className="acc-name">{a.name}</span>
                <span className="acc-line" data-testid="account-line"><strong>{a.headline}.</strong>{a.line ? ` ${a.line}` : ""}</span>
                {a.link ? <span><Link className="link-btn" href={a.link.href}>{a.link.text}</Link></span> : null}
              </div>
            </li>
          ))}
        </ul>
      </section>
    </SvShell>
  );
}
