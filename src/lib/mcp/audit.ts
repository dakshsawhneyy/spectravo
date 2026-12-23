// The call log of /api/mcp (S-270 A3; work/builder/mcp-design.md 2.8): one row per ACCEPTED call, no text and no token, pruned in the same transaction.
import { MCP_AUDIT_KEEP_DAYS, MCP_AUDIT_PRUNE_BATCH, type Queryable } from "@/lib/mcp/limits";

export type AuditRow = { workspaceId: string; tokenId: string; tool: string; ok: boolean; code: string; nCreated?: number; postIds?: string[] };

const METHOD_SHAPE = /^[a-z][a-z0-9_./-]{0,39}$/;
const TOOL_SHAPE = /^[a-z][a-z0-9_]{0,39}$/;

/**
 * What goes into `mcp_calls.tool`: the JSON-RPC method, or for `tools/call` the tool name. Both come from the client, so they are stored only when they
 * have the plain shape of a real name; anything else is stored as the word `unknown`, never as the client's own text.
 */
export function auditLabel(method: unknown, params: unknown): string {
  if (typeof method !== "string" || !METHOD_SHAPE.test(method)) return "unknown";
  if (method !== "tools/call") return method;
  const name = params && typeof params === "object" ? (params as { name?: unknown }).name : undefined;
  return typeof name === "string" && TOOL_SHAPE.test(name) ? name : "unknown";
}

/** Inserts the row and moves the token's `last_used_at`. Both on the transaction that already holds the token row's lock. */
export async function writeAudit(db: Queryable, a: AuditRow): Promise<void> {
  await db.query("insert into mcp_calls (workspace_id, token_id, tool, ok, code, n_created, post_ids) values ($1, $2, $3, $4, $5, $6, $7::uuid[])", [
    a.workspaceId,
    a.tokenId,
    a.tool,
    a.ok,
    a.code,
    a.nCreated ?? 0,
    a.postIds ?? [],
  ]);
  await db.query("update api_tokens set last_used_at = now() where id = $1", [a.tokenId]);
}

/**
 * Deletes up to MCP_AUDIT_PRUNE_BATCH rows of this workspace older than the keep time. `skip locked`: a call never waits for rows another call is
 * pruning (design 2.8, S-226 N6). The `(workspace_id, at)` index serves the inner select.
 */
export async function pruneAudit(db: Queryable, workspaceId: string): Promise<number> {
  const r = await db.query(
    `delete from mcp_calls where id in (
       select id from mcp_calls where workspace_id = $1 and at < now() - make_interval(days => $2::int)
        order by at limit $3 for update skip locked) returning id`,
    [workspaceId, MCP_AUDIT_KEEP_DAYS, MCP_AUDIT_PRUNE_BATCH],
  );
  return r.rows.length;
}
