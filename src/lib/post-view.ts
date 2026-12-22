// What the post page reads: every tab of one post (M4 S3a; work/builder/m4-design.md 1c).
//
// A post made by the composer has up to four tabs, and the ones for platforms that are not connected have no
// connection row. The page used to INNER JOIN connections, which silently dropped those tabs; now it is a
// LEFT JOIN (design 1c, "decided one by one"). The full per-tab view (N4, F6) is slice S3b-safety; this is the
// part S3a needs so a pending tab breaks nothing and a mixed post says what it did NOT send.
import { getPool } from "@/lib/db";
import { LOGIN_ENDED_MISSED_SQL } from "@/lib/missed-cause";
import { FROZEN_SQL } from "@/lib/move-to-scheduled";
import { noAccountWords } from "@/lib/platform-status";
import { PLATFORM_IDS, PLATFORM_RULES, isPlatformId, type PlatformId } from "@/platforms/rules";

export type PostTab = {
  variantId: string;
  platform: PlatformId | null;
  status: string;
  body: string;
  /** false = no connected account (a copy-only tab). */
  connected: boolean;
  included: boolean;
  /** "follows the main text" (see m4-design 1b). A scheduled linked tab may still hold older text than main. */
  linked: boolean;
  accountLabel: string | null;
  externalUrl: string | null;
  scheduledAt: Date | null;
  scheduledTimezone: string | null;
  retryAt: Date | null;
  attemptStatus: string | null;
  attemptError: string | null;
  attemptNumber: number | null;
  /** S-165 F1: Missed AND it was paused for its login first (the login ended, not reconnected in time). The page says so instead of "the worker". */
  missedLoginEnded: boolean;
  /** S-168 G2: the login of this tab works right now (connections.status = active). Null when the tab has no account. */
  loginActive: boolean | null;
  /**
   * The text of this tab can no longer be changed (design F4): it is publishing/published, or an attempt of it may be
   * live. The page then says so and offers "Copy into new post" instead of a text choice. The server's real check is
   * the same predicate INSIDE moveToScheduled's compare-and-set; this is only the words on the screen.
   */
  frozen: boolean;
};

export type PostView = { postId: string; main: string; revision: number; tabs: PostTab[] };

export async function loadPostView(workspaceId: string, postId: string): Promise<PostView | null> {
  const post = await getPool().query("select id, body, revision from posts where workspace_id = $1 and id = $2", [workspaceId, postId]);
  if (post.rowCount === 0) return null;
  const r = await getPool().query(
    `select v.id as variant_id, v.status, v.body, v.included, v.linked, v.external_url, v.scheduled_at, v.scheduled_timezone, v.retry_at,
            v.connection_id is not null as connected,
            (v.status in ('publishing', 'published') or ${FROZEN_SQL}) as frozen,
            coalesce(c.platform, v.pending_platform) as platform, c.account_label, c.status as conn_status,
            a.status as attempt_status, a.error_message, a.attempt_number,
            ${LOGIN_ENDED_MISSED_SQL} as missed_login_ended
       from post_variants v
       left join connections c on c.workspace_id = v.workspace_id and c.id = v.connection_id
       left join lateral (
         select status, error_message, attempt_number from publish_attempts
          where post_variant_id = v.id order by attempt_number desc limit 1
       ) a on true
      where v.workspace_id = $1 and v.post_id = $2
      order by v.created_at, v.id`,
    [workspaceId, postId],
  );
  const order = (p: PlatformId | null) => (p ? PLATFORM_IDS.indexOf(p) : 99);
  const tabs: PostTab[] = r.rows
    .map((x) => ({
      variantId: x.variant_id as string,
      platform: isPlatformId(x.platform) ? x.platform : null,
      status: x.status as string,
      body: x.body as string,
      connected: x.connected as boolean,
      included: x.included as boolean,
      linked: x.linked as boolean,
      accountLabel: (x.account_label as string | null) ?? null,
      externalUrl: (x.external_url as string | null) ?? null,
      scheduledAt: x.scheduled_at ? new Date(x.scheduled_at) : null,
      scheduledTimezone: (x.scheduled_timezone as string | null) ?? null,
      retryAt: x.retry_at ? new Date(x.retry_at) : null,
      attemptStatus: (x.attempt_status as string | null) ?? null,
      attemptError: (x.error_message as string | null) ?? null,
      attemptNumber: (x.attempt_number as number | null) ?? null,
      missedLoginEnded: x.status === "missed" && x.missed_login_ended === true,
      loginActive: x.conn_status === null || x.conn_status === undefined ? null : x.conn_status === "active",
      frozen: x.frozen as boolean,
    }))
    .sort((a, b) => order(a.platform) - order(b.platform));
  return { postId, main: post.rows[0].body as string, revision: post.rows[0].revision as number, tabs };
}

