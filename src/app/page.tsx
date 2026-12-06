import Link from "next/link";
import { Button } from "@/components/ui/button";
import { ScheduleFields } from "@/components/schedule-fields";
import { configuredChannels } from "@/lib/alerts";
import { getCurrentUser, hasAnyUser } from "@/lib/auth";
import { getPool } from "@/lib/db";
import { MAX_ATTEMPTS } from "@/lib/retry-policy";
import { SCHEDULE_MESSAGES, SCHEDULE_OK_CODES, messageFor, platformsFromParam, withPlatforms } from "@/lib/schedule-messages";
import { missedGraceSeconds } from "@/lib/schedule-policy";
import { describeVariant } from "@/lib/status";
import type { PlatformId } from "@/platforms/rules";
import { CONNECT_ERRORS } from "@/providers/bluesky";
import {
  connectBlueskyAction,
  loginAction,
  logoutAction,
  postNowAction,
  scheduleAction,
  setupAction,
} from "./actions";

export const dynamic = "force-dynamic";

// M2: the thinnest possible UI that proves the pipe. No composer polish (that is M4).
// M3 adds: schedule a post for a date/time in your time zone, and see scheduled / retrying /
// cancelled / missed posts and whether alerts are set up.

const MESSAGES: Record<string, string> = {
  bad_email: "Enter a valid email address (it is only used as your login name; nothing is ever sent to it).",
  weak_password: "Use a password of at least 10 characters.",
  already_set_up: "This Spectravo already has an account. Sign in instead.",
  bad_login: "That email and password do not match.",
  no_connection: "Connect Bluesky first.",
  ...SCHEDULE_MESSAGES,
  ...CONNECT_ERRORS,
};

const field =
  "w-full rounded-lg border border-input bg-background px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

