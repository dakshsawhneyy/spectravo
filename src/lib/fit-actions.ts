import { platformName, type ComposerModel } from "@/lib/composer-model";
import { acceptFit, undoFit } from "@/lib/fit-model";
import type { PlatformId } from "@/platforms/rules/common";
import { fit, splitThread, type FitResult, type ThreadResult } from "@/platforms/rules/fit";

// The steps of "Suggest a fit" and the thread preview (S5b), as plain functions with no React in them, so each rule is a test that calls
// the function (S-128 F3: these used to sit inside the hook, where only a pattern-matching test could see them).
//   - a suggestion is made when a button is pressed (openSuggestion) and changes NOTHING;
//   - Accept (acceptSuggestion) is the only step that writes a suggestion into a platform's text: that ONE platform, only while the box still
//     holds the text the suggestion was made from, and it always leaves an Undo button on its message;
//   - Undo gives the earlier text back, once, and refuses (and says so) when the person typed since.
// The hook (components/composer/use-fit.ts) only connects these to React state, the server log and the screen.

/** The log row of a suggestion, still being written (null = it could not be written: the suggestion shows anyway). */
export type LogId = Promise<string | null> | null;

export type OpenSuggestion =
  | { kind: "fit"; platform: PlatformId; base: string; n: number; result: FitResult; logId: LogId }
  /** `parts` = the texts as they are now (the person may edit them before copying; nothing here is saved or posted) */
  | { kind: "thread"; platform: PlatformId; base: string; n: number; result: ThreadResult; parts: string[]; logId: LogId };

/** What the steps need from the screen. The hook passes functions that always read the newest values (an Undo is clicked many seconds later). */
export type FitEnv = {
  model(): ComposerModel;
  update(m: ComposerModel): void;
  /** the platform whose box is on screen */
  picked(): PlatformId | null;
  toast(msg: string, action?: { label: string; run: () => void }): number;
  closeToast(id: number): void;
  focusBox(): void;
  /** write the person's answer into the log (best effort, silent) */
  resolveLog(logId: LogId, status: "accepted" | "dismissed" | "shown"): void;
  /** write the suggestion into the log (best effort, silent); resolves to the row's id */
  record(platform: PlatformId, kind: "fit" | "thread", base: string): Promise<string | null>;
};

/** The parts the person edited, kept while the text they were made from stays the same (S-128 F10), so closing the panel loses nothing. */
export type PartsMemory = { platform: PlatformId; base: string; parts: string[] } | null;

/** The edits to remember when this panel closes: only a thread whose parts were changed by hand. */
export function rememberEdits(o: OpenSuggestion | null): PartsMemory {
  if (!o || o.kind !== "thread" || o.result.kind !== "thread") return null;
  const made = o.result.parts.map((p) => p.text);
  const edited = o.parts.length !== made.length || o.parts.some((t, i) => t !== made[i]);
  return edited ? { platform: o.platform, base: o.base, parts: o.parts } : null;
}

/**
 * Make the suggestion for what is in that platform's box right now. Asked for by a button press, never by typing, never silently applied:
 * this makes the suggestion and (best effort) logs it, and does not touch the text.
 */
export function openSuggestion(env: FitEnv, platform: PlatformId, kind: "fit" | "thread", n: number, memory: PartsMemory = null): OpenSuggestion {
  const base = env.model().tabs[platform].body;
  if (kind === "fit") {
    const result = fit(base, platform);
    return { kind, platform, base, n, result, logId: result.kind === "suggestion" ? env.record(platform, "fit", base) : null };
  }
  const result = splitThread(base, platform);
  const made = result.kind === "thread" ? result.parts.map((x) => x.text) : [];
  const keep = memory && memory.platform === platform && memory.base === base && memory.parts.length === made.length;
  return { kind, platform, base, n, result, parts: keep ? memory.parts : made, logId: result.kind === "thread" ? env.record(platform, "thread", base) : null };
}

/**
 * Accept: put the suggested text in that ONE platform's box (the main text and the other platforms are not touched) and leave an Undo.
 * Returns false when nothing was applied: not a suggestion, the box already left, or the text changed after the suggestion was made.
 */
export function acceptSuggestion(env: FitEnv, o: OpenSuggestion): boolean {
  if (o.kind !== "fit" || o.result.kind !== "suggestion") return false;
  const p = o.platform;
  if (env.model().tabs[p].body !== o.base) return false; // the text changed after the suggestion was made: Accept would be a different change
  // S-130 N3 (defence in depth): do not trust `o.base` alone. The rules give the same answer for the same text, so ask them again about the
  // text that is in the box NOW; if that is not the suggestion in front of the person, it was made from other text and is not applied.
  const now = fit(env.model().tabs[p].body, p);
  if (now.kind !== "suggestion" || now.text !== o.result.text) return false;
  const a = acceptFit(env.model(), p, o.result.text);
  if (!a) return false;
  env.update(a.model);
  env.resolveLog(o.logId, "accepted");
  let used = false;
  const id = env.toast(`Fitted for ${platformName(p)}. Your main text and the other platforms are unchanged.`, {
    label: "Undo",
    run: () => {
      if (used) return;
      used = true;
      env.closeToast(id);
      const r = undoFit(env.model(), p, a.accepted, a.before);
      if (!r.ok) {
        env.toast(r.reason === "changed" ? `Not undone: you changed the ${platformName(p)} text since. Nothing was overwritten.` : `Not undone: ${platformName(p)} already left the composer.`);
        return;
      }
      env.update(r.model);
      env.resolveLog(o.logId, "shown");
      env.toast(`Undone. ${platformName(p)} has its earlier text again.`);
      // the Undo button is gone now: the cursor goes back to the box (only when that platform's box is still the one on screen)
      if (env.picked() === p) env.focusBox();
    },
  });
  env.focusBox();
  return true;
}