/** The tabs that are (or were) on the calendar: connected AND included. These decide the post's state. */
export const scheduleSetOf = (tabs: PostTab[]): PostTab[] => tabs.filter((t) => t.connected && t.included);

/**
 * A short chip for every tab that is NOT part of the schedule set, so a mixed post never looks like it went
 * everywhere: "X: coming soon, not sent", "LinkedIn: switched off". Same words as the composer (S-099); never "copy only".
 */
export function leftoverChips(tabs: PostTab[]): string[] {
  const chips: string[] = [];
  for (const t of tabs) {
    if (t.connected && t.included) continue;
    const name = t.platform ? PLATFORM_RULES[t.platform].label : "A tab";
    chips.push(!t.included ? `${name}: switched off` : `${name}: ${noAccountWords(t.platform).chip.toLowerCase()}, not sent`);
  }
  return chips;
}

// ---- the list on the home page (N4): one row per POST, a chip per tab --------------------------------------------
// The old list inner-joined post_variants and took `limit 10` ROWS, so one post with four tabs used up four of the ten
// places (and copy-only tabs looked like extra "draft" posts). This reads the 10 newest POSTS first, then all their tabs.

export type PostListTab = {
  variantId: string;
  platform: PlatformId | null;
  status: string;
  body: string;
  connected: boolean;
  included: boolean;
  scheduledAt: Date | null;
  scheduledTimezone: string | null;
  retryAt: Date | null;
  externalUrl: string | null;
  attemptStatus: string | null;
  attemptError: string | null;
  attemptCount: number;
};

export type PostListItem = {
  postId: string;
  main: string;
  updatedAt: Date;
  tabs: PostListTab[];
  /** Every tab is still a draft: the row opens the composer, not the status page. */
  allDraft: boolean;
};

export async function loadPostList(workspaceId: string, limit = 10): Promise<PostListItem[]> {
  const n = Math.max(1, Math.min(100, Math.floor(limit)));
  const r = await getPool().query(
    `with recent as (
       select id, workspace_id, body, updated_at, created_at from posts
        where workspace_id = $1
        order by updated_at desc, id
        limit $2)
     select p.id as post_id, p.body as main, p.updated_at,
            v.id as variant_id, v.status, v.body, v.included, v.external_url, v.scheduled_at, v.scheduled_timezone, v.retry_at,
            v.connection_id is not null as connected,
            coalesce(c.platform, v.pending_platform) as platform,
            a.status as attempt_status, a.error_message, a.n as attempt_count
       from recent p
       join post_variants v on v.workspace_id = p.workspace_id and v.post_id = p.id
       left join connections c on c.workspace_id = v.workspace_id and c.id = v.connection_id
       left join lateral (
         select status, error_message, attempt_number as n from publish_attempts
          where post_variant_id = v.id order by attempt_number desc limit 1
       ) a on true
      order by p.updated_at desc, p.id, v.created_at, v.id`,
    [workspaceId, n],
  );
  const order = (p: PlatformId | null) => (p ? PLATFORM_IDS.indexOf(p) : 99);
  const items = new Map<string, PostListItem>();
  for (const x of r.rows) {
    let item = items.get(x.post_id as string);
    if (!item) {
      item = { postId: x.post_id as string, main: x.main as string, updatedAt: new Date(x.updated_at), tabs: [], allDraft: true };
      items.set(item.postId, item);
    }
    if (x.status !== "draft") item.allDraft = false;
    item.tabs.push({
      variantId: x.variant_id as string,
      platform: isPlatformId(x.platform) ? x.platform : null,
      status: x.status as string,
      body: x.body as string,
      connected: x.connected as boolean,
      included: x.included as boolean,
      scheduledAt: x.scheduled_at ? new Date(x.scheduled_at) : null,
      scheduledTimezone: (x.scheduled_timezone as string | null) ?? null,
      retryAt: x.retry_at ? new Date(x.retry_at) : null,
      externalUrl: (x.external_url as string | null) ?? null,
      attemptStatus: (x.attempt_status as string | null) ?? null,
      attemptError: (x.error_message as string | null) ?? null,
      attemptCount: Number(x.attempt_count ?? 0),
    });
  }
  for (const item of items.values()) item.tabs.sort((a, b) => order(a.platform) - order(b.platform));
  return [...items.values()];
}
