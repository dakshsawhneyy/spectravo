// Alerts: "it's live" and "something went wrong" messages to Discord and/or ntfy.
//
// Design rules (work/builder/m3-design.md, section 6):
//   * An alert is a ROW in the `alerts` table written in the same transaction that settles the
//     post's outcome (enqueueAlerts). Sending happens later, in the worker's dispatcher
//     (src/worker/jobs/send-alerts.ts). Publishing never waits for, or depends on, an alert.
//   * Config is environment-only: DISCORD_WEBHOOK_URL, NTFY_TOPIC (+ NTFY_URL, NTFY_TOKEN),
//     APP_BASE_URL. A Discord webhook URL IS a password (anyone holding it can post to the
//     channel), so it is never stored in the database, never shown in the UI, never logged.
//   * Text is plain language, built here from stored plain sentences + the user's own post
//     words, run through scrub() as a last line of defence, and given a link.
//   * All HTTP goes through providerFetch (IPv4, 12 s limit, redirects never followed).
import { doublePostWarning, earlierLookWords } from "@/lib/check-by-hand-words";
import { lookByHandWords, loginEndedNextStep } from "@/lib/platform-name";
import { ProviderTimeoutError, providerFetch } from "@/lib/provider-http";
import { formatInZone, formatUtc } from "@/lib/schedule-time";
import type { AlertChannel, AlertKind } from "@/db/schema";
import type { SqlClient } from "@/lib/queue";

// ---- configuration ------------------------------------------------------------------------

export type AlertConfig = {
  discordUrl: string | null;
  ntfy: { baseUrl: string; topic: string; token: string | null } | null;
  /** Where the user opens Spectravo (for links inside alerts). No trailing slash. */
  appBaseUrl: string;
};

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/** https only, except the loopback address (local tests / a self-hosted ntfy on the same machine). */
function acceptableUrl(raw: string): URL | null {
  try {
    const u = new URL(raw);
    if (u.protocol === "https:") return u;
    if (u.protocol === "http:" && LOOPBACK.has(u.hostname)) return u;
    return null;
  } catch {
    return null;
  }
}

const warned = new Set<string>();
function warnOnce(key: string, message: string) {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(`alerts: ${message}`); // never includes the value itself
}

export function readAlertConfig(env: Record<string, string | undefined> = process.env): AlertConfig {
  let discordUrl: string | null = null;
  const rawDiscord = env.DISCORD_WEBHOOK_URL?.trim();
  if (rawDiscord) {
    if (acceptableUrl(rawDiscord)) discordUrl = rawDiscord;
    else warnOnce("discord", "DISCORD_WEBHOOK_URL is set but is not an https URL. Ignoring it.");
  }

  let ntfy: AlertConfig["ntfy"] = null;
  const topic = env.NTFY_TOPIC?.trim();
  if (topic) {
    const base = (env.NTFY_URL?.trim() || "https://ntfy.sh").replace(/\/+$/, "");
    if (acceptableUrl(base) && /^[A-Za-z0-9_-]{1,64}$/.test(topic)) {
      ntfy = { baseUrl: base, topic, token: env.NTFY_TOKEN?.trim() || null };
    } else {
      warnOnce("ntfy", "NTFY_TOPIC/NTFY_URL are set but not valid (https URL, topic of letters/digits/-/_). Ignoring ntfy.");
    }
  }

  const appBaseRaw = env.APP_BASE_URL?.trim() ?? "";
  let appBase = "http://localhost:3000";
  if (appBaseRaw) {
    if (acceptableUrl(appBaseRaw)) appBase = appBaseRaw;
    else {
      // e.g. a VPS reached over plain http: the links in alerts would silently point at localhost.
      warnOnce("app_base_url", "APP_BASE_URL is set but is not an https URL (plain http is only accepted for localhost). Links inside alerts will point to http://localhost:3000 until you fix it.");
    }
  }
  return { discordUrl, ntfy, appBaseUrl: appBase.replace(/\/+$/, "") };
}

export function configuredChannels(config: AlertConfig = readAlertConfig()): AlertChannel[] {
  const out: AlertChannel[] = [];
  if (config.discordUrl) out.push("discord");
  if (config.ntfy) out.push("ntfy");
  return out;
}

// ---- writing the outbox (inside the caller's transaction) ------------------------------------