function Notice({ code, platforms = [] }: { code?: string; platforms?: PlatformId[] }) {
  if (!code) return null;
  if (code === "connected") return <p className="rounded-lg bg-muted px-3 py-2 text-sm">Bluesky connected.</p>;
  if (SCHEDULE_OK_CODES.has(code)) return <p className="rounded-lg bg-muted px-3 py-2 text-sm">{messageFor(MESSAGES, code)}</p>;
  const known = messageFor(MESSAGES, code);
  return (
    <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">
      {known ? withPlatforms(known, platforms) : "Something went wrong. Nothing was posted."}
    </p>
  );
}

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{ e?: string; c?: string; p?: string; pl?: string }>;
}) {
  const q = await searchParams;
  const notice = q.e ?? q.c ?? q.p;
  const noticePlatforms = platformsFromParam(q.pl);

  const user = await getCurrentUser();
  if (!user) {
    const firstVisit = !(await hasAnyUser());
    return (
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-5 px-6 py-24">
        <h1 className="text-3xl font-semibold tracking-tight">Spectravo</h1>
        <Notice code={q.e} />
        {firstVisit ? (
          <form action={setupAction} className="flex flex-col gap-3">
            <p className="text-sm text-muted-foreground">
              First visit: create your account. It is the only one this Spectravo will have. The email is just your
              login name; nothing is ever sent to it.
            </p>
            <input name="email" type="email" required placeholder="you@example.com" autoComplete="username" className={field} />
            <input name="password" type="password" required minLength={10} placeholder="Password (10+ characters)" autoComplete="new-password" className={field} />
            <Button type="submit">Create account</Button>
          </form>
        ) : (
          <form action={loginAction} className="flex flex-col gap-3">
            <input name="email" type="email" required placeholder="Email" autoComplete="username" className={field} />
            <input name="password" type="password" required placeholder="Password" autoComplete="current-password" className={field} />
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

  const recent = await pool.query(
    `select p.id as post_id, p.body, p.created_at,
            v.status, v.external_url, v.scheduled_at, v.scheduled_timezone, v.retry_at,
            a.status as attempt_status, a.error_message, a.n as attempt_count
       from posts p
       join post_variants v on v.workspace_id = p.workspace_id and v.post_id = p.id
       left join lateral (
         select status, error_message, attempt_number as n from publish_attempts
          where post_variant_id = v.id order by attempt_number desc limit 1
       ) a on true
      where p.workspace_id = $1
        -- Interim until slice S3b-safety (N4, grouped per-post list): show only the tabs that are on the
        -- calendar (connected AND included), so copy-only / left-out tabs do not appear as extra "draft" rows.
        and v.connection_id is not null and v.included
      order by p.created_at desc
      limit 10`,
    [user.workspaceId],
  );
  const tz = await pool.query("select timezone from users where id = $1 and workspace_id = $2", [user.userId, user.workspaceId]);
  const defaultTimeZone = (tz.rows[0]?.timezone as string | undefined) ?? "UTC";
  const channels = configuredChannels();
  const graceMinutes = Math.round(missedGraceSeconds() / 60);

  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-8 px-6 py-16">
      <header className="flex items-center justify-between">
        <h1 className="text-3xl font-semibold tracking-tight">Spectravo</h1>
        <form action={logoutAction}>
          <Button type="submit" variant="ghost" size="sm">
            Sign out ({user.email})
          </Button>
        </form>
      </header>

      <Notice code={notice} platforms={noticePlatforms} />

      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-medium">Bluesky</h2>
        {connection && connection.status === "active" ? (
          <p>
            Connected as <strong>@{connection.account_label}</strong>
          </p>
        ) : null}
        {connection && connection.status !== "active" ? (
          <p className="text-sm">
            The saved login for <strong>@{connection.account_label}</strong> stopped working. Reconnect below.
          </p>
        ) : null}
        {!connection || connection.status !== "active" ? (
          <form action={connectBlueskyAction} className="flex flex-col gap-3">
            <input name="handle" required placeholder="Handle, e.g. you.bsky.social" autoComplete="off" className={field} />
            <input name="appPassword" type="password" required placeholder="App password (not your main password)" autoComplete="off" className={field} />
            <p className="text-xs text-muted-foreground">
              Create one in Bluesky: Settings &gt; Privacy and security &gt; App passwords. Spectravo checks it right now
              and keeps only the login tokens, encrypted. The app password itself is not stored.
            </p>
            <Button type="submit">Connect Bluesky</Button>
          </form>
        ) : null}
      </section>

      {connection && connection.status === "active" ? (
        <section className="flex flex-col gap-3">
          <h2 className="text-lg font-medium">Post now</h2>
          <form action={postNowAction} className="flex flex-col gap-3">
            {/* Made up when this page is drawn. A double click or a second tab sends the same id, and the database accepts only the first. */}
            <input type="hidden" name="clientRequestId" value={crypto.randomUUID()} />
            <textarea name="text" required rows={5} placeholder="What do you want to say?" className={field} />
            <Button type="submit">Post now</Button>
          </form>
        </section>
      ) : null}

      {connection && connection.status === "active" ? (
        <section className="flex flex-col gap-3">
          <h2 className="text-lg font-medium">Schedule for later</h2>
          <form action={scheduleAction} className="flex flex-col gap-3">
            {/* Same trick as Post now: one id per drawn form, so a double click schedules ONE post. */}
            <input type="hidden" name="clientRequestId" value={crypto.randomUUID()} />
            <textarea name="text" required rows={5} placeholder="What do you want to say?" className={field} />
            <ScheduleFields defaultTimeZone={defaultTimeZone} />
            <Button type="submit">Schedule</Button>
            <p className="text-xs text-muted-foreground">
              Spectravo stores the time as UTC and shows it back in your zone. If the worker is not running at that
              time it will still post up to {graceMinutes} minutes late; after that it will NOT post it, and it will say so.
            </p>
          </form>
        </section>
      ) : null}

      <section className="flex flex-col gap-1">
        <h2 className="text-lg font-medium">Alerts</h2>
        {channels.length > 0 ? (
          <p className="text-sm">
            You will be told when a post goes live or something goes wrong, via <strong>{channels.join(" and ")}</strong>.
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">
            Alerts are not set up, so nothing will tell you when a scheduled post goes out or fails (you can still see it here).
            Set <code>DISCORD_WEBHOOK_URL</code> or <code>NTFY_TOPIC</code> in <code>.env</code> and restart. See the README.
          </p>
        )}
      </section>

      {recent.rows.length > 0 ? (
        <section className="flex flex-col gap-3">
          <h2 className="text-lg font-medium">Recent posts</h2>
          <ul className="flex flex-col gap-2">
            {recent.rows.map((r) => {
              const s = describeVariant({
                status: r.status,
                externalUrl: r.external_url,
                attempt: r.attempt_status ? { status: r.attempt_status, errorMessage: r.error_message } : null,
                scheduledAt: r.scheduled_at ? new Date(r.scheduled_at) : null,
                scheduledTimezone: r.scheduled_timezone,
                retryAt: r.retry_at ? new Date(r.retry_at) : null,
                attemptCount: r.attempt_count ?? 0,
                maxAttempts: MAX_ATTEMPTS,
                graceMinutes,
              });
              return (
                <li key={r.post_id} className="rounded-lg border px-3 py-2 text-sm">
                  <Link href={`/posts/${r.post_id}`} className="font-medium underline-offset-4 hover:underline">
                    {s.label}
                  </Link>
                  <span className="text-muted-foreground"> — {String(r.body).slice(0, 80)}</span>
                  {s.state === "scheduled" || s.state === "retrying" ? (
                    <p className="text-xs text-muted-foreground">{s.detail}</p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </main>
  );
}
