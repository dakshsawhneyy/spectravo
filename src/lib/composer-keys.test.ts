import { describe, expect, it } from "vitest";
import { keyAction, type KeyCtx, type KeyLike } from "./composer-keys";
import { PLATFORM_IDS } from "@/platforms/rules/common";

// M4 S6: the keyboard. Every rule is called with a fake key event. (The real browsers are in work/builder/s130-report.md.)

const ctx = (over: Partial<KeyCtx> = {}): KeyCtx => ({ dialogOpen: false, nothingLeft: false, busy: false, perPlatformOn: true, platforms: PLATFORM_IDS, ...over });
const key = (over: Partial<KeyLike> & { key: string }): KeyLike => ({ code: "", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...over });
const ctrlEnter = (over: Partial<KeyLike> = {}) => key({ key: "Enter", code: "Enter", ctrlKey: true, ...over });
const digit = (n: number, mods: Partial<KeyLike> = {}) => key({ key: String(n), code: `Digit${n}`, ...mods });

describe("Ctrl+Enter (Cmd+Enter on a Mac) schedules", () => {
  it("starts Schedule", () => {
    expect(keyAction(ctrlEnter(), ctx())).toEqual({ kind: "schedule" });
    expect(keyAction(key({ key: "Enter", code: "Enter", metaKey: true }), ctx())).toEqual({ kind: "schedule" });
  });
  it("works whatever the switch says (it is about the whole post)", () => {
    expect(keyAction(ctrlEnter(), ctx({ perPlatformOn: false }))).toEqual({ kind: "schedule" });
  });
  it("plain Enter, Shift+Enter, Alt+Enter and Ctrl+Shift+Enter are not ours (a new line stays a new line)", () => {
    for (const e of [key({ key: "Enter" }), key({ key: "Enter", shiftKey: true }), key({ key: "Enter", altKey: true }), ctrlEnter({ shiftKey: true }), ctrlEnter({ altKey: true }), key({ key: "Enter", ctrlKey: true, metaKey: true })]) {
      expect(keyAction(e, ctx()), JSON.stringify(e)).toBeNull();
    }
  });
  it("while a letter is still being composed (Chinese, Japanese, Korean, Hindi keyboards) it does NOTHING, and the browser is not stopped either", () => {
    expect(keyAction(ctrlEnter({ isComposing: true }), ctx())).toBeNull();
    expect(keyAction(ctrlEnter({ keyCode: 229 }), ctx())).toBeNull(); // Safari: the Enter that ends a composition arrives with isComposing already false
    expect(keyAction(key({ key: "Process", code: "Enter", ctrlKey: true }), ctx())).toBeNull();
    // the keyboard's own "Process" key (an IME is taking the key) on a digit: also not ours (this is the only rule that stops it)
    expect(keyAction(key({ key: "Process", code: "Digit2", ctrlKey: true }), ctx())).toBeNull();
    expect(keyAction(key({ key: "Process", code: "Digit2", altKey: true }), ctx())).toBeNull();
    expect(keyAction(digit(2, { ctrlKey: true, isComposing: true }), ctx())).toBeNull();
    expect(keyAction(digit(2, { altKey: true, keyCode: 229 }), ctx())).toBeNull();
    // the same key a moment later, composition over, does schedule
    expect(keyAction(ctrlEnter({ isComposing: false, keyCode: 13 }), ctx())).toEqual({ kind: "schedule" });
  });
  it("a dialog is open (the review window, a question): the key belongs to the dialog", () => {
    expect(keyAction(ctrlEnter(), ctx({ dialogOpen: true }))).toBeNull();
    expect(keyAction(digit(1, { ctrlKey: true }), ctx({ dialogOpen: true }))).toBeNull();
  });
  it("nothing left to schedule (everything already out): not ours", () => {
    expect(keyAction(ctrlEnter(), ctx({ nothingLeft: true }))).toBeNull();
  });
  it("already running, or the key is held down: swallowed (no second request, no stray line break), never a second schedule", () => {
    expect(keyAction(ctrlEnter(), ctx({ busy: true }))).toEqual({ kind: "swallow" });
    expect(keyAction(ctrlEnter({ repeat: true }), ctx())).toEqual({ kind: "swallow" });
  });
});

