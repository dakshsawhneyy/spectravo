import { getPool } from "@/lib/db";
import { getDraft } from "@/lib/drafts";
import { toWire } from "@/lib/composer-wire";
import { PLATFORM_IDS, isPlatformId, type PlatformId } from "@/platforms/rules";
import type { ComposerInit } from "@/components/composer/composer";
import { whoIs } from "@/components/sv/sv-shell";

/** Everything the composer screen needs from the database: who is writing, which accounts are connected, and the draft (if opened by id). */
export async function loadComposerInit(user: { userId: string; workspaceId: string; email: string }, postId: string | null): Promise<{ init: Omit<ComposerInit, "showHowTo" | "justConnected">; found: boolean }> {
  const pool = getPool();
  const u = await pool.query("select display_name, timezone from users where id = $1 and workspace_id = $2", [user.userId, user.workspaceId]);
  const conns = await pool.query(
    `select distinct on (platform) platform, account_label, status from connections
      where workspace_id = $1 order by platform, (status = 'active') desc, created_at, id`,
    [user.workspaceId],
  );
  const connections = Object.fromEntries(PLATFORM_IDS.map((p) => [p, null])) as ComposerInit["connections"];
  for (const r of conns.rows) {
    if (isPlatformId(r.platform)) connections[r.platform as PlatformId] = { label: String(r.account_label ?? ""), active: r.status === "active" };
  }
  let draft: ComposerInit["draft"] = null;
  if (postId) {
    const d = await getDraft(user.workspaceId, { postId });
    if (!d) return { found: false, init: { who: whoIs(user.email, null), defaultTimeZone: "UTC", connections, draft: null } };
    draft = toWire(d);
  }
  return {
    found: true,
    init: {
      who: whoIs(user.email, (u.rows[0]?.display_name as string | null) ?? null),
      defaultTimeZone: (u.rows[0]?.timezone as string | undefined) ?? "UTC",
      connections,
      draft,
    },
  };
}
