// Reading posts for the AI (S-297 A4: list_posts, get_post_status). Own SQL on purpose (design 1.2, 4.3): `post-view.ts` imports `move-to-scheduled.ts`, which reaches the
// queue and the scheduler, so no MCP file may import it. The WORDS come from `status-words.ts`, the pure half of the app's one place that decides what each state is
// called (S-210), with its pure stand-ins (a table instead of the provider registry): the same sentences as the post page, the same ones the website uses.
//
// What never leaves the database here: `publish_attempts.error_message` (free text a platform can fill, design 2.6): it is not even SELECTED. The words are built with
// `errorMessage: null`, so a failed post says the app's own sentence ("This post could not be published. Nothing was posted.") and never a platform's wording.
// Credentials: no column of `connections` other than `platform` and `status` is read; no token, key or scope text.
import { DEFAULT_MISSED_GRACE_MINUTES } from "@/lib/schedule-policy";
import { MAX_ATTEMPTS } from "@/lib/retry-policy";
import { LOGIN_ENDED_MISSED_SQL } from "@/lib/missed-cause";
import { ABSENT_BY_USER_CODE_WORDS, describeVariantPure, type VariantView } from "@/lib/status-words";
import type { Queryable } from "@/lib/mcp/limits";
import { PLATFORM_IDS, PLATFORM_RULES, isPlatformId, type PlatformId } from "@/platforms/rules";

export type TabState = {
  platform: PlatformId;
  included: boolean;
  connected: boolean;
  /** The app's state word: draft, scheduled, queued, retrying, publishing, unknown, live, failed, cancelled, missed, paused. */
  state: string;
  label: string;
  detail: string;
  scheduled_at: string | null;
  scheduled_timezone: string | null;
  /** The address of the live post, only when it is live and the address is an https one. */
  live_url: string | null;
};

const httpsOnly = (u: string | null): string | null => (u && /^https:\/\/[^\s]+$/i.test(u) ? u : null);

export async function loadTabs(db: Queryable, workspaceId: string, postIds: readonly string[], now: Date = new Date()): Promise<Map<string, TabState[]>> {
  const out = new Map<string, TabState[]>();
  if (postIds.length === 0) return out;
  const r = await db.query(
    `select v.post_id, v.status, v.included, v.external_url, v.external_post_id, v.scheduled_at, v.scheduled_timezone, v.retry_at, v.attempts_at_schedule,
            (v.connection_id is not null) as connected, coalesce(c.platform, v.pending_platform) as platform, c.status as conn_status,
            a.status as attempt_status, a.error_code as attempt_code,
            (select count(*)::int from publish_attempts z where z.post_variant_id = v.id) as attempt_count,
            exists (select 1 from publish_attempts z where z.post_variant_id = v.id and z.error_code = '${ABSENT_BY_USER_CODE_WORDS}') as any_look,
            ${LOGIN_ENDED_MISSED_SQL} as missed_login_ended
       from post_variants v
       left join connections c on c.workspace_id = v.workspace_id and c.id = v.connection_id
       left join lateral (
         select status, error_code from publish_attempts where post_variant_id = v.id order by attempt_number desc limit 1
       ) a on true
      where v.workspace_id = $1 and v.post_id = any($2::uuid[]) and v.thread_position = 0`,
    [workspaceId, [...postIds]],
  );
  const order = (p: PlatformId) => PLATFORM_IDS.indexOf(p);
  for (const x of r.rows) {
    if (!isPlatformId(x.platform)) continue;
    const platform = x.platform;
    const status = x.status as string;
    let state: string;
    let label: string;
    let detail: string;
    let link: string | null = null;
    if (status === "draft") {
      state = "draft";
      label = "Draft";
      detail = x.included === false ? "Not going to this platform. Nothing is scheduled." : "Nothing is scheduled. The owner presses Schedule in Spectravo.";
    } else {
      const view: VariantView = {
        status,
        externalUrl: (x.external_url as string | null) ?? null,
        // the newest attempt's STATUS and CODE only: its text is never read
        attempt: x.attempt_status ? { status: x.attempt_status as string, errorMessage: null, errorCode: (x.attempt_code as string | null) ?? null } : null,
        scheduledAt: x.scheduled_at ? new Date(x.scheduled_at as string | Date) : null,
        scheduledTimezone: (x.scheduled_timezone as string | null) ?? null,
        retryAt: x.retry_at ? new Date(x.retry_at as string | Date) : null,
        attemptCount: Number(x.attempt_count ?? 0),
        attemptsAtSchedule: Number(x.attempts_at_schedule ?? 0),
        maxAttempts: MAX_ATTEMPTS,
        graceMinutes: DEFAULT_MISSED_GRACE_MINUTES,
        now,
        platform,
        missedLoginEnded: status === "missed" && x.missed_login_ended === true,
        loginActive: x.conn_status === null || x.conn_status === undefined ? undefined : x.conn_status === "active",
        confirmedByUser: status === "published" && typeof x.external_post_id === "string" && x.external_post_id.startsWith("manual:"),
        anyLookNotSeen: x.any_look === true,
      };
      const shown = describeVariantPure(view);
      state = shown.state;
      label = shown.label;
      detail = shown.detail;
      link = shown.link;
    }
    const tab: TabState = {
      platform,
      included: x.included as boolean,
      connected: x.connected as boolean,
      state,
      label,
      detail,
      scheduled_at: x.scheduled_at ? new Date(x.scheduled_at as string | Date).toISOString() : null,
      scheduled_timezone: (x.scheduled_timezone as string | null) ?? null,
      live_url: state === "live" ? httpsOnly(link) : null,
    };
    const list = out.get(x.post_id as string) ?? [];
    list.push(tab);
    out.set(x.post_id as string, list);
  }
  for (const list of out.values()) list.sort((a, b) => order(a.platform) - order(b.platform));
  return out;
}

