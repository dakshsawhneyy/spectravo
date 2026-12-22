// What the settings screen says (M6, S-146). Pure: no database, no environment of its own (the caller passes what it read).
//
// Three things only: time zone, alert channel, connected accounts. Nothing here ever carries a secret: an account row has a platform, a
// label, a status and a date; the alert words name a channel, never a topic, a URL or a token.
import { platformName } from "@/lib/platform-name";
import { CONNECTABLE_NOW } from "@/lib/platform-status";
import { COUNTDOWN_PLATFORMS, endDateText, endsInText, loginCountdown } from "@/lib/connections-countdown";
import { missedGraceSeconds } from "@/lib/schedule-policy";
import { formatInZone, isValidTimeZone } from "@/lib/schedule-time";
import { PLATFORM_IDS, type PlatformId } from "@/platforms/rules";

// ---- time zone ------------------------------------------------------------------------------------------------------

// The browser's own list (Intl.supportedValuesOf) still names a few zones the way they were spelled years ago: it offers Asia/Calcutta and
// no Asia/Kolkata, which is the first place anybody in India looks. These are the current names of the zones whose old spelling the list
// uses. Both spellings are the same zone, so nothing is converted in the data: this only decides which name the person sees and picks.
const CURRENT_NAME: Record<string, string> = {
  "Asia/Calcutta": "Asia/Kolkata",
  "Asia/Katmandu": "Asia/Kathmandu",
  "Asia/Saigon": "Asia/Ho_Chi_Minh",
  "Asia/Rangoon": "Asia/Yangon",
  "Europe/Kiev": "Europe/Kyiv",
  "Pacific/Enderbury": "Pacific/Kanton",
  "America/Godthab": "America/Nuuk",
  "Atlantic/Faeroe": "Atlantic/Faroe",
  "America/Buenos_Aires": "America/Argentina/Buenos_Aires",
  "America/Catamarca": "America/Argentina/Catamarca",
  "America/Cordoba": "America/Argentina/Cordoba",
  "America/Jujuy": "America/Argentina/Jujuy",
  "America/Mendoza": "America/Argentina/Mendoza",
  "America/Indianapolis": "America/Indiana/Indianapolis",
  "America/Louisville": "America/Kentucky/Louisville",
  // The list also offers these (found with Intl.supportedValuesOf on Node 22, S-157): Africa/Asmera is the one the Skeptic saw in the select.
  "Africa/Asmera": "Africa/Asmara",
  "America/Coral_Harbour": "America/Atikokan",
  "Pacific/Truk": "Pacific/Chuuk",
  "Pacific/Ponape": "Pacific/Pohnpei",
};

/** The name to show for a zone: its current spelling when the runtime knows it, else the name as given. */
export function currentZoneName(zone: string): string {
  const modern = CURRENT_NAME[zone];
  return modern && isValidTimeZone(modern) ? modern : zone;
}

/** Every zone name the server knows, for the list on the settings page. `UTC` and the current value are always in it. */
export function timeZoneChoices(current: string, supported: () => readonly string[] = () => Intl.supportedValuesOf("timeZone")): string[] {
  let all: string[] = [];
  try {
    all = [...supported()];
  } catch {
    all = [];
  }
  const set = new Set<string>(all.map(currentZoneName));
  set.add("UTC");
  if (isValidTimeZone(current)) set.add(currentZoneName(current));
  return [...set].sort((a, b) => a.localeCompare(b));
}

export type TimeZoneCheck = { ok: true; timeZone: string } | { ok: false; message: string };

