// The keyboard of the composer (M4 S6), as one plain function so every rule is a test that calls it (the screen only asks it and acts on the answer).
//
//   Ctrl+Enter (Cmd+Enter on a Mac) .... start "Schedule": the same as the Schedule button (save what is on screen, wait for the answer, show the
//                                         saved text for review). It never posts by itself: the review window is still the last step.
//   Ctrl+1 .. Ctrl+4 ................... pick the 1st..4th platform in the list, ONLY while "Write for individual platforms" is on.
//   Alt+1 .. Alt+4 ..................... the same, for browsers that keep Ctrl+number for their own tabs (see work/builder/s130/keys.md). ONLY where Alt
//                                         types nothing: on a Mac Option+digit types a symbol and Windows Alt-codes use the number pad, so neither is ours (S-131 F2).
//
// What it never does:
//   - act while a letter is still being composed (Chinese, Japanese, Korean, Hindi ... keyboards): `isComposing`, or keyCode 229, which Safari
//     still sends for the Enter that ends a composition;
//   - act on a key held down (auto-repeat): holding Ctrl+Enter must not ask twice;
//   - take a key it does not use: for every combination it does not act on it answers `null`, and the screen must NOT call preventDefault, so
//     the browser keeps Ctrl+9, Ctrl+Shift+1, Ctrl+Alt+1 (AltGr on many keyboards types characters with it) and all of Ctrl+1..4 while the
//     switch is off.
import type { PlatformId } from "@/platforms/rules/common";

export type KeyLike = {
  key: string;
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
  keyCode?: number;
  repeat?: boolean;
};

export type KeyCtx = {
  /** a dialog (the review window, a question) is open: keys belong to it */
  dialogOpen: boolean;
  /** everything that can go has gone: there is nothing to schedule */
  nothingLeft: boolean;
  /** a Schedule / Post now / save-and-leave is already running */
  busy: boolean;
  /** "Write for individual platforms" is on */
  perPlatformOn: boolean;
  /** the platforms in the order the list shows them: key 1 = the first */
  platforms: readonly PlatformId[];
};

export type KeyAction =
  | { kind: "schedule" }
  | { kind: "pick"; platform: PlatformId; via: "ctrl" | "alt" }
  /** ours, but nothing to do right now (already running, a key held down): the screen stops the browser from adding a stray line break, nothing else */
  | { kind: "swallow" }
  | null;

/**
 * 1..9 from the physical key on the number row (so French and other layouts, where the digit needs Shift, still work), else from the character
 * (the number pad with NumLock on types "1".."9"). NOT from the number pad's own code: with NumLock off that key is End / arrow keys, and Ctrl+End
 * must stay "go to the end of the text".
 */
function digitOf(e: KeyLike): number | null {
  const m = /^Digit([1-9])$/.exec(e.code);
  if (m) return Number(m[1]);
  return /^[1-9]$/.test(e.key) ? Number(e.key) : null;
}

/**
 * The digit for the ALT variant: stricter, because Alt (Option on a Mac) is a way to TYPE characters. Only when the key typed the digit itself
 * (`key` is "3") AND it is the number row's own key (`code` is "Digit3"). So:
 *   - Mac: Option+3 types "#" or "£" (key "#", code Digit3), Option+2 types "™": left to the keyboard, nothing is picked and nothing is stopped;
 *   - Windows Alt-codes (hold Alt, type 0151 on the number pad): the pad keys have code Numpad1.. and are never a pick, so the code can be typed;
 *   - the number pad's Alt+1 is therefore not a pick either (Ctrl+pad digit still is: see digitOf).
 * (S-131 F2.)
 */
function altDigitOf(e: KeyLike): number | null {
  const m = /^Digit([1-9])$/.exec(e.code);
  return m && e.key === m[1] ? Number(m[1]) : null;
}

export function keyAction(e: KeyLike, ctx: KeyCtx): KeyAction {
  // a letter is still being composed (or this is the Enter that ends it): not ours, not the browser's to stop either
  if (e.isComposing || e.keyCode === 229 || e.key === "Process") return null;
  if (ctx.dialogOpen) return null;

  // ---- Ctrl+Enter / Cmd+Enter
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !(e.ctrlKey && e.metaKey) && !e.altKey && !e.shiftKey) {
    if (ctx.nothingLeft) return null;
    if (e.repeat || ctx.busy) return { kind: "swallow" };
    return { kind: "schedule" };
  }

  // ---- Ctrl+1..N or Alt+1..N: pick a platform (only while each platform has its own box)
  if (ctx.perPlatformOn && !e.shiftKey && !e.metaKey) {
    const via = e.ctrlKey && !e.altKey ? "ctrl" : e.altKey && !e.ctrlKey ? "alt" : null;
    const n = via === "alt" ? altDigitOf(e) : via === "ctrl" ? digitOf(e) : null;
    if (via && n !== null && n <= ctx.platforms.length) {
      if (e.repeat) return { kind: "swallow" };
      return { kind: "pick", platform: ctx.platforms[n - 1], via };
    }
  }
  return null;
}

/**
 * The words of the small line under the writing box (always the same text, so the page never moves when the switch is flipped). Plain words:
 * the keys, what they do, and the way out when a browser keeps Ctrl+number for its own tabs. Measured on Windows in real Chrome, Edge and Firefox: all
 * three hand Ctrl+1..9 and Alt+1..9 to the page when the page stops them (work/builder/s130/keys.md); a Mac or Linux browser may differ, hence the Alt words.
 */
export const KEY_HINT = {
  label: "Keys",
  schedule: "Ctrl+Enter starts Schedule.",
  pick: "Ctrl+1 to 4 picks a platform when each has its own text.",
  fallback: "Alt+1 to 4 does the same on Windows and Linux if your browser keeps Ctrl+number.",
} as const;
