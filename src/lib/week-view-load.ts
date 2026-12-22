// What the calendar reads beyond the week list's own rows (S-188). The rows themselves come from loadWeek (src/lib/week-load.ts): the SAME query the list
// uses, given the days on screen as its window, so the grid and the list cannot disagree about which posts there are.
// This file adds ONE read: the date a LinkedIn login ends. Read-only, limited to the signed-in workspace.
import { getPool } from "@/lib/db";
import { COUNTDOWN_PLATFORMS } from "@/lib/connections-countdown";
import type { LoginEnd } from "@/lib/week-view-calendar";

/** The connections of the platforms whose login has an end date (today only LinkedIn). Never the login itself: platform, status and the date. */
export async function loadLoginEnds(workspaceId: string): Promise<LoginEnd[]> {
  const r = await getPool().query(
    "select platform, status, hard_expires_at from connections where workspace_id = $1 and platform = any($2::text[]) order by platform, id",
    [workspaceId, [...COUNTDOWN_PLATFORMS]],
  );
  return r.rows.map((x) => ({
    platform: x.platform as string,
    status: x.status as string,
    hardExpiresAt: x.hard_expires_at ? new Date(x.hard_expires_at) : null,
  }));
}