// "Area/Place" (Asia/Kolkata, America/Argentina/Buenos_Aires, Etc/GMT+5) or UTC. The runtime would also accept "IST" or "EST", which
// are not a place and can mean two different zones (IST is India, Israel and Ireland): those are refused, never guessed.
const ZONE_SHAPE = /^(?:UTC|[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+)$/;

/** The one rule for a saved time zone: a real IANA name. Anything else is refused, never guessed. */
export function checkTimeZone(raw: unknown): TimeZoneCheck {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return { ok: false, message: "Pick a time zone." };
  if (!ZONE_SHAPE.test(value) || !isValidTimeZone(value)) return { ok: false, message: "That is not a time zone name Spectravo knows. Pick one from the list, for example Asia/Kolkata or America/New_York." };
  return { ok: true, timeZone: value };
}

// ---- alerts ---------------------------------------------------------------------------------------------------------

export type AlertWords = { on: boolean; headline: string; lines: string[] };

/**
 * `channels` = what is configured AND accepted (configuredChannels). `set` = which settings exist at all in the environment, so a
 * setting that is there but refused (a Discord address that is not https) is named instead of silently doing nothing.
 */
export function alertWords(channels: readonly ("discord" | "ntfy")[], set: { discord: boolean; ntfy: boolean }): AlertWords {
  const names = channels.map((c) => (c === "discord" ? "Discord" : "ntfy"));
  const lines: string[] = [];
  if (set.discord && !channels.includes("discord")) lines.push("DISCORD_WEBHOOK_URL is set but Spectravo ignores it: it has to be an https address.");
  if (set.ntfy && !channels.includes("ntfy")) lines.push("NTFY_TOPIC is set but Spectravo ignores it: use letters, digits, - and _ only (and an https NTFY_URL if you set one).");
  if (channels.length > 0) {
    return {
      on: true,
      headline: `Alerts go out via ${names.join(" and ")}.`,
      lines: [...lines, "You are told when a post goes live or something goes wrong. The address and topic are secrets, so they are never shown here."],
    };
  }
  return {
    on: false,
    headline: "Alerts are off. Nothing will tell you when a scheduled post goes out or fails.",
    lines: [
      ...lines,
      "To turn them on, set NTFY_TOPIC (ntfy) or DISCORD_WEBHOOK_URL (Discord) in the .env file next to Spectravo, then restart it. The README has the steps. They live in that file, not here, because they are secrets.",
    ],
  };
}

// ---- connected accounts -----------------------------------------------------------------------------------------------

export type ConnectionRow = { platform: string; accountLabel: string; status: string; statusReason: string | null; hardExpiresAt: Date | null; /** `paused` posts of this login (M5a A3); absent = not counted */ pausedPosts?: number };

export type AccountRow = {
  key: string;
  platform: PlatformId;
  name: string;
  /** amber = a login with 7 days or less left (M5a A4); red is "bad" (1 day left, ended, stopped). */
  kind: "ok" | "bad" | "none" | "soon" | "amber";
  /** "Connected as @you.bsky.social" */
  headline: string;
  line: string | null;
  link: { href: string; text: string } | null;
};

const shownHandle = (platform: PlatformId, label: string) => (platform === "linkedin" ? label : `@${label.replace(/^@/, "")}`);

const postsWord = (n: number) => (n === 1 ? "1 post is" : `${n} posts are`);

/**
 * The card of a platform whose login has an end date a person must act on (LinkedIn, design 5a). Same shape as every other row:
 * "Connected as Asha Rao." then "Login ends in 41 days (Mon, 1 Feb 2027, 14:20 IST). ...". Amber from 7 days left, red from 1 day, "Reconnect" once it ended.
 * `now` is passed in so a test fixes the clock.
 */
function countdownRow(p: PlatformId, c: ConnectionRow, key: string, name: string, timeZone: string, now: Date): AccountRow {
  const reconnect = { href: `/connect/${p}`, text: `Reconnect ${name}` };
  const cd = loginCountdown({ status: c.status, hardExpiresAt: c.hardExpiresAt, now, timeZone });
  const who = shownHandle(p, c.accountLabel);
  if (cd.kind === "ended") {
    const paused = c.pausedPosts && c.pausedPosts > 0 ? ` ${postsWord(c.pausedPosts)} paused and waiting for it. A post that is more than ${Math.round(missedGraceSeconds() / 60)} minutes past its time when you reconnect becomes Missed: it is never sent late.` : "";
    const datePassed = cd.ends !== null && cd.ends.getTime() <= now.getTime();
    // Three honest cases: the platform refused the login (we do not know why, so no date is claimed); the end date passed; stopped some other way (revoked).
    if (c.statusReason === "token_rejected") {
      return { key, platform: p, name, kind: "bad", headline: `${name} stopped accepting the login for ${who}`, line: `The saved ${name} login no longer works, so nothing is sent there.${paused} Reconnect it to send again.`, link: reconnect };
    }
    if (datePassed && cd.ends) {
      return { key, platform: p, name, kind: "bad", headline: `Login ended for ${who}`, line: `The ${name} login ended on ${endDateText(cd.ends, timeZone)}.${paused} Reconnect it to send again.`, link: reconnect };
    }
    return { key, platform: p, name, kind: "bad", headline: `Login stopped for ${who}`, line: `The saved ${name} login no longer works, so nothing is sent there.${paused} Reconnect it to send again.`, link: reconnect };
  }
  if (cd.kind === "no_date") {
    return { key, platform: p, name, kind: "ok", headline: `Connected as ${who}`, line: `${name} did not say when this login ends, so there is no countdown.`, link: { href: `/connect/${p}`, text: "Manage" } };
  }
  const base = `${endsInText(cd, timeZone)}.`;
  if (cd.kind === "ok") {
    return { key, platform: p, name, kind: "ok", headline: `Connected as ${who}`, line: `${base} You can reconnect any time with one button.`, link: { href: `/connect/${p}`, text: "Manage" } };
  }
  return {
    key, platform: p, name, kind: cd.kind === "amber" ? "amber" : "bad",
    headline: `Connected as ${who}`,
    line: `${base} Reconnect before then, or posts due after it will be paused.`,
    link: reconnect,
  };
}

/** What a platform can do from here, so the page can say "Connect LinkedIn" while the composer's own switch (CONNECTABLE_NOW) still says "coming soon". */
export type AccountOptions = { now?: Date; canConnect?: (p: PlatformId) => boolean };

/** One row per connected account, then one row for every platform with none (so the list always says where each platform stands). */
export function accountRows(connections: readonly ConnectionRow[], timeZone: string, opts: AccountOptions = {}): AccountRow[] {
  const rows: AccountRow[] = [];
  const now = opts.now ?? new Date();
  const canConnect = opts.canConnect ?? ((p: PlatformId) => CONNECTABLE_NOW[p]);
  for (const p of PLATFORM_IDS) {
    const mine = connections.filter((c) => c.platform === p);
    const name = platformName(p);
    for (const [i, c] of mine.entries()) {
      const manage = p === "bluesky" ? { href: "/#connect", text: c.status === "active" ? "Manage on the Posts page" : "Reconnect on the Posts page" } : { href: `/connect/${p}`, text: c.status === "active" ? "Manage" : `Reconnect ${name}` };
      if (COUNTDOWN_PLATFORMS.includes(p)) {
        rows.push(countdownRow(p, c, `${p}-${i}`, name, timeZone, now));
      } else if (c.status === "active") {
        rows.push({
          key: `${p}-${i}`,
          platform: p,
          name,
          kind: "ok",
          headline: `Connected as ${shownHandle(p, c.accountLabel)}`,
          line: c.hardExpiresAt ? `This login ends on ${formatInZone(c.hardExpiresAt, timeZone)}. Spectravo warns you before then.` : null,
          link: manage,
        });
      } else {
        rows.push({
          key: `${p}-${i}`,
          platform: p,
          name,
          kind: "bad",
          headline: `Login stopped for ${shownHandle(p, c.accountLabel)}`,
          line: `The saved ${name} login no longer works, so nothing is sent there. Reconnect it to send again.`,
          link: manage,
        });
      }
    }
    if (mine.length === 0) {
      if (canConnect(p)) {
        rows.push({
          key: `${p}-none`,
          platform: p,
          name,
          kind: "none",
          headline: "Not connected",
          line: `Nothing is sent to ${name} until you connect it. You can still write for it and copy the text.`,
          link: p === "bluesky" ? { href: "/#connect", text: `Connect ${name}` } : { href: `/connect/${p}`, text: `Connect ${name}` },
        });
      } else {
        rows.push({ key: `${p}-soon`, platform: p, name, kind: "soon", headline: "Coming soon", line: `Spectravo cannot post to ${name} yet. You can still write for it and copy the text.`, link: null });
      }
    }
  }
  return rows;
}

/** The words after a save or a refusal on the settings page. */
export const SETTINGS_NOTICES: Record<string, { good: boolean; text: string }> = {
  tz_saved: { good: true, text: "Time zone saved. The Week screen now shows its times in it. Posts you already scheduled keep the time zone they were scheduled in." },
  tz_bad: { good: false, text: "That is not a time zone name Spectravo knows. Pick one from the list, for example Asia/Kolkata or America/New_York. Nothing was changed." },
};
