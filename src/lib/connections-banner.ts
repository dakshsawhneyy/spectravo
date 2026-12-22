// The banner for a login that is about to end or has ended (M5a slice A4, design 5a: "banner on every page from 7 days left"). Pure: no database, no clock of its own.
//
// DISPLAY ONLY. It reads what the database already holds and says it. It writes nothing, sends nothing and is NOT the push alert
// (`connection_expiring`, ntfy/Discord at 7 and 1 days) which is a separate, movable slice (C1); pausing posts when the date passes is the health job's (A3).
import { COUNTDOWN_PLATFORMS, endDateText, loginCountdown, whenWords } from "@/lib/connections-countdown";
import { platformName } from "@/lib/platform-name";

export type BannerInput = { platform: string; status: string; /** connections.status_reason: "token_rejected" = LinkedIn itself refused the login. Left out = unknown. */ statusReason?: string | null; hardExpiresAt: Date | null; pausedPosts: number };
export type BannerItem = {
  platform: string;
  /** amber = 7..2 days left, red = 1 day left or ended. */
  tone: "amber" | "red";
  text: string;
  link: { href: string; text: string };
};

/** One item per connection that needs a person soon. A login with plenty of time left (or no end date) gives nothing. */
export function bannerItems(rows: readonly BannerInput[], now: Date, timeZone: string): BannerItem[] {
  const out: BannerItem[] = [];
  for (const r of rows) {
    if (!COUNTDOWN_PLATFORMS.includes(r.platform)) continue;
    const name = platformName(r.platform);
    const c = loginCountdown({ status: r.status, hardExpiresAt: r.hardExpiresAt, now, timeZone });
    const link = { href: `/connect/${r.platform}`, text: `Reconnect ${name}` };
    if (c.kind === "amber" || c.kind === "red") {
      const when = `${whenWords(c.calendarDays)} (${endDateText(c.ends, timeZone)})`;
      out.push({
        platform: r.platform,
        tone: c.kind,
        text: `Your ${name} login ends ${when}. Reconnect before then, or posts due after it will be paused.`,
        link,
      });
    } else if (c.kind === "ended") {
      const paused = r.pausedPosts > 0 ? ` ${r.pausedPosts === 1 ? "1 post is" : `${r.pausedPosts} posts are`} paused and waiting for it.` : "";
      // The same three honest cases as the Settings card (S-169 L5): the platform refused the login (no date claimed); the end date passed; stopped some other way.
      const datePassed = c.ends !== null && c.ends.getTime() <= now.getTime();
      const said =
        r.statusReason === "token_rejected"
          ? `${name} stopped accepting your login.`
          : datePassed
            ? `Your ${name} login has ended.`
            : `Your ${name} login stopped working.`;
      out.push({ platform: r.platform, tone: "red", text: `${said}${paused} Reconnect to carry on.`, link });
    }
  }
  return out;
}
