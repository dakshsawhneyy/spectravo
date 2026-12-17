// Saving the time zone (M6, S-146). Lives outside the Server Action file so a test can run it on a real database.
import { getPool } from "@/lib/db";
import { checkTimeZone } from "@/lib/settings-view";

/** Returns false (and changes nothing) when the name is not a real time zone. Only the signed-in user's own row can change. */
export async function saveTimeZone(who: { userId: string; workspaceId: string }, raw: unknown): Promise<boolean> {
  const check = checkTimeZone(raw);
  if (!check.ok) return false;
  const r = await getPool().query("update users set timezone = $3, updated_at = now() where id = $1 and workspace_id = $2", [who.userId, who.workspaceId, check.timeZone]);
  return (r.rowCount ?? 0) === 1;
}
