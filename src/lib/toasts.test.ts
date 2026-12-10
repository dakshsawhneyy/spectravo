import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Toasts, TOAST_REST_MS, UNDO_TOAST_MS, toastMs, type Toast } from "@/components/composer/toasts";
import { HeldTimers, pausableTimer } from "./pausable-timer";

// S-128 F9: the Undo message lasts 30 s and waits while the mouse is on it or the cursor is in it.

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("pausableTimer", () => {
  it("runs once after its time", () => {
    const done = vi.fn();
    pausableTimer(1000, done);
    vi.advanceTimersByTime(999);
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(done).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10_000);
    expect(done).toHaveBeenCalledTimes(1);
  });
  it("pause stops the clock (nothing runs however long it waits); resume continues with what was left", () => {
    const done = vi.fn();
    const t = pausableTimer(10_000, done);
    vi.advanceTimersByTime(4000);
    t.pause();
    expect(t.state).toBe("paused");
    vi.advanceTimersByTime(60_000);
    expect(done).not.toHaveBeenCalled();
    t.resume();
    vi.advanceTimersByTime(5999);
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(done).toHaveBeenCalledTimes(1);
  });
  it("after resume it keeps at least minRest (a message about to go does not vanish the moment you let go)", () => {
    const done = vi.fn();
    const t = pausableTimer(10_000, done, 5000);
    vi.advanceTimersByTime(9_900);
    t.pause();
    t.resume();
    vi.advanceTimersByTime(4_999);
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(done).toHaveBeenCalledTimes(1);
  });
  it("cancel means it never runs; pause/resume after done or cancel do nothing", () => {
    const a = vi.fn();
    const t = pausableTimer(100, a);
    t.cancel();
    vi.advanceTimersByTime(1000);
    expect(a).not.toHaveBeenCalled();
    t.resume();
    vi.advanceTimersByTime(1000);
    expect(a).not.toHaveBeenCalled();
    const b = vi.fn();
    const u = pausableTimer(100, b);
    vi.advanceTimersByTime(100);
    u.pause();
    u.resume();
    vi.advanceTimersByTime(1000);
    expect(b).toHaveBeenCalledTimes(1);
  });
  it("pausing twice and resuming twice does not run it twice or lose time", () => {
    const done = vi.fn();
    const t = pausableTimer(1000, done);
    vi.advanceTimersByTime(300);
    t.pause();
    t.pause();
    vi.advanceTimersByTime(5000);
    t.resume();
    t.resume();
    vi.advanceTimersByTime(700);
    expect(done).toHaveBeenCalledTimes(1);
  });
});

describe("how long a message stays", () => {
  it("an Undo message stays 30 seconds (it was 9)", () => {
    expect(UNDO_TOAST_MS).toBe(30_000);
    expect(toastMs("Fitted for Bluesky.", true)).toBe(30_000);
  });
  it("a plain message stays at least 3.2 s, and longer when it is long (60 ms a character)", () => {
    expect(toastMs("Copied.", false)).toBe(3200);
    const msg = "Not copied. The browser did not allow it. The text is selected: press Ctrl+C to copy it.";
    expect(toastMs(msg, false)).toBe(msg.length * 60);
    expect(msg.length * 60).toBeGreaterThan(5000);
  });
  it("after the mouse or cursor leaves, it stays at least 5 seconds", () => {
    expect(TOAST_REST_MS).toBe(5000);
  });
});

describe("the message on screen: the mouse or the cursor on it holds its clock", () => {
  type El = { type: unknown; props: Record<string, unknown> };
  const find = (node: unknown, pred: (e: El) => boolean, out: El[] = []): El[] => {
    if (Array.isArray(node)) {
      node.forEach((n) => find(n, pred, out));
      return out;
    }
    if (!node || typeof node !== "object" || (node as El).props === undefined) return out;
    const e = node as El;
    if (pred(e)) out.push(e);
    find(e.props.children, pred, out);
    return out;
  };
  const toasts: Toast[] = [{ id: 7, msg: "Fitted for Bluesky.", action: { label: "Undo", run: () => {} }, out: false }];
  it("mouse enter/leave and focus/blur call hold/release with that message's id", () => {
    const hold = vi.fn();
    const release = vi.fn();
    const box = find(Toasts({ toasts, onHold: hold, onRelease: release }), (e) => e.props["data-testid"] === "toast")[0];
    (box.props.onMouseEnter as () => void)();
    expect(hold).toHaveBeenLastCalledWith(7, "hover");
    (box.props.onMouseLeave as () => void)();
    expect(release).toHaveBeenLastCalledWith(7, "hover");
    (box.props.onFocus as () => void)();
    expect(hold).toHaveBeenLastCalledWith(7, "focus");
    const inside = { contains: () => true };
    (box.props.onBlur as (e: unknown) => void)({ currentTarget: inside, relatedTarget: {} });
    expect(release).not.toHaveBeenCalledWith(7, "focus"); // the cursor moved to another button inside the message
    const outside = { contains: () => false };
    (box.props.onBlur as (e: unknown) => void)({ currentTarget: outside, relatedTarget: null });
    expect(release).toHaveBeenLastCalledWith(7, "focus");
  });
  it("it still draws the text and the Undo button", () => {
    const html = renderToStaticMarkup(h(Toasts, { toasts, onHold: () => {}, onRelease: () => {} }));
    expect(html).toContain("Fitted for Bluesky.");
    expect(html).toContain(">Undo</button>");
  });
});

describe("HeldTimers: what the mouse and the cursor do to a message's clock", () => {
  it("while the mouse is on it the clock stops; when it leaves, the clock goes on (at least 5 s more)", () => {
    const done = vi.fn();
    const held = new HeldTimers();
    held.add(1, pausableTimer(UNDO_TOAST_MS, done, TOAST_REST_MS));
    vi.advanceTimersByTime(20_000);
    held.hold(1, "hover");
    vi.advanceTimersByTime(10 * 60_000);
    expect(done).not.toHaveBeenCalled();
    held.release(1, "hover");
    vi.advanceTimersByTime(9_999);
    expect(done).not.toHaveBeenCalled(); // 10 s were left
    vi.advanceTimersByTime(1);
    expect(done).toHaveBeenCalledTimes(1);
  });
  it("the mouse AND the cursor: it goes on only when BOTH have let go", () => {
    const done = vi.fn();
    const held = new HeldTimers();
    held.add(1, pausableTimer(1000, done, 0));
    held.hold(1, "hover");
    held.hold(1, "focus");
    held.release(1, "hover");
    vi.advanceTimersByTime(60_000);
    expect(done).not.toHaveBeenCalled(); // the cursor is still in it
    held.release(1, "focus");
    vi.advanceTimersByTime(1000);
    expect(done).toHaveBeenCalledTimes(1);
  });
  it("holds on one message do not stop another; a dropped message never runs; unknown ids are ignored", () => {
    const a = vi.fn();
    const b = vi.fn();
    const held = new HeldTimers();
    held.add(1, pausableTimer(1000, a));
    held.add(2, pausableTimer(1000, b));
    held.hold(1, "hover");
    held.drop(2);
    held.hold(99, "hover");
    held.release(99, "hover");
    vi.advanceTimersByTime(5000);
    expect(a).not.toHaveBeenCalled();
    expect(b).not.toHaveBeenCalled();
    held.dropAll();
    held.release(1, "hover");
    vi.advanceTimersByTime(5000);
    expect(a).not.toHaveBeenCalled();
  });
});
