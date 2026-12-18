// What the 2FA panel on /security shows and says. Pure (no server code), shared by the Server Actions and the client component.
// Every message is a fixed sentence: nothing typed by the person, and no secret, is ever put into one.

export type PanelState = {
  /** off = not set up, pending = secret shown and waiting for the first code, on = signed in with a code from now on */
  state: "off" | "pending" | "on";
  /** Only while pending: the secret to type into the authenticator app, and the address some apps open directly. */
  secret?: string;
  uri?: string;
  /** Only in the answer to a successful confirm: shown ONCE. */
  recoveryCodes?: string[];
  /** Only when on: how many recovery codes are left. */
  unused?: number;
  message?: string;
  ok?: boolean;
};

export const PANEL_MESSAGES = {
  wrong_password: "That password is not right.",
  bad_code: "That code did not work. Check that your phone's clock is correct and type the newest code.",
  locked: "Too many attempts. Wait about 15 minutes and try again.",
  not_pending: "Setup was not started (or is already finished). Start it again.",
  already_on: "Two-factor sign-in is already on. Turn it off first if you want a new secret.",
  turned_off: "Two-factor sign-in is off.",
  signed_out: "You were signed out. Reload the page and sign in again.",
  invalid: "That request was not valid. Reload the page and try again.",
} as const;

/** "ABCD EFGH ..." in groups of four, easier to read and to type. */
export const groupSecret = (secret: string) => secret.match(/.{1,4}/g)?.join(" ") ?? secret;
