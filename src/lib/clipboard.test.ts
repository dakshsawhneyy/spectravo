import { describe, expect, it, vi } from "vitest";
import { copyAndSay, writeClipboard } from "./clipboard";

// S-128 F4: "Copied" is said only when the browser really wrote the text. The clipboard here is a fake that says yes, says no, or does not exist
// (a page opened over plain http on a local network has no navigator.clipboard at all).

const OK = "Copied, not posted. Paste it into Bluesky yourself.";
const yes = () => ({ writeText: vi.fn(async () => undefined) });
const no = () => ({ writeText: vi.fn(async () => { throw new Error("NotAllowedError"); }) });

describe("writeClipboard", () => {
  it("ok only when the write succeeded, and it wrote exactly that text", async () => {
    const c = yes();
    expect(await writeClipboard("hello", c)).toEqual({ ok: true });
    expect(c.writeText).toHaveBeenCalledWith("hello");
  });
  it("refused: the browser said no (permission, no focus)", async () => {
    expect(await writeClipboard("hello", no())).toEqual({ ok: false, reason: "refused" });
  });
  it("unavailable: no clipboard object, or one without writeText", async () => {
    expect(await writeClipboard("hello", null)).toEqual({ ok: false, reason: "unavailable" });
    expect(await writeClipboard("hello", {})).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("copyAndSay", () => {
  it("success: the 'Copied' message, and nothing is selected", async () => {
    const select = vi.fn(() => true);
    expect(await copyAndSay("hi", OK, select, { clip: yes() })).toBe(OK);
    expect(select).not.toHaveBeenCalled();
  });
  it("refused: NOT 'Copied'. It selects the text and says so in plain words", async () => {
    const select = vi.fn(() => true);
    const msg = await copyAndSay("hi", OK, select, { clip: no() });
    expect(select).toHaveBeenCalledTimes(1);
    expect(msg).toBe("Not copied. The browser did not allow it. The text is selected: press Ctrl+C to copy it.");
    expect(msg).not.toMatch(/^Copied/);
    expect(msg).not.toContain(OK);
  });
  it("no clipboard on this page: says that, and selects the text", async () => {
    const select = vi.fn(() => true);
    const msg = await copyAndSay("hi", OK, select, { clip: null });
    expect(msg).toBe("Not copied. This browser does not allow copying on this page. The text is selected: press Ctrl+C to copy it.");
    expect(select).toHaveBeenCalledTimes(1);
  });
  it("nothing on screen to select: it still says nothing was copied, and what to do by hand", async () => {
    const msg = await copyAndSay("hi", OK, () => false, { clip: no() });
    expect(msg).toBe("Not copied. The browser did not allow it. Select the text yourself and press Ctrl+C.");
  });
  it("a different hint when the text selected is only part 1 of several", async () => {
    const msg = await copyAndSay("hi", OK, () => true, { clip: no(), selectedHint: "Part 1 is selected: press Ctrl+C, then do the same for each part." });
    expect(msg).toBe("Not copied. The browser did not allow it. Part 1 is selected: press Ctrl+C, then do the same for each part.");
  });
  it("the message is chosen AFTER the answer: a slow clipboard does not say 'Copied' early", async () => {
    let finish: (() => void) | undefined;
    const slow = { writeText: () => new Promise<void>((_, reject) => { finish = () => reject(new Error("late no")); }) };
    let said: string | null = null;
    const p = copyAndSay("hi", OK, () => true, { clip: slow }).then((m) => (said = m));
    await Promise.resolve();
    expect(said).toBeNull();
    finish?.();
    await p;
    expect(said).toMatch(/^Not copied/);
  });
});

import { copyReport } from "./clipboard";
describe("copyReport (S-130 D: the caller also needs to know whether it worked)", () => {
  it("ok: true with the message when the write succeeded; ok: false with the 'Not copied' message and the text selected when it did not", async () => {
    const select = vi.fn(() => true);
    expect(await copyReport("hi", OK, select, { clip: yes() })).toEqual({ ok: true, message: OK });
    expect(select).not.toHaveBeenCalled();
    const r = await copyReport("hi", OK, select, { clip: no() });
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/^Not copied\./);
    expect(select).toHaveBeenCalledTimes(1);
    expect((await copyReport("hi", OK, () => false, { clip: null })).ok).toBe(false);
  });
});
