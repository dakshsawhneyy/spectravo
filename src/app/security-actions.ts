"use server";

// The Server Actions behind the 2FA panel on /security (S-136 step 7). Like every action in this app they check the session THEMSELVES, and
// turning 2FA on or off also needs the account PASSWORD again (a hijacked session alone cannot lock the owner out with its own authenticator
// or switch the protection off); a wrong password here is counted in the same buckets as a wrong password at sign-in. Answers are fixed
// sentences (src/lib/security-panel.ts).
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { confirmPassword, currentSessionHash, getCurrentUser, presentedKnownCookie, signOutEverywhere } from "@/lib/auth";
import { clientAddress } from "@/lib/login-limit";
import { PANEL_MESSAGES, type PanelState } from "@/lib/security-panel";
import { beginSetup, cancelSetup, confirmSetup, pendingSetup, turnOff, twoFactorState, unusedRecoveryCodes } from "@/lib/two-factor";

const text = (f: FormData, name: string) => String(f.get(name) ?? "");
const say = (state: PanelState["state"], message: keyof typeof PANEL_MESSAGES, extra: Partial<PanelState> = {}): PanelState => ({ state, message: PANEL_MESSAGES[message], ok: false, ...extra });

async function context(user: { userId: string; workspaceId: string; email: string }) {
  return { who: { userId: user.userId, workspaceId: user.workspaceId, email: user.email }, address: clientAddress(await headers()) };
}

/** "Turn on two-factor sign-in": makes a fresh secret and shows it. Nothing is switched on until a code from the app is confirmed. */
export async function startTwoFactorAction(): Promise<PanelState> {
  const user = await getCurrentUser();
  const s = user ? await context(user) : null;
  if (!s) return say("off", "signed_out");
  const r = await beginSetup(s.who);
  if (!r.ok) return say("on", "already_on", { unused: await unusedRecoveryCodes(s.who.userId, s.who.workspaceId) });
  return { state: "pending", secret: r.secret, uri: r.uri, ok: true };
}

/** Abandons a setup that is not finished (nothing was switched on, so no password is needed). */
export async function cancelTwoFactorSetupAction(): Promise<PanelState> {
  const user = await getCurrentUser();
  const s = user ? await context(user) : null;
  if (!s) return say("off", "signed_out");
  if ((await twoFactorState(s.who.userId, s.who.workspaceId)) === "pending") await cancelSetup(s.who);
  return { state: "off", ok: true };
}

/** The password and the first code from the app: switches 2FA on and returns the recovery codes, once. */
export async function confirmTwoFactorAction(_prev: PanelState, form: FormData): Promise<PanelState> {
  const user = await getCurrentUser();
  const s = user ? await context(user) : null;
  if (!s) return say("off", "signed_out");
  const pending = await pendingSetup(s.who);
  if (!pending) return say(await twoFactorState(s.who.userId, s.who.workspaceId), "not_pending");
  const keep = { secret: pending.secret, uri: pending.uri };
  const pw = await confirmPassword(s.who.email, text(form, "password"), s.address, undefined, await presentedKnownCookie());
  if (!pw.ok) return say("pending", pw.why === "locked" ? "locked" : "wrong_password", keep);
  const r = await confirmSetup(s.who, text(form, "code"), await currentSessionHash());
  if (!r.ok) return say(r.reason === "no_pending" ? "off" : "pending", r.reason === "no_pending" ? "not_pending" : "bad_code", r.reason === "no_pending" ? {} : keep);
  return { state: "on", recoveryCodes: r.recoveryCodes, unused: r.recoveryCodes.length, ok: true };
}

/** The password and a code (from the app, or a recovery code): switches 2FA off. */
export async function disableTwoFactorAction(_prev: PanelState, form: FormData): Promise<PanelState> {
  const user = await getCurrentUser();
  const s = user ? await context(user) : null;
  if (!s) return say("off", "signed_out");
  const state = await twoFactorState(s.who.userId, s.who.workspaceId);
  if (state !== "on") return say(state, "not_pending");
  const unused = await unusedRecoveryCodes(s.who.userId, s.who.workspaceId);
  const pw = await confirmPassword(s.who.email, text(form, "password"), s.address, text(form, "code"), await presentedKnownCookie());
  if (!pw.ok) return say("on", pw.why === "locked" ? "locked" : pw.why === "bad_code" ? "bad_code" : "wrong_password", { unused });
  await turnOff(s.who, await currentSessionHash());
  return { state: "off", message: PANEL_MESSAGES.turned_off, ok: true };
}

/**
 * "Sign out everywhere": ends every session of the signed-in person (this browser's too) and every known-browser cookie, then goes to the sign-in
 * screen. No password is asked: it only ever makes the account SAFER (everybody, the owner included, signs in again), and a hijacked session that
 * uses it only signs itself out as well. Called by a plain form, so the proxy's CSRF check (src/proxy.ts) is what keeps another site from posting it.
 */
export async function signOutEverywhereAction(): Promise<void> {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  await signOutEverywhere({ userId: user.userId, workspaceId: user.workspaceId });
  redirect("/");
}