/**
 * Record "tell the user about this" for every configured channel. Call it INSIDE the
 * transaction that settles the outcome. `discriminator` makes the same real-world event map
 * to the same row (attempt number for live/failed/unknown_stuck; the scheduled time for missed),
 * so replays and races cannot create a second alert. Does nothing when no channel is configured.
 */
export async function enqueueAlerts(
  client: SqlClient,
  input: { workspaceId: string; variantId: string; kind: AlertKind; discriminator: string | number },
  config: AlertConfig = readAlertConfig(),
): Promise<number> {
  const channels = configuredChannels(config);
  for (const channel of channels) {
    await client.query(
      `insert into alerts (workspace_id, post_variant_id, kind, channel, dedupe_key)
       values ($1, $2, $3, $4, $5)
       on conflict (dedupe_key) do nothing`,
      [input.workspaceId, input.variantId, input.kind, channel, `${input.kind}:${input.variantId}:${input.discriminator}:${channel}`],
    );
  }
  return channels.length;
}

/**
 * M5: the same, for an alert about an ACCOUNT (the login ended / ends soon), which has no post. The row carries `connection_id`
 * instead of `post_variant_id` (the database allows exactly one of the two). `discriminator` is whatever makes the real-world
 * event unique (e.g. the connection's hard_expires_at as epoch seconds), so a replay cannot make a second row.
 */
export async function enqueueConnectionAlerts(
  client: SqlClient,
  input: { workspaceId: string; connectionId: string; kind: Extract<AlertKind, "connection_expiring" | "connection_expired">; discriminator: string | number },
  config: AlertConfig = readAlertConfig(),
): Promise<number> {
  const channels = configuredChannels(config);
  for (const channel of channels) {
    await client.query(
      `insert into alerts (workspace_id, connection_id, kind, channel, dedupe_key)
       values ($1, $2, $3, $4, $5)
       on conflict (dedupe_key) do nothing`,
      [input.workspaceId, input.connectionId, input.kind, channel, `${input.kind}:conn:${input.connectionId}:${input.discriminator}:${channel}`],
    );
  }
  return channels.length;
}

// ---- the words ------------------------------------------------------------------------------

export type AlertContext = {
  kind: AlertKind;
  platformName: string; // "Bluesky"
  accountLabel: string;
  postBody: string;
  /** The user's chosen time and zone (for "missed"). */
  scheduledAt: Date | null;
  timeZone: string | null;
  /** The platform's link to the live post (for "live"). */
  externalUrl: string | null;
  /** The plain sentence stored on the newest attempt (for "failed"). */
  errorMessage: string | null;
  attemptsMade: number;
  /** The user's public profile page, to check by hand (for "unknown_stuck"). */
  profileUrl: string | null;
  /** S-159 F1: the platform has no automatic lookup (lookupPolicy "human-only"): "Spectravo has been checking" would be false, and the label is a display name, not a handle. */
  humanOnly?: boolean;
  /** Spectravo's own status page for the post. */
  statusUrl: string;
  graceMinutes: number;
  /** M5, account alerts: the date after which the login stops working (LinkedIn: 60 days after connecting). */
  hardExpiresAt?: Date | null;
  /** M5a A3, `connection_expired` only: how many posts of this login are paused right now (read when the alert is sent). */
  pausedCount?: number;
  /** S-165 F1, `missed` only: the post was PAUSED because its login ended and then became Missed, so the cause is the login (not the worker). */
  loginEnded?: boolean;
  /** S-168 G2, `missed` + loginEnded only: the login works again NOW (read when the alert is sent), so the words do not tell the person to reconnect. */
  loginActive?: boolean;
  /** S-178 N1, `missed` only: a person looked for this post on the platform and did not see it, and nothing newer was tried. "Nothing was posted" is NOT proven then. */
  lookedNotSeen?: boolean;
};

export type AlertMessage = { title: string; body: string; link: string; urgent: boolean };

/** "@handle" for a platform whose account label is a handle (Bluesky), the plain display name for one where it is a person's name (LinkedIn). */
const atLabel = (c: AlertContext) => (c.humanOnly ? c.accountLabel : `@${c.accountLabel}`);

