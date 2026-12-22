// Saving the time zone (M6, S-146). Lives outside the Server Action file so a test can run it on a real database.
import { getPool } from "@/lib/db";
import { checkTimeZone, currentZoneName } from "@/lib/settings-view";

/** Returns false (and changes nothing) when the name is not a real time zone. Only the signed-in user's own row can change. */
export async function saveTimeZone(who: { userId: string; workspaceId: string }, raw: unknown): Promise<boolean> {
  const check = checkTimeZone(raw);
  if (!check.ok) return false;
  // updated_at is bumped on purpose: it is how adoptBrowserTimeZone below knows this person has saved a time zone (even "UTC").
  const r = await getPool().query("update users set timezone = $3, updated_at = now() where id = $1 and workspace_id = $2", [who.userId, who.workspaceId, check.timeZone]);
  return (r.rowCount ?? 0) === 1;
}

/**
 * First sign-in (S-157, Daksh approved 18 Dec): a new account is on the schema default (UTC), so the Week screen would show an Indian
 * first-timer the wrong clock. The browser says its zone (Intl.DateTimeFormat().resolvedOptions().timeZone); this takes it ONCE.
 *
 * Only when BOTH hold, checked in the one UPDATE (so two tabs cannot race):
 *   - timezone is still 'UTC' (the schema default), and
 *   - updated_at = created_at: nothing has saved this row since it was created. saveTimeZone bumps updated_at, so someone who chose a
 *     zone in Settings, even UTC itself, is never overwritten. (No migration: the two timestamps are the "has never saved" flag.)
 * The name must pass the same check Settings uses (checkTimeZone); an unknown or odd value changes nothing. "UTC" changes nothing.
 * Does not touch updated_at, so the account still counts as "never saved" until the person picks a zone themselves.
 * Returns true only when it changed the row.
 */
export async function adoptBrowserTimeZone(who: { userId: string; workspaceId: string }, raw: unknown): Promise<boolean> {
  const check = checkTimeZone(raw);
  if (!check.ok) return false;
  const zone = currentZoneName(check.timeZone);
  if (zone === "UTC") return false;
  const r = await getPool().query(
    "update users set timezone = $3 where id = $1 and workspace_id = $2 and timezone = 'UTC' and updated_at = created_at",
    [who.userId, who.workspaceId, zone],
  );
  return (r.rowCount ?? 0) === 1;
}
