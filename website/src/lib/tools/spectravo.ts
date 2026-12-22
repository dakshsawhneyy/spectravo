// The one honest line each tool page ends with, and the status sentence under it.
// The status sentence is built from the site's own "what works today" list (lib/site.ts), so it can never say more than the front page does.
import { PLATFORMS } from "~/lib/site";

export const SPECTRAVO_LINE = "Spectravo does this for you, from one calendar.";

const list = (names: string[]) => (names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

/** "Not released yet. Bluesky works today; X and LinkedIn are in progress." (from PLATFORMS in lib/site.ts) */
export function spectravoStatus(): string {
  const live = PLATFORMS.filter((p) => p.state === "live").map((p) => p.name);
  const wip = PLATFORMS.filter((p) => p.state === "wip").map((p) => p.name);
  const parts: string[] = [];
  if (live.length) parts.push(`${list(live)} ${live.length === 1 ? "works" : "work"} today`);
  if (wip.length) parts.push(`${list(wip)} ${wip.length === 1 ? "is" : "are"} in progress`);
  return `Not released yet. ${parts.join("; ")}.`;
}