export function excerpt(text: string, max = 100): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export function buildAlertMessage(c: AlertContext): AlertMessage {
  const quoted = `"${excerpt(c.postBody)}"`;
  switch (c.kind) {
    case "live":
      return {
        title: `Your post is live on ${c.platformName}`,
        body: [quoted, c.externalUrl ? `See it: ${c.externalUrl}` : "", `Details: ${c.statusUrl}`].filter(Boolean).join("\n"),
        link: c.externalUrl ?? c.statusUrl,
        urgent: false,
      };
    case "failed":
      return {
        title: `A post to ${c.platformName} did not go out`,
        body: [
          `${quoted} (to ${atLabel(c)})`,
          `What happened: ${c.errorMessage ?? "Spectravo could not publish it."}`,
          c.attemptsMade > 1 ? `Spectravo tried ${c.attemptsMade} times.` : "",
          // S-178 N2: a person looked for an earlier attempt: warn BEFORE the line that sends it again.
          c.lookedNotSeen ? doublePostWarning(c.platformName) : "",
          `Open it to fix or try again: ${c.statusUrl}`,
        ]
          .filter(Boolean)
          .join("\n"),
        link: c.statusUrl,
        urgent: true,
      };
    case "missed": {
      const when = c.scheduledAt ? `${formatInZone(c.scheduledAt, c.timeZone)} (${c.timeZone ?? "UTC"})` : "its scheduled time";
      return {
        title: c.lookedNotSeen ? `A scheduled ${c.platformName} post was not sent (missed)` : `A scheduled ${c.platformName} post was NOT posted (missed)`,
        body: [
          `${quoted} (to ${atLabel(c)})`,
          c.loginEnded
            ? // S-165 F1: the post was paused because its login ended. The cause is the login, never "the worker".
              `It was scheduled for ${when}, but your ${c.platformName} login had ended and was not reconnected within ${c.graceMinutes} minutes of that time, so it was NOT posted late.`
            : `It was scheduled for ${when}, but Spectravo could not send it within ${c.graceMinutes} minutes of that time (the worker was probably not running), so it was NOT posted late.`,
          // S-178 N1: a person looked for this post earlier. Say what is known, and warn BEFORE the line that sends it again.
          ...(c.lookedNotSeen ? [earlierLookWords(c.platformName), doublePostWarning(c.platformName)] : []),
          c.loginEnded ? `${loginEndedNextStep(c.platformName, c.loginActive)}: ${c.statusUrl}` : `Post it now or pick a new time: ${c.statusUrl}`,
        ].join("\n"),
        link: c.statusUrl,
        urgent: true,
      };
    }
    case "unknown_stuck":
      if (c.humanOnly) {
        // Nothing has been checking (it cannot), and the account label is a person's display name, so no "@". No profile link either: we
        // store no handle and have no verified address for "my posts" (LinkedIn's own address is only known for a post, LA-01), so the link is Spectravo's page.
        return {
          title: `Please check ${c.platformName}: Spectravo cannot tell if a post went out`,
          body: [
            `${quoted} (to ${c.accountLabel})`,
            `${c.platformName} never gave a clear answer, and it may or may not be live. ${lookByHandWords(c.platformName)} Do not post it again until you have looked.`,
            `Details: ${c.statusUrl}`,
          ].join("\n"),
          link: c.statusUrl,
          urgent: true,
        };
      }
      return {
        title: `Please check ${c.platformName}: Spectravo cannot tell if a post went out`,
        body: [
          `${quoted} (to @${c.accountLabel})`,
          `${c.platformName} never gave a clear answer and Spectravo has been checking for over an hour. It may or may not be live. Do not post it again until you have looked.`,
          c.profileUrl ? `Check your profile: ${c.profileUrl}` : "",
          `Details: ${c.statusUrl}`,
        ]
          .filter(Boolean)
          .join("\n"),
        link: c.profileUrl ?? c.statusUrl,
        urgent: true,
      };
    // M5: account-level kinds. They carry no post: the words come from the connection (platform, account, date) only.
    case "connection_expired": {
      // A3: how many posts are paused is read when the alert is SENT (send-alerts.ts), so it is true then. Undefined = not asked (older callers): the original sentence.
      const n = c.pausedCount;
      const who = atLabel(c); // a display name (LinkedIn) is not a handle: no "@"
      const posts =
        n === undefined
          ? `Posts that were waiting for ${c.platformName} are paused, not lost. Reconnect to resume them: ${c.statusUrl}`
          : n === 0
            ? `No posts were waiting for ${c.platformName}. Reconnect to post there again: ${c.statusUrl}`
            : `${n} ${n === 1 ? "post that was" : "posts that were"} waiting for ${c.platformName} ${n === 1 ? "is" : "are"} paused, not lost. Reconnect to resume ${n === 1 ? "it" : "them"}: ${c.statusUrl}`;
      return {
        title: `Your ${c.platformName} login ended`,
        body: [
          `The saved ${c.platformName} login for ${who} no longer works.`,
          posts,
          // S-165 F5.2: the truth about the grace. A post that is too late by the time of the reconnect is never posted late.
          n !== undefined && n > 0 ? `A post that is more than ${c.graceMinutes} minutes past its time by then becomes Missed: it is never posted late.` : "",
        ]
          .filter(Boolean)
          .join("\n"),
        link: c.statusUrl,
        urgent: true,
      };
    }
    case "connection_expiring":
      return {
        title: `Your ${c.platformName} login ends soon`,
        body: [
          `The saved ${c.platformName} login for @${c.accountLabel} stops working ${c.hardExpiresAt ? `on ${formatUtc(c.hardExpiresAt)}` : "soon"}.`,
          `Reconnecting before then takes one click: ${c.statusUrl}`,
        ].join("\n"),
        link: c.statusUrl,
        urgent: false,
      };
    case "check_needed":
      // M5a A5 (design 5d, 6b): sent when an `unknown` post of a platform nobody can look up has waited its minutes (LinkedIn: 5). Built HERE, at send
      // time, from the rows (no secret and no text are stored in the alert). A label that is a display name gets no "@".
      return {
        title: `${c.platformName} did not confirm your post; please check`,
        body: [
          `${quoted} (to ${atLabel(c)})`,
          `${c.platformName} did not confirm this post, so it may or may not be live. ${lookByHandWords(c.platformName)}`,
          `Then tell Spectravo what you found. Do not post it again until you have looked: ${c.statusUrl}`,
        ].join("\n"),
        link: c.statusUrl,
        urgent: true,
      };
  }
}

