// The fixed short codes that travel in /connect/<platform>?e=<code>, and the plain sentence for each (design 4d, 8d).
//
// A redirect carries ONLY a code from this list: never text that came from the platform (an error description can echo a credential)
// and never anything the visitor typed. The page looks the code up here with `Object.hasOwn`, so a crafted `?e=constructor` shows
// nothing. Sentences that name the platform take its display name from platformName().
import { platformName } from "@/lib/platform-name";

export const CONNECT_CODES = [
  "login",
  "state",
  "denied",
  "keys",
  "no_app",
  "code_expired",
  "unreachable",
  "rejected",
  "wrong_account",
  "already_connected",
  "unavailable",
  "callback_changed",
  "non_loopback",
  "origin_mismatch",
  "no_base_url",
  "bad_base_url",
  "bad_keys",
  "keys_saved",
  "callback_acknowledged",
] as const;
export type ConnectCode = (typeof CONNECT_CODES)[number];

/** Good news, shown without the red styling. */
export const CONNECT_OK_CODES = new Set<string>(["keys_saved", "callback_acknowledged"]);

export function connectMessage(code: string | undefined, platform: string): string | undefined {
  if (code === undefined || !(CONNECT_CODES as readonly string[]).includes(code)) return undefined;
  const name = platformName(platform);
  const text: Record<ConnectCode, string> = {
    login: "Sign in to Spectravo in this same browser, then press Connect again.",
    state: "This sign-in link is too old, was already used, or was opened in another browser. Start again.",
    denied: `You cancelled on ${name}. Nothing was saved.`,
    keys: `${name} did not accept the Client ID and Secret. Check what you pasted, save them again and try again.`,
    no_app: `Save your ${name} app's Client ID and Secret first. Nothing was changed.`,
    code_expired: `${name}'s one-time code ran out before Spectravo could use it. Press Connect again.`,
    unreachable: `Spectravo could not reach ${name}. Nothing was saved. Press Connect again.`,
    rejected: `${name} refused the sign-in. Nothing was saved.`,
    wrong_account:
      `You signed in to a different ${name} account than the one Spectravo is connected to. Nothing changed. ` +
      "Sign in as the connected account (switching account is not possible yet).",
    already_connected: `${name} is already connected to this Spectravo. Nothing was saved. Reload this page.`,
    unavailable: `Connecting ${name} is not available in this version of Spectravo yet.`,
    callback_changed:
      `The address ${name} must call back to has changed since you saved your keys. Update it in ${name}'s developer portal, then say so below. ` +
      "Connect stays blocked until you do, because a callback that does not match is refused.",
    non_loopback:
      "Spectravo is set up to be reached from the internet, but its login is basic: failed sign-ins are rate limited, but there is no password reset (see docs/security.md). " +
      "Use the SSH tunnel below. Connect is blocked on a public address.",
    origin_mismatch: "You opened Spectravo at one address, but the platform must call back to another. Your login only exists on the address you signed in at.",
    no_base_url: "APP_BASE_URL is not set. Set it in your .env file (for example http://127.0.0.1:3000), restart Spectravo, and come back.",
    bad_base_url: "APP_BASE_URL is not a plain web address (like http://127.0.0.1:3000, with no path). Fix it in your .env file and restart Spectravo.",
    bad_keys: "That Client ID or Secret does not look right (empty, has a space or a quote, or is far too long). Paste it again, exactly as the platform shows it.",
    keys_saved: "Saved. The Client Secret is stored encrypted and is never shown again.",
    callback_acknowledged: "Thanks. Connect works again.",
  };
  return text[code as ConnectCode];
}
