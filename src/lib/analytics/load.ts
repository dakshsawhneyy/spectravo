// The page's reads (S-299 R5; design 1.2, 4.2): SQL only. A page load NEVER calls a platform and never writes (the boundary test walks this file's imports).
// Every query carries the workspace id; the loader returns rows in the shape totals.ts and card-state.ts take, so those stay pure.
import type { Pool } from "pg";
import { isReadableAddress } from "./address";
import { stateFromRow } from "./ledger";
import type { ConnectionState } from "./read-state";
import type { ReadOutcome } from "./types";
import type { AccountRec, PostRec } from "./totals";
import { startOfUtcMonth, utcDay } from "./utc";

export type ConnMeta = {
  id: string;
  platform: string;
  label: string;
  status: string;
  createdAt: Date;
  updatedAt: Date;
  state: ConnectionState | null;
  /** the latest DECISIVE profile answer (`ok` or one of the three account states), from the ledger */
  decisive: ReadOutcome | null;
  /** the status number of the newest `rejected` call, if any */
  rejectedStatus: number | null;
};

export type CostMonth = { reads: number; bluesky: number; other: number; estMicroUsd: number; monthStart: Date };

export type Loaded = {
  now: Date;
  conns: ConnMeta[];
  accounts: AccountRec[];
  posts: PostRec[];
  cost: CostMonth;
};

const DAY_MS = 86_400_000;
/** the longest comparison is a 90-day tile against its previous 90 days; a day of slack for the window edge */
const POST_HORIZON_MS = 2 * 90 * DAY_MS + DAY_MS;

