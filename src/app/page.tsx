import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Face } from "@/components/sv/art";
import { Icon, PIcon } from "@/components/sv/icons";
import { SvShell, whoIs } from "@/components/sv/sv-shell";
import { configuredChannels } from "@/lib/alerts";
import { getCurrentUser, hasAnyUser } from "@/lib/auth";
import { getPool } from "@/lib/db";
import { lockedMessage } from "@/lib/login-messages";
import { emptyListWords, summarizePost } from "@/lib/post-list-view";
import { loadPostList } from "@/lib/post-view";
import { MAX_ATTEMPTS } from "@/lib/retry-policy";
import { SCHEDULE_MESSAGES, SCHEDULE_OK_CODES, messageFor, platformsFromParam, withPlatforms } from "@/lib/schedule-messages";
import { missedGraceSeconds } from "@/lib/schedule-policy";
import { artFor } from "@/components/sv/art";
import type { PlatformId } from "@/platforms/rules";
import { CONNECT_ERRORS } from "@/providers/bluesky";
import { safeReturnPath } from "@/lib/return-path";
import { getXMonthSpend, xSpendTile } from "@/lib/x-spend";
import { connectFirstMessage } from "@/lib/platform-name";
import { connectBlueskyAction, loginAction, setupAction } from "./actions";

export const dynamic = "force-dynamic";

// The home page. Signed out: the account form (plain, it is the one screen before the product). Signed in: the list of posts
// (one row per POST with a chip per tab, M4 S3b-safety N4), the Bluesky connection, the alert channels, and the way to the composer.

const MESSAGES: Record<string, string> = {
  bad_email: "Enter a valid email address (it is only used as your login name; nothing is ever sent to it).",
  weak_password: "Use a password of at least 10 characters.",
  already_set_up: "This Spectravo already has an account. Sign in instead.",
  bad_login: "That email and password do not match.",
  need_code: "Your password is right. This account also needs the 6-digit code from your authenticator app (or a recovery code): type it in the last box and sign in again.",
  bad_code: "That code did not work. Type the newest 6-digit code from your authenticator app, or one of your recovery codes.",
  no_connection: connectFirstMessage("bluesky"),
  not_discardable: "That post was scheduled or sent at some point, so it cannot be discarded. Cancel it instead.",
  ...SCHEDULE_MESSAGES,
  ...CONNECT_ERRORS,
};

const field =
  "w-full rounded-lg border border-input bg-background px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

function PlainNotice({ code, wait }: { code?: string; wait?: string }) {
  const known = code === "locked" ? lockedMessage(wait) : code ? messageFor(MESSAGES, code) : undefined;
  if (!code || !known) return null;
  return (
    <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">
      {known}
    </p>
  );
}

function Notice({ code, platforms = [] }: { code?: string; platforms?: PlatformId[] }) {
  if (!code) return null;
  if (code === "connected") return <p className="alert good" role="status">Bluesky connected.</p>;
  if (SCHEDULE_OK_CODES.has(code)) return <p className="alert good" role="status">{messageFor(MESSAGES, code)}</p>;
  const known = messageFor(MESSAGES, code);
  return (
    <p role="alert" className="alert bad">
      {known ? withPlatforms(known, platforms) : "Something went wrong. Nothing was posted."}
    </p>
  );
}