describe("Ctrl+1..4 and Alt+1..4 pick a platform, only while each platform has its own box", () => {
  it("the first four platforms, in the order of the list", () => {
    PLATFORM_IDS.forEach((p, i) => {
      expect(keyAction(digit(i + 1, { ctrlKey: true }), ctx())).toEqual({ kind: "pick", platform: p, via: "ctrl" });
      expect(keyAction(digit(i + 1, { altKey: true }), ctx())).toEqual({ kind: "pick", platform: p, via: "alt" });
    });
  });
  it("follows the order it is GIVEN (not a fixed one)", () => {
    expect(keyAction(digit(1, { ctrlKey: true }), ctx({ platforms: ["x", "bluesky"] }))).toEqual({ kind: "pick", platform: "x", via: "ctrl" });
  });
  it("with the switch OFF it takes nothing: the browser keeps Ctrl+1..9 for its own tabs", () => {
    for (let n = 1; n <= 9; n++) {
      expect(keyAction(digit(n, { ctrlKey: true }), ctx({ perPlatformOn: false })), `ctrl ${n}`).toBeNull();
      expect(keyAction(digit(n, { altKey: true }), ctx({ perPlatformOn: false })), `alt ${n}`).toBeNull();
    }
  });
  it("a number past the end of the list (5..9) is not ours: Ctrl+9 stays the browser's", () => {
    for (let n = 5; n <= 9; n++) expect(keyAction(digit(n, { ctrlKey: true }), ctx()), String(n)).toBeNull();
    expect(keyAction(digit(0, { ctrlKey: true }), ctx())).toBeNull();
  });
  it("with 2 platforms only 1 and 2 are taken", () => {
    const c = ctx({ platforms: ["bluesky", "x"] });
    expect(keyAction(digit(2, { ctrlKey: true }), c)).toMatchObject({ kind: "pick", platform: "x" });
    expect(keyAction(digit(3, { ctrlKey: true }), c)).toBeNull();
  });
  it("other combinations are not ours: Ctrl+Shift+1, Ctrl+Alt+1 (AltGr on many keyboards types a character with it), Cmd+1, Ctrl+Cmd+1, a bare 1", () => {
    for (const mods of [{ ctrlKey: true, shiftKey: true }, { ctrlKey: true, altKey: true }, { metaKey: true }, { ctrlKey: true, metaKey: true }, { altKey: true, shiftKey: true }, {}]) {
      expect(keyAction(digit(1, mods), ctx()), JSON.stringify(mods)).toBeNull();
    }
  });
  it("French and other layouts: the digit is read from the physical key, so Ctrl+(the 1 key) works although it types '&'", () => {
    expect(keyAction(key({ key: "&", code: "Digit1", ctrlKey: true }), ctx())).toMatchObject({ kind: "pick", platform: PLATFORM_IDS[0] });
    expect(keyAction(key({ key: "1", code: "Numpad1", ctrlKey: true }), ctx())).toMatchObject({ kind: "pick", platform: PLATFORM_IDS[0] });
    expect(keyAction(key({ key: "2", code: "KeyQ", ctrlKey: true }), ctx())).toMatchObject({ kind: "pick", platform: PLATFORM_IDS[1] }); // no code: the character
  });
  it("Option on a Mac and other Alt layouts TYPE a symbol with the digit key: the symbol is left to the keyboard, nothing is picked (S-131 F2)", () => {
    expect(keyAction(key({ key: "#", code: "Digit3", altKey: true }), ctx())).toBeNull(); // UK Mac Option+3
    expect(keyAction(key({ key: "™", code: "Digit2", altKey: true }), ctx())).toBeNull(); // US Mac Option+2
    expect(keyAction(key({ key: "¡", code: "Digit1", altKey: true }), ctx())).toBeNull(); // US Mac Option+1
    expect(keyAction(key({ key: "¢", code: "Digit4", altKey: true }), ctx())).toBeNull(); // US Mac Option+4
    expect(keyAction(key({ key: "Dead", code: "Digit1", altKey: true }), ctx())).toBeNull();
    expect(keyAction(key({ key: "&", code: "Digit1", altKey: true }), ctx())).toBeNull(); // French layout: Alt+the 1 key types "&" -> not ours (Ctrl still works)
    // the number-row digit that IS the digit still picks
    expect(keyAction(key({ key: "3", code: "Digit3", altKey: true }), ctx())).toMatchObject({ kind: "pick", platform: PLATFORM_IDS[2], via: "alt" });
    // a key whose code is not the number row (a remapped or virtual key) is not an Alt pick, though its character is a digit
    expect(keyAction(key({ key: "2", code: "KeyQ", altKey: true }), ctx())).toBeNull();
    expect(keyAction(key({ key: "2", code: "", altKey: true }), ctx())).toBeNull();
    // and the Ctrl variant keeps reading the physical key
    expect(keyAction(key({ key: "#", code: "Digit3", ctrlKey: true }), ctx())).toMatchObject({ kind: "pick", platform: PLATFORM_IDS[2], via: "ctrl" });
  });
  it("a letter is not a digit; a held-down key is swallowed once, not repeated", () => {
    expect(keyAction(key({ key: "a", code: "KeyA", ctrlKey: true }), ctx())).toBeNull();
    expect(keyAction(digit(1, { ctrlKey: true, repeat: true }), ctx())).toEqual({ kind: "swallow" });
  });
  it("it still works while a save is running (picking a platform changes no data)", () => {
    expect(keyAction(digit(2, { ctrlKey: true }), ctx({ busy: true }))).toMatchObject({ kind: "pick" });
  });
});