export async function loadAnalytics(pool: Pick<Pool, "query">, workspaceId: string, now: Date): Promise<Loaded> {
  const cr = await pool.query(
    `select id, platform, account_label, external_account_id, status, created_at, updated_at from connections
      where workspace_id = $1 and platform = any($2::text[]) order by created_at, id`,
    [workspaceId, ["bluesky", "x", "linkedin"]],
  );
  const stateRows = await pool.query("select * from analytics_state where workspace_id = $1", [workspaceId]);
  const stateBy = new Map<string, ConnectionState>(stateRows.rows.map((r) => [r.connection_id as string, stateFromRow(r)]));

  const decisiveRows = await pool.query(
    `select distinct on (connection_id) connection_id, outcome from analytics_reads
      where workspace_id = $1 and kind = 'followers' and outcome = any($2::text[]) order by connection_id, requested_at desc`,
    [workspaceId, ["ok", "account_not_found", "account_deactivated", "account_suspended"]],
  );
  const decisiveBy = new Map<string, ReadOutcome>(decisiveRows.rows.map((r) => [r.connection_id as string, r.outcome as ReadOutcome]));
  const rejectedRows = await pool.query(
    `select distinct on (connection_id) connection_id, http_status from analytics_reads where workspace_id = $1 and outcome = 'rejected' order by connection_id, requested_at desc`,
    [workspaceId],
  );
  const rejectedBy = new Map<string, number | null>(rejectedRows.rows.map((r) => [r.connection_id as string, r.http_status === null ? null : Number(r.http_status)]));

  const conns: ConnMeta[] = cr.rows.map((r) => ({
    id: r.id, platform: r.platform, label: r.account_label, status: r.status, createdAt: r.created_at, updatedAt: r.updated_at,
    state: stateBy.get(r.id) ?? null, decisive: decisiveBy.get(r.id) ?? null, rejectedStatus: rejectedBy.get(r.id) ?? null,
  }));
  const accountIds = new Map(cr.rows.map((r) => [r.id as string, r.external_account_id as string]));

  // followers: every day of the last 200 and, for "followers now", each account's newest snapshot even if it is older
  const snapRows = await pool.query(
    `select connection_id, day::text as day, followers, read_at from account_snapshots where workspace_id = $1 and day >= $2
     union
     (select distinct on (connection_id) connection_id, day::text, followers, read_at from account_snapshots where workspace_id = $1 order by connection_id, day desc)`,
    [workspaceId, utcDay(new Date(now.getTime() - 200 * DAY_MS))],
  );
  const snapsBy = new Map<string, Array<{ day: string; followers: number; readAt: Date }>>();
  for (const r of snapRows.rows) {
    const list = snapsBy.get(r.connection_id) ?? [];
    list.push({ day: r.day, followers: Number(r.followers), readAt: r.read_at as Date });
    snapsBy.set(r.connection_id, list);
  }
  const accounts: AccountRec[] = conns
    .filter((c) => c.platform === "bluesky" || c.platform === "x")
    .map((c) => ({
      connectionId: c.id, platform: c.platform, label: c.label, createdAt: c.createdAt,
      snapshots: [...new Map((snapsBy.get(c.id) ?? []).map((s) => [s.day, s])).values()].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0)),
    }));

  const horizon = new Date(now.getTime() - POST_HORIZON_MS);
  const pv = await pool.query(
    `select v.id, v.connection_id, c.platform, v.published_at, v.external_post_id
       from post_variants v join connections c on c.workspace_id = v.workspace_id and c.id = v.connection_id
      where v.workspace_id = $1 and v.status = 'published' and v.published_at is not null and v.published_at > $2 and c.platform = any($3::text[])`,
    [workspaceId, horizon, ["bluesky", "x"]],
  );
  const good = await pool.query(
    `select distinct on (s.post_variant_id) s.post_variant_id, s.read_at, s.likes, s.replies, s.reposts, s.quotes, s.views
       from post_metric_snapshots s join post_variants v on v.workspace_id = s.workspace_id and v.id = s.post_variant_id
      where s.workspace_id = $1 and s.status = 'read' and v.published_at > $2 order by s.post_variant_id, s.read_at desc`,
    [workspaceId, horizon],
  );
  const bad = await pool.query(
    `select distinct on (s.post_variant_id) s.post_variant_id, s.status, s.read_at
       from post_metric_snapshots s join post_variants v on v.workspace_id = s.workspace_id and v.id = s.post_variant_id
      where s.workspace_id = $1 and s.status in ('unreadable', 'not_returned') and v.published_at > $2 order by s.post_variant_id, s.read_at desc`,
    [workspaceId, horizon],
  );
  const goodBy = new Map(good.rows.map((r) => [r.post_variant_id as string, r]));
  const badBy = new Map(bad.rows.map((r) => [r.post_variant_id as string, { status: r.status as "unreadable" | "not_returned", readAt: r.read_at as Date }]));
  const posts: PostRec[] = pv.rows.map((r) => {
    const g = goodBy.get(r.id);
    return {
      variantId: r.id, connectionId: r.connection_id, platform: r.platform, publishedAt: r.published_at,
      readable: isReadableAddress(r.platform, r.external_post_id ?? null, accountIds.get(r.connection_id) ?? ""),
      latest: g ? { readAt: g.read_at, likes: Number(g.likes), replies: Number(g.replies), reposts: Number(g.reposts), quotes: Number(g.quotes), views: g.views === null ? null : Number(g.views) } : null,
      bad: g ? null : (badBy.get(r.id)?.status ?? null),
      // [S-305 M1] a good read exists AND the newest answer after it was bad: the numbers are kept, and the page says so
      laterBad: g && badBy.get(r.id) && badBy.get(r.id)!.readAt.getTime() > (g.read_at as Date).getTime() ? badBy.get(r.id)!.status : null,
    };
  });

  const monthStart = startOfUtcMonth(now);
  const cost = await pool.query(
    `select count(*)::int as reads, count(*) filter (where mode = 'bluesky')::int as bluesky, coalesce(sum(est_micro_usd), 0)::text as est
       from analytics_reads where workspace_id = $1 and requested_at >= $2`,
    [workspaceId, monthStart],
  );
  const c = cost.rows[0];
  return { now, conns, accounts, posts, cost: { reads: Number(c.reads), bluesky: Number(c.bluesky), other: Number(c.reads) - Number(c.bluesky), estMicroUsd: Number(c.est), monthStart } };
}
