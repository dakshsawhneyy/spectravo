import Link from "next/link";
import { getCurrentUser } from "@/lib/auth";
import { bannerItems, type BannerItem } from "@/lib/connections-banner";
import { COUNTDOWN_PLATFORMS } from "@/lib/connections-countdown";
import { getPool } from "@/lib/db";
import { isValidTimeZone } from "@/lib/schedule-time";

/** The words of the banner, as markup. Separate from the database reading so a test can render it. */
export function ExpiryBannerView({ items }: { items: readonly BannerItem[] }) {
  if (items.length === 0) return null;
  return (
    <div className="expiry-banner" data-testid="expiry-banner">
      {items.map((i) => (
        <p key={i.platform} className={`alert ${i.tone === "red" ? "bad" : "warn"}`} role={i.tone === "red" ? "alert" : "status"} data-tone={i.tone}>
          <span>{i.text} <Link href={i.link.href}>{i.link.text}</Link></span>
        </p>
      ))}
    </div>
  );
}

/** The items to show; any failure is an empty list (the banner is a courtesy, never a reason for a page to break). */
async function readItems(): Promise<BannerItem[]> {
  try {
    const user = await getCurrentUser();
    if (!user) return [];
    const pool = getPool();
    const c = await pool.query(
      "select platform, status, status_reason, hard_expires_at from connections where workspace_id = $1 and platform = any($2::text[])",
      [user.workspaceId, [...COUNTDOWN_PLATFORMS]],
    );
    if (c.rows.length === 0) return [];
    const paused = await pool.query(
      "select c.platform, count(*)::int as n from post_variants v join connections c on c.id = v.connection_id and c.workspace_id = v.workspace_id where v.workspace_id = $1 and v.status = 'paused' group by c.platform",
      [user.workspaceId],
    );
    const pausedBy = new Map<string, number>(paused.rows.map((x) => [x.platform as string, Number(x.n)]));
    const z = await pool.query("select timezone from users where id = $1 and workspace_id = $2", [user.userId, user.workspaceId]);
    const stored = (z.rows[0]?.timezone as string | undefined) ?? "UTC";
    return bannerItems(
      c.rows.map((x) => ({
        platform: x.platform as string,
        status: x.status as string,
        statusReason: (x.status_reason as string | null) ?? null,
        hardExpiresAt: x.hard_expires_at ? new Date(x.hard_expires_at) : null,
        pausedPosts: pausedBy.get(x.platform as string) ?? 0,
      })),
      new Date(),
      isValidTimeZone(stored) ? stored : "UTC",
    );
  } catch {
    return [];
  }
}

/**
 * On every signed-in page, above the page's own content (design 5a): from 7 days before a LinkedIn login ends, and after it has ended.
 * DISPLAY ONLY (M5a A4): it reads two things (this person's connections of the platforms that have an end date, and how many posts wait paused)
 * and writes nothing. It is NOT the push alert (C1). A failure here must never break the page it sits on, so any error shows nothing.
 */
export async function ExpiryBanner() {
  return <ExpiryBannerView items={await readItems()} />;
}