import { KEY_HINT } from "./composer-keys";
describe("the hint on screen (plain words, one small line)", () => {
  const text = `${KEY_HINT.label}: ${KEY_HINT.schedule} ${KEY_HINT.pick} ${KEY_HINT.fallback}`;
  it("names every key the handler really uses, and the way out", () => {
    expect(text).toContain("Ctrl+Enter");
    expect(text).toContain("Ctrl+1 to 4");
    expect(text).toContain("Alt+1 to 4");
    // the Alt words are only about Windows and Linux: on a Mac Option types symbols, so the hint must not promise Option+number
    expect(text).toContain("Windows and Linux");
    expect(text).not.toMatch(/option|\bmac\b|cmd/i);
    expect(text).toContain(`1 to ${PLATFORM_IDS.length}`);
  });
  it("is short and has no technical word", () => {
    expect(text.length).toBeLessThanOrEqual(180);
    expect(text).not.toMatch(/\b(shortcut|hotkey|keybinding|modifier|keydown|focus|shift\+|api|oauth)\b/i);
  });
  it("the words match what keyAction does: Ctrl+Enter schedules; Ctrl+1..N and Alt+1..N pick; nothing else is promised", () => {
    expect(keyAction(ctrlEnter(), ctx())).toEqual({ kind: "schedule" });
    for (let n = 1; n <= PLATFORM_IDS.length; n++) {
      expect(keyAction(digit(n, { ctrlKey: true }), ctx())?.kind).toBe("pick");
      expect(keyAction(digit(n, { altKey: true }), ctx())?.kind).toBe("pick");
    }
  });
});

describe("the number pad (S-130)", () => {
  it("NumLock on: the pad types '1'..'4', so Ctrl+pad-1 picks platform 1. Alt+pad is NEVER a pick (Windows Alt-codes are typed on the pad: S-131 F2)", () => {
    expect(keyAction(key({ key: "1", code: "Numpad1", ctrlKey: true }), ctx())).toEqual({ kind: "pick", platform: PLATFORM_IDS[0], via: "ctrl" });
    for (let n = 1; n <= 9; n++) expect(keyAction(key({ key: String(n), code: `Numpad${n}`, altKey: true }), ctx()), `Alt+pad ${n}`).toBeNull();
    expect(keyAction(key({ key: "0", code: "Numpad0", altKey: true }), ctx())).toBeNull();
    // a whole Alt-code (em dash = Alt+0151) typed on the pad: no digit of it is taken
    for (const c of ["Numpad0", "Numpad1", "Numpad5", "Numpad1"]) expect(keyAction(key({ key: c.slice(-1), code: c, altKey: true }), ctx()), c).toBeNull();
  });
  it("NumLock off: that key is End / arrows. Ctrl+End must stay 'go to the end of the text', so it is NOT ours", () => {
    expect(keyAction(key({ key: "End", code: "Numpad1", ctrlKey: true }), ctx())).toBeNull();
    expect(keyAction(key({ key: "ArrowDown", code: "Numpad2", ctrlKey: true }), ctx())).toBeNull();
    expect(keyAction(key({ key: "End", code: "End", ctrlKey: true }), ctx())).toBeNull();
  });
});

describe("the words of the hint are exactly these (they are the promise made on screen)", () => {
  it("one short sentence for each key, no promise that anything is posted", () => {
    expect(KEY_HINT.schedule).toBe("Ctrl+Enter starts Schedule.");
    expect(KEY_HINT.pick).toBe("Ctrl+1 to 4 picks a platform when each has its own text.");
    expect(KEY_HINT.fallback).toBe("Alt+1 to 4 does the same on Windows and Linux if your browser keeps Ctrl+number.");
    expect(KEY_HINT.label).toBe("Keys");
  });
});