export default async function Home({ searchParams }: { searchParams: Promise<{ e?: string; c?: string; p?: string; pl?: string; next?: string; w?: string }> }) {
  const q = await searchParams;
  // "Connect first, then come back" (S-093): set when the composer sent the user here. Only the composer's own addresses count.
  const returnTo = safeReturnPath(q.next);
  const notice = q.e ?? q.c ?? q.p;
  const noticePlatforms = platformsFromParam(q.pl);

  const user = await getCurrentUser();
  if (!user) {
    const firstVisit = !(await hasAnyUser());
    return (
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-5 px-6 py-24">
        <h1 className="text-3xl font-semibold tracking-tight">Spectravo</h1>
        <PlainNotice code={q.e} wait={q.w} />
        {firstVisit ? (
          <form action={setupAction} className="flex flex-col gap-3">
            <p className="text-sm text-muted-foreground">
              First visit: create your account. It is the only one this Spectravo will have. The email is just your
              login name; nothing is ever sent to it.
            </p>
            <input name="email" aria-label="Email" type="email" required placeholder="you@example.com" autoComplete="username" className={field} />
            <input name="password" aria-label="Password" type="password" required minLength={10} placeholder="Password (10+ characters)" autoComplete="new-password" className={field} />
            <Button type="submit">Create account</Button>
          </form>
        ) : (
          <form action={loginAction} className="flex flex-col gap-3">
            <input name="email" aria-label="Email" type="email" required placeholder="Email" autoComplete="username" className={field} />
            <input name="password" aria-label="Password" type="password" required placeholder="Password" autoComplete="current-password" className={field} />
            <input name="code" aria-label="2FA code (only if you turned two-factor sign-in on)" inputMode="text" placeholder="2FA code (only if you turned it on)" autoComplete="one-time-code" className={field} />
            <Button type="submit">Sign in</Button>
          </form>
        )}
      </main>
    );
  }

  const pool = getPool();
  const conn = await pool.query(
    "select id, account_label, status from connections where workspace_id = $1 and platform = 'bluesky' order by created_at limit 1",
    [user.workspaceId],
  );
  const connection = conn.rows[0] as { id: string; account_label: string; status: string } | undefined;
  const listWords = emptyListWords(!connection ? "none" : connection.status === "active" ? "active" : "reconnect");
  const u = await pool.query("select display_name from users where id = $1 and workspace_id = $2", [user.userId, user.workspaceId]);
  const list = await loadPostList(user.workspaceId, 10);
  const graceMinutes = Math.round(missedGraceSeconds() / 60);
  const rows = list.map((item) => summarizePost(item, { graceMinutes, maxAttempts: MAX_ATTEMPTS }));
  const channels = configuredChannels();
  // M5b (B3): the X spend tile appears only once X is connected; it is an estimate from what each succeeded attempt stored, never a call to X.
  const hasX = ((await pool.query("select 1 from connections where workspace_id = $1 and platform = 'x' limit 1", [user.workspaceId])).rowCount ?? 0) > 0;
  const xTile = hasX ? xSpendTile(await getXMonthSpend(user.workspaceId)) : null;
  return (
    <SvShell active="posts" user={whoIs(user.email, (u.rows[0]?.display_name as string | null) ?? null)}>
      <section className="page-hero">
        <h1 className="mid">Your <em>posts.</em></h1>
        <div className="tc-acts">
          <Link className="btn btn-primary" href="/compose"><Icon id="pencil" />Write a post</Link>
        </div>
      </section>

      <Notice code={notice} platforms={noticePlatforms} />

      {returnTo ? (
        <p className={`alert ${connection && connection.status === "active" ? "good" : "plain"}`} role="status" data-testid="return-banner">
          {connection && connection.status === "active"
            ? "Bluesky is connected. "
            : "Connect Bluesky below. Your draft is saved, and when it works you come straight back to it. "}
          <Link className="link-btn" href={returnTo}>Back to your draft</Link>
        </p>
      ) : null}

      <div className="grid2" style={{ marginBottom: 40 }}>
        <section className="card pad stack-gap" id="connect" aria-labelledby="connH">
          <div className="conn-line">
            <span className="ptile"><PIcon id="bluesky" /></span>
            <div>
              <h2 className="sec" id="connH">Bluesky</h2>
              {connection && connection.status === "active" ? (
                <p className="sec-sub">Connected as <strong>@{connection.account_label}</strong></p>
              ) : connection ? (
                <p className="sec-sub">The saved login for <strong>@{connection.account_label}</strong> stopped working. Reconnect below.</p>
              ) : (
                <p className="sec-sub">Not connected yet.</p>
              )}
            </div>
          </div>
          {!connection || connection.status !== "active" ? (
            <form action={connectBlueskyAction} className="form-col">
              {returnTo ? <input type="hidden" name="next" value={returnTo} /> : null}
              <label className="sr-only" htmlFor="bsHandle">Bluesky handle</label>
              <input id="bsHandle" className="in" name="handle" required placeholder="Handle, e.g. you.bsky.social" autoComplete="off" />
              <label className="sr-only" htmlFor="bsPw">App password</label>
              <input id="bsPw" className="in" name="appPassword" type="password" required placeholder="App password (not your main password)" autoComplete="off" />
              <p className="note-line">
                Create one in Bluesky: Settings &gt; Privacy and security &gt; App passwords. Spectravo checks it right now
                and keeps only the login tokens, encrypted. The app password itself is not stored.
              </p>
              <div><button type="submit" className="btn btn-primary">Connect Bluesky</button></div>
            </form>
          ) : (
            <p className="note-line">Spectravo cannot post to X, LinkedIn or Threads yet. You can still write for them in the composer and copy the text.</p>
          )}
        </section>

        <section className="card pad stack-gap" aria-labelledby="alertH">
          <div className="conn-line">
            <span className="ptile"><Icon id="plug" /></span>
            <div>
              <h2 className="sec" id="alertH">Alerts</h2>
              <p className="sec-sub">{channels.length > 0 ? "You are told when a post goes live or something goes wrong." : "Nothing will tell you when a scheduled post goes out or fails."}</p>
            </div>
          </div>
          {channels.length > 0 ? (
            <p className="note-line">Alerts go out via <strong>{channels.join(" and ")}</strong>.</p>
          ) : (
            <p className="note-line">
              You can still see every post here. To get alerts, set <code>DISCORD_WEBHOOK_URL</code> or <code>NTFY_TOPIC</code> in <code>.env</code> and restart. See the README.
            </p>
          )}
        </section>
      </div>

      {xTile ? (
        <section className="card pad stack-gap" aria-labelledby="xSpendH" data-testid="x-spend-tile" style={{ marginBottom: 40 }}>
          <h2 className="sec" id="xSpendH">X spend</h2>
          <p className="sec-sub">{xTile.headline}</p>
          {xTile.notes.map((n) => (
            <p className="note-line" key={n}>{n}</p>
          ))}
        </section>
      ) : null}

      <section aria-labelledby="recentH">
        <div className="stack-gap" style={{ marginBottom: 18 }}>
          <h2 className="sec" id="recentH">Recent posts</h2>
          <p className="sec-sub">One row per post. Each platform has its own chip, so you can see where a post went and where it did not.</p>
        </div>
        {rows.length === 0 ? (
          <p className="empty" data-testid="empty-list">{listWords.lead} <Link className="link-btn" href="/compose">{listWords.link}</Link>{listWords.after}</p>
        ) : (
          <ul className="plist" data-testid="post-list">
            {rows.map((r) => (
              <li key={r.postId} className="prow" data-state={r.state} data-testid="post-row">
                <Face art={artFor(r.state)} size={52} className="face" />
                <div className="prow-main">
                  <div className="prow-top">
                    <Link href={r.href} className="prow-title">{r.title}</Link>
                    {r.when ? <span className="prow-when">{r.when}</span> : null}
                  </div>
                  <ul className="chips" aria-label="Platforms">
                    {r.chips.map((c) => (
                      <li key={c.key} className="tchip" data-state={c.state}>
                        {c.platform ? <PIcon id={c.platform} /> : null}
                        {c.text}
                      </li>
                    ))}
                  </ul>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </SvShell>
  );
}
