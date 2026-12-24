// One accepted call to /api/mcp, as ONE transaction (S-270 A3, B5; work/builder/mcp-design.md 1.3 step 1-2, 2.5):
//   1. lock the token's row (`for update`, and only while the token is live): a token revoked after the first check stops this call here, and calls of
//      one token run their count-and-write one at a time, so a cap cannot be passed by parallel calls (calls of other tokens do not wait);
//   2. count against the cap; a reached cap writes NOTHING (not even an audit row: a flood of refused calls must not grow the table);
//   3. the work (the protocol layer today, the draft tools later), given this transaction so its writes commit or roll back with the audit row;
//   4. the audit row, `last_used_at`, the prune of old rows; commit.
// Nothing here prints anything, and no error text leaves this file: a failure becomes `{ kind: "error" }`.
import type { Pool, PoolClient } from "pg";
import { getPool } from "@/lib/db";
import { pruneAudit, writeAudit } from "@/lib/mcp/audit";
import { isWriteTool, minuteCapRefusal, type CapRefusal } from "@/lib/mcp/limits";
import type { VerifiedToken } from "@/lib/mcp/tokens";

export type WorkResult = { response: Response; ok: boolean; code: string; nCreated?: number; postIds?: string[]; /** A cap reached INSIDE the transaction (the daily draft cap): the call is refused as a whole and writes nothing, not even a call-log row. */ capRefusal?: CapRefusal };
export type RunResult = { kind: "done"; response: Response } | { kind: "unauthorized" } | { kind: "capped"; refusal: CapRefusal } | { kind: "error" };

export async function runCall(token: VerifiedToken, info: { tool: string }, work: (tx: PoolClient) => Promise<WorkResult>, pool: Pool = getPool()): Promise<RunResult> {
  let client: PoolClient;
  try {
    client = await pool.connect();
  } catch {
    return { kind: "error" };
  }
  let begun = false;
  try {
    await client.query("begin");
    begun = true;
    const live = await client.query("select id from api_tokens where id = $1 and revoked_at is null and expires_at > now() for update", [token.id]);
    if (live.rows.length === 0) {
      await client.query("rollback");
      return { kind: "unauthorized" };
    }
    const refusal = await minuteCapRefusal(client, token.id, isWriteTool(info.tool));
    if (refusal) {
      await client.query("rollback");
      return { kind: "capped", refusal };
    }
    const out = await work(client);
    if (out.capRefusal) {
      await client.query("rollback");
      return { kind: "capped", refusal: out.capRefusal };
    }
    await writeAudit(client, { workspaceId: token.workspaceId, tokenId: token.id, tool: info.tool, ok: out.ok, code: out.code, nCreated: out.nCreated, postIds: out.postIds });
    await pruneAudit(client, token.workspaceId);
    await client.query("commit");
    return { kind: "done", response: out.response };
  } catch {
    if (begun) await client.query("rollback").catch(() => {});
    // The call was accepted and failed: leave a row saying so (best effort, on its own, never with the error's text).
    await writeAudit(pool, { workspaceId: token.workspaceId, tokenId: token.id, tool: info.tool, ok: false, code: "internal_error" }).catch(() => {});
    return { kind: "error" };
  } finally {
    client.release();
  }
}
