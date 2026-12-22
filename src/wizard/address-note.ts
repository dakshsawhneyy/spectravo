// The "address" box for an install that was made before 127.0.0.1 became the default (design 4c, decision D11, "existing installs").
//
// Nothing is rewritten for the person: an install that uses the old default (http://localhost:<port>) keeps working as it is, and
// the wizard offers three lines to copy when they want to switch. The box never blocks Connect (the origin guard and the saved-address check
// do that, and only when something would really fail).
//
// What is and is not known (work/builder/a0-facts.md, design 4c): X's documentation names http://127.0.0.1 for local use; which address LinkedIn
// accepts was NOT recorded by the live check (F19), so for LinkedIn the box says "not confirmed" and never promises either address works.
import { parseAppBaseUrl } from "@/lib/oauth/origin";

export type AddressBox = { title: string; why: string; lines: string[] };

/** The box, or null when APP_BASE_URL is not the old localhost default (already 127.0.0.1, a custom value, unset or unusable: other messages cover those). */
export function oldAddressBox(appBaseUrl: string | undefined | null, platformName: string): AddressBox | null {
  const parsed = parseAppBaseUrl(appBaseUrl);
  if (!parsed.ok) return null;
  const u = parsed.url;
  if (u.protocol !== "http:" || u.hostname !== "localhost") return null;
  const port = u.port || "80";
  const next = `http://127.0.0.1:${port}`;
  const why =
    platformName === "X"
      ? "New installs of Spectravo use 127.0.0.1, which is the address X's documentation names for running on your own computer. This copy still uses the older localhost address."
      : `New installs of Spectravo use 127.0.0.1 so that one address can serve every platform. This copy still uses the older localhost address. Whether ${platformName} accepts 127.0.0.1 is not confirmed yet; the first real connect will show it. Switching is optional.`;
  return {
    title: "This copy of Spectravo still uses the older address",
    why: `${why} Your posts and saved logins are not touched. If you switch, also change the address in ${platformName}'s settings to the new one.`,
    lines: [
      `Open the .env file next to Spectravo and change the APP_BASE_URL= line to: APP_BASE_URL=${next}`,
      "Run: docker compose up -d   (this restarts Spectravo; your data and saved logins stay)",
      `Open ${next} in your browser and sign in once more (your sign-in does not move from localhost).`,
    ],
  };
}

/**
 * `.env` is only read when Spectravo starts, so "restart Spectravo" needs the command for a person who does not know it (S-169 L5). Shown under the
 * "APP_BASE_URL is not set / not a plain web address" messages (their text lives in src/lib/oauth/messages.ts, which A4 does not edit). It says only
 * what the command is for; it makes no promise about data (the box above says that, and it is ASSUMED standard compose behaviour, not run).
 */
export const RESTART_HELP = "To restart Spectravo after changing .env, run this in the folder where you installed it: docker compose up -d";