// ---- keeping secrets out ----------------------------------------------------------------------

const JWT_RE = /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g;
const DISCORD_HOOK_RE = /https?:\/\/(?:[a-z0-9-]+\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\S+/gi;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;

/** Last line of defence: blank anything that looks like a login token or webhook, and any configured secret. */
export function scrub(text: string, config: AlertConfig = readAlertConfig()): string {
  let out = text.replace(JWT_RE, "[hidden]").replace(DISCORD_HOOK_RE, "[hidden]").replace(BEARER_RE, "[hidden]");
  const secrets = [config.discordUrl, config.ntfy?.token, config.ntfy?.topic].filter((s): s is string => !!s && s.length >= 6);
  for (const s of secrets) out = out.split(s).join("[hidden]");
  return out;
}

/** What goes into alerts.last_error and the logs: a status or a fixed phrase, never an error text (it can hold the URL). */
export function describeSendError(err: unknown): string {
  if (err instanceof ProviderTimeoutError) return "timed out";
  const code = (err as { cause?: { code?: unknown }; code?: unknown } | null)?.cause?.code ?? (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Z0-9_]{3,40}$/.test(code) ? `network error (${code})` : "network error";
}

// ---- sending ------------------------------------------------------------------------------------

export type SendResult = { ok: true } | { ok: false; error: string };

export async function sendToChannel(
  channel: AlertChannel,
  message: AlertMessage,
  config: AlertConfig = readAlertConfig(),
): Promise<SendResult> {
  const title = scrub(message.title, config);
  const body = scrub(message.body, config);
  let url: string;
  let init: RequestInit;
  if (channel === "discord") {
    if (!config.discordUrl) return { ok: false, error: "channel not configured" };
    url = config.discordUrl;
    init = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        username: "Spectravo",
        content: `**${title}**\n${body}`.slice(0, 1900),
        // A post that contains @everyone or <@123> must not ping anybody.
        allowed_mentions: { parse: [] },
      }),
    };
  } else {
    if (!config.ntfy) return { ok: false, error: "channel not configured" };
    url = config.ntfy.baseUrl;
    init = {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(config.ntfy.token ? { authorization: `Bearer ${config.ntfy.token}` } : {}),
      },
      body: JSON.stringify({
        topic: config.ntfy.topic,
        title,
        message: body,
        priority: message.urgent ? 4 : 3,
        tags: [message.urgent ? "warning" : "white_check_mark"],
        click: scrub(message.link, config),
      }),
    };
  }
  try {
    const res = await providerFetch(url, init);
    // Read nothing from the body: not needed, and an error body could echo the request.
    await res.body?.cancel().catch(() => {});
    if (res.status >= 200 && res.status < 300) return { ok: true };
    return { ok: false, error: `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, error: describeSendError(err) };
  }
}