export const platformLabel = (p: PlatformId): string => PLATFORM_RULES[p].label;

// ---- the list ---------------------------------------------------------------------------------------------------------------------------------------

export type PostRow = {
  postId: string;
  main: string;
  revision: number;
  updatedAt: string;
  ai: boolean;
  aiEditable: boolean;
};

const TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const encodeCursor = (ts: string, id: string): string => Buffer.from(JSON.stringify([ts, id])).toString("base64url");
export function decodeCursor(c: string): { ts: string; id: string } | null {
  try {
    const v = JSON.parse(Buffer.from(c, "base64url").toString("utf8")) as unknown;
    if (Array.isArray(v) && v.length === 2 && typeof v[0] === "string" && typeof v[1] === "string" && TS.test(v[0]) && UUID.test(v[1])) return { ts: v[0], id: v[1].toLowerCase() };
  } catch {
    /* not a cursor */
  }
  return null;
}

export type ListFilter = { status?: string; from?: Date; to?: Date; cursor?: { ts: string; id: string }; limit: number };

/** One page, newest edit first. The filter on `status` looks at the tabs on the calendar (connected AND included), except `draft`, which means: no tab was ever anything but a draft. */
export async function listPostRows(db: Queryable, workspaceId: string, f: ListFilter): Promise<{ rows: PostRow[]; next: string | null }> {
  const params: unknown[] = [workspaceId];
  const where: string[] = ["p.workspace_id = $1"];
  const p = (v: unknown): string => {
    params.push(v);
    return `$${params.length}`;
  };
  if (f.status === "draft") {
    where.push(`exists (select 1 from post_variants v where v.workspace_id = p.workspace_id and v.post_id = p.id)`);
    where.push(`not exists (select 1 from post_variants v where v.workspace_id = p.workspace_id and v.post_id = p.id and v.status <> 'draft')`);
  } else if (f.status) {
    where.push(`exists (select 1 from post_variants v where v.workspace_id = p.workspace_id and v.post_id = p.id and v.included and v.connection_id is not null and v.status = ${p(f.status)})`);
  }
  if (f.from) where.push(`exists (select 1 from post_variants v where v.workspace_id = p.workspace_id and v.post_id = p.id and v.scheduled_at >= ${p(f.from)}::timestamptz)`);
  if (f.to) where.push(`exists (select 1 from post_variants v where v.workspace_id = p.workspace_id and v.post_id = p.id and v.scheduled_at < ${p(f.to)}::timestamptz)`);
  if (f.cursor) where.push(`(p.updated_at, p.id) < (${p(f.cursor.ts)}::timestamptz, ${p(f.cursor.id)}::uuid)`);
  const lim = p(f.limit + 1);
  const r = await db.query(
    `select p.id, left(p.body, 400) as body, p.revision, to_char(p.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as updated_ts,
            (m.post_id is not null) as ai,
            (m.post_id is not null and m.ai_revision = p.revision
              and not exists (select 1 from post_variants v where v.workspace_id = p.workspace_id and v.post_id = p.id and v.status <> 'draft')) as ai_editable
       from posts p left join post_ai_meta m on m.workspace_id = p.workspace_id and m.post_id = p.id
      where ${where.join(" and ")}
      order by p.updated_at desc, p.id desc
      limit ${lim}`,
    params,
  );
  const all = r.rows.map((x) => ({ postId: x.id as string, main: x.body as string, revision: x.revision as number, updatedAt: x.updated_ts as string, ai: x.ai as boolean, aiEditable: x.ai_editable === true }));
  const page = all.slice(0, f.limit);
  const last = page[page.length - 1];
  return { rows: page, next: all.length > f.limit && last ? encodeCursor(last.updatedAt, last.postId) : null };
}

export async function loadPostRow(db: Queryable, workspaceId: string, postId: string): Promise<PostRow | null> {
  if (!UUID.test(postId)) return null;
  const r = await db.query(
    `select p.id, left(p.body, 400) as body, p.revision, to_char(p.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as updated_ts,
            (m.post_id is not null) as ai,
            (m.post_id is not null and m.ai_revision = p.revision
              and not exists (select 1 from post_variants v where v.workspace_id = p.workspace_id and v.post_id = p.id and v.status <> 'draft')) as ai_editable
       from posts p left join post_ai_meta m on m.workspace_id = p.workspace_id and m.post_id = p.id
      where p.workspace_id = $1 and p.id = $2`,
    [workspaceId, postId],
  );
  const x = r.rows[0];
  return x ? { postId: x.id as string, main: x.body as string, revision: x.revision as number, updatedAt: x.updated_ts as string, ai: x.ai as boolean, aiEditable: x.ai_editable === true } : null;
}
