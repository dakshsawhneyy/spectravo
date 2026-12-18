// The monthly X spend tile's numbers (design 7b): the SUM of the estimates stored on succeeded X attempts since the 1st of the month, UTC.
// One indexed-by-variant read, run on page load in the web process (no job, no call to X). It only ever reads what was stored when each attempt
// succeeded (publish.ts, costFor), so a later price change never rewrites an earlier month. The words are in x-spend-lines.ts.
import { getPool } from "@/lib/db";
import { monthSinceLabel, monthStartUtc, xSpendTile, type XMonthSpend } from "@/lib/x-spend-lines";

/** What the workspace's succeeded X attempts were estimated to cost this month. `now` is injectable for tests. */
export async function getXMonthSpend(workspaceId: string, now: Date = new Date()): Promise<XMonthSpend> {
  const r = await getPool().query(
    `select count(*)::int as posts,
            count(*) filter (where a.cost_basis like 'x_with_url@%')::int as with_links,
            coalesce(sum(a.est_cost_micro_usd), 0)::bigint as micro
       from publish_attempts a
       join post_variants v on v.id = a.post_variant_id and v.workspace_id = a.workspace_id
       join connections c on c.id = v.connection_id and c.workspace_id = v.workspace_id
      where a.workspace_id = $1 and c.platform = 'x' and a.status = 'succeeded'
        and a.est_cost_micro_usd is not null and a.finished_at >= $2`,
    [workspaceId, monthStartUtc(now)],
  );
  const row = r.rows[0] as { posts: number; with_links: number; micro: string };
  return { posts: row.posts, withLinks: row.with_links, microUsd: Number(row.micro), sinceLabel: monthSinceLabel(now) };
}

export { xSpendTile };
