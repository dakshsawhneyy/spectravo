import { editTab, isDraftTab, setMode, type ComposerModel } from "@/lib/composer-model";
import type { PlatformId } from "@/platforms/rules/common";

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
