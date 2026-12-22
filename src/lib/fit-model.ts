import { editTab, isDraftTab, setMode, type ComposerModel } from "@/lib/composer-model";
import type { PlatformId } from "@/platforms/rules/common";
import { canThread, overLength } from "@/platforms/rules/fit";

// What Accept and Undo do to the composer's data (S5b). Pure, so every rule is a plain test.
//   Accept: ONE platform's box gets the suggested text (so that platform stops following the main text, like any edit in its box).
//           The main text, every other platform and the send switches are untouched.
//   Undo:   gives that platform back exactly what it had (its text AND whether it followed the main text), but only while the box still
//           holds the text that was accepted: if the person typed since, Undo refuses instead of throwing their typing away.

export type TabBefore = { body: string; linked: boolean };

export type Accepted = { model: ComposerModel; before: TabBefore; accepted: string };

export function acceptFit(m: ComposerModel, platform: PlatformId, text: string): Accepted | null {
  const t = m.tabs[platform];
  if (!isDraftTab(t)) return null; // already scheduled or sent: nothing to edit
  const before: TabBefore = { body: t.body, linked: t.linked };
  return { model: editTab(setMode(m, "fit"), platform, text).model, before, accepted: text };
}

export type Undone = { ok: true; model: ComposerModel } | { ok: false; reason: "changed" | "gone" };

export function undoFit(m: ComposerModel, platform: PlatformId, accepted: string, before: TabBefore): Undone {
  const t = m.tabs[platform];
  if (!isDraftTab(t)) return { ok: false, reason: "gone" };
  if (t.body !== accepted) return { ok: false, reason: "changed" };
  // a tab that followed the main text follows it again, as the main text is NOW (it may have changed since)
  return { ok: true, model: { ...m, tabs: { ...m.tabs, [platform]: { ...t, body: before.linked ? m.main : before.body, linked: before.linked } } } };
}

// ---- what the buttons under a platform's box look like (S5b; S-128 F5 and F6) ---------------------------------------------------

/**
 * "Split into a thread": is the button DRAWN, and can it be PRESSED?
 *   drawn   = this platform has threads (Threads only once its account is connected). Never depends on the text: a button that appears
 *             and disappears while the person types makes the line under the box change height, and the page jumps (S-115/S-116 rule).
 *   pressed = the platform's box can still change AND the text has a length problem on this platform: over the character limit, or (Bluesky)
 *             over the byte limit. A text of 150 family emoji is 168 characters and 3,768 bytes: it needs a thread although the counter says "fits".
 */
export function threadOffer(platform: PlatformId, connected: boolean, text: string, readOnly: boolean): { shown: boolean; enabled: boolean } {
  const shown = canThread(platform) && (platform !== "threads" || connected);
  const o = overLength(platform, text);
  return { shown, enabled: shown && !readOnly && (o.chars > 0 || o.bytes > 0) };
}

/** The part of FitArea's props that comes from the data (the callbacks come from use-fit.ts). The composer spreads this and adds nothing of its own. */
export function fitAreaState(platform: PlatformId, tab: { body: string; connected: boolean }, readOnly: boolean) {
  const offer = threadOffer(platform, tab.connected, tab.body, readOnly);
  return { platform, text: tab.body, readOnly, canSplit: offer.shown, splitEnabled: offer.enabled };
}
