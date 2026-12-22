// What the post page reads: every tab of one post (M4 S3a; work/builder/m4-design.md 1c).
//
// A post made by the composer has up to four tabs, and the ones for platforms that are not connected have no
// connection row. The page used to INNER JOIN connections, which silently dropped those tabs; now it is a
// LEFT JOIN (design 1c, "decided one by one"). The full per-tab view (N4, F6) is slice S3b-safety; this is the
// part S3a needs so a pending tab breaks nothing and a mixed post says what it did NOT send.
import { getPool } from "@/lib/db";
import { LOGIN_ENDED_MISSED_SQL } from "@/lib/missed-cause";
import { ABSENT_BY_USER_CODE } from "@/lib/absent-by-user";
import { humanCheckAfterMsOf, isStuckUnknown } from "@/lib/human-only";
import { FROZEN_SQL, frozenSqlExcept } from "@/lib/move-to-scheduled";
import { noAccountWords } from "@/lib/platform-status";
import { PLATFORM_IDS, PLATFORM_RULES, isPlatformId, type PlatformId } from "@/platforms/rules";
import { getProvider } from "@/providers";
import type { Provider } from "@/providers/types";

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
  /** S-174 L1: `attempts_at_schedule`: attempts that do not count against the retry budget of the current schedule. */
  attemptsAtSchedule: number;
  /** S-178 N2: ANY attempt of this tab was settled by a person with "It is not there". */
  anyLookNotSeen: boolean;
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
  /** M5a A5: the post was settled by the person ("It is live"): its saved id starts with `manual:`. The page says "confirmed by you", never "confirmed by <platform>". */
  confirmedByYou: boolean;
  /** The error code of the newest attempt (e.g. `confirmed_absent_by_user` after "It is not there"). */
  lastAttemptCode: string | null;
  /** M5a A5: set only for a tab whose newest attempt is `unknown` on a platform nobody can look up: the check-by-hand screen is for it. */
  humanCheck: HumanCheck | null;
  /** M5a A5: a Failed tab that a person settled with "It is not there" and whose words may be changed (nothing freezes it). */
  wordsEditable: boolean;
};

export type HumanCheck = {
  /** The attempt the screen is drawn from; every action carries it and the server refuses another one. */
  attemptId: string;
  /** The provider's waiting time before the two "not there" choices open (LinkedIn: 5 min). */
  afterMs: number;
  /** The attempt has been unknown for this long, by the DATABASE clock at the moment of the read. */
  ageMs: number;
  /** ageMs >= afterMs: the choices are offered (the server checks it again itself). */
  open: boolean;
  /** Whole minutes to wait, rounded up (0 when open). */
  minutesLeft: number;
  /** No other attempt of this tab may still be live, so "Let me edit" is allowed (design 6d). */
  canEdit: boolean;
};

export type PostView = { postId: string; main: string; revision: number; tabs: PostTab[] };

export async function loadPostView(workspaceId: string, postId: string, providerFor: (platform: string) => Provider | null = getProvider): Promise<PostView | null> {
  const post = await getPool().query("select id, body, revision from posts where workspace_id = $1 and id = $2", [workspaceId, postId]);
  if (post.rowCount === 0) return null;
  const r = await getPool().query(
    `select v.id as variant_id, v.status, v.body, v.included, v.linked, v.external_url, v.external_post_id, v.scheduled_at, v.scheduled_timezone, v.retry_at,
            v.connection_id is not null as connected, v.attempts_at_schedule,
            -- S-178 N2: has a person EVER settled an attempt of this tab with "It is not there" (not only the newest one)?
            exists (select 1 from publish_attempts z where z.post_variant_id = v.id and z.error_code = '${ABSENT_BY_USER_CODE}') as any_look,
            (v.status in ('publishing', 'published') or ${FROZEN_SQL}) as frozen,
            coalesce(c.platform, v.pending_platform) as platform, c.account_label, c.status as conn_status,
            a.id as attempt_id, a.status as attempt_status, a.error_message, a.attempt_number, a.error_code as attempt_code,
            -- how long the newest attempt has been unknown: by the DATABASE clock, the same expression the resolver and the server-side gate use
            floor(extract(epoch from (now() - coalesce(a.finished_at, a.started_at))) * 1000)::bigint as attempt_age_ms,
            -- once THIS attempt is settled by a person's look, would another attempt still freeze the words? (design 6d)
            (a.id is not null and not ${frozenSqlExcept("a.id")}) as no_other_freeze,
            ${LOGIN_ENDED_MISSED_SQL} as missed_login_ended
       from post_variants v
       left join connections c on c.workspace_id = v.workspace_id and c.id = v.connection_id
       left join lateral (
         select id, status, error_message, attempt_number, error_code, started_at, finished_at from publish_attempts
          where post_variant_id = v.id order by attempt_number desc limit 1
       ) a on true
      where v.workspace_id = $1 and v.post_id = $2
      order by v.created_at, v.id`,
    [workspaceId, postId],
  );
  const order = (p: PlatformId | null) => (p ? PLATFORM_IDS.indexOf(p) : 99);
  const tabs: PostTab[] = r.rows
    .map((x) => {
      const platform = isPlatformId(x.platform) ? x.platform : null;
      // M5a A5: the check-by-hand screen is for ONE state: the newest attempt is `unknown`, the tab is `publishing`, and nobody can look the post up.
      const stuck = x.status === "publishing" && x.attempt_status === "unknown" && platform !== null && isStuckUnknown(platform, "unknown", providerFor);
      const afterMs = stuck ? humanCheckAfterMsOf(platform, providerFor) : 0;
      const ageMs = Number(x.attempt_age_ms ?? 0);
      return {
        variantId: x.variant_id as string,
        platform,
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
        attemptsAtSchedule: Number(x.attempts_at_schedule ?? 0),
        anyLookNotSeen: x.any_look === true,
        missedLoginEnded: x.status === "missed" && x.missed_login_ended === true,
        loginActive: x.conn_status === null || x.conn_status === undefined ? null : x.conn_status === "active",
        frozen: x.frozen as boolean,
        confirmedByYou: x.status === "published" && typeof x.external_post_id === "string" && x.external_post_id.startsWith("manual:"),
        lastAttemptCode: (x.attempt_code as string | null) ?? null,
        humanCheck: stuck
          ? { attemptId: x.attempt_id as string, afterMs, ageMs, open: ageMs >= afterMs, minutesLeft: ageMs >= afterMs ? 0 : Math.ceil((afterMs - ageMs) / 60_000), canEdit: x.no_other_freeze === true }
          : null,
        wordsEditable: x.status === "failed" && x.attempt_code === ABSENT_BY_USER_CODE && x.frozen !== true,
      };
    })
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
