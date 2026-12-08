import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FOLD_WAIT_MS, foldSettled, revealDelta, type FoldDeps, type FoldLike } from "./reveal-box";

// S-108 F1: the box the one-click fix puts the cursor in must be fully on screen, clear of the bottom dock.
// The numbers below are the ones the Skeptic measured in S-107: box at 931..1107 in a 900 px window; at 390 px: 999..1175 in 844.

describe("revealDelta: how far to scroll so the whole box is seen", () => {
  it("S-107 1440x900: box 931..1107, dock floats from y=794 -> scrolls down until the box is inside the free area", () => {
    const dy = revealDelta({ top: 931, bottom: 1107 }, 900, 794);
    expect(dy).toBeGreaterThan(0);
    const top = 931 - dy;
    const bottom = 1107 - dy;
    expect(top).toBeGreaterThanOrEqual(16);
    expect(bottom).toBeLessThanOrEqual(794 - 16);
  });

  it("S-107 390x844 (dock is part of the page, covers nothing): box 999..1175 -> fully inside after the scroll", () => {
    const dy = revealDelta({ top: 999, bottom: 1175 }, 844, null);
    expect(999 - dy).toBeGreaterThanOrEqual(16);
    expect(1175 - dy).toBeLessThanOrEqual(844 - 16);
  });

  it("a box already fully in view stays where it is (no needless scroll)", () => {
    expect(revealDelta({ top: 300, bottom: 476 }, 900, 794)).toBe(0);
    expect(revealDelta({ top: 16, bottom: 200 }, 900, null)).toBe(0);
  });

  it("a box hidden UNDER the dock counts as not visible (it fits the window, but not the free area)", () => {
    expect(revealDelta({ top: 700, bottom: 820 }, 900, 794)).toBeGreaterThan(0);
    expect(revealDelta({ top: 700, bottom: 820 }, 900, null)).toBe(0); // same box, no dock over it: fine
  });

  it("a box above the screen scrolls up (negative)", () => {
    expect(revealDelta({ top: -300, bottom: -124 }, 900, 794)).toBeLessThan(0);
  });

  it("a box taller than the free area gets its top edge in view", () => {
    expect(revealDelta({ top: 500, bottom: 1500 }, 900, 794)).toBe(500 - 16);
  });

  it("a fitting box is centred in the free area", () => {
    const dy = revealDelta({ top: 931, bottom: 1107 }, 900, 794);
    const top = 931 - dy;
    const bottom = 1107 - dy;
    expect(top - 16).toBeCloseTo(794 - 16 - bottom, 5);
  });
});

// ---- waiting for the opening ---------------------------------------------------------------------------------------------
type Fake = FoldLike & { fire: (type: string, propertyName?: string, target?: unknown) => void; listeners: number };
const fakeFold = (anims: { transitionProperty?: string }[]): Fake => {
  const ls = new Map<string, Set<(e: Event) => void>>();
  const f: Fake = {
    listeners: 0,
    addEventListener: (t, fn) => { (ls.get(t) ?? ls.set(t, new Set()).get(t)!).add(fn); f.listeners++; },
    removeEventListener: (t, fn) => { if (ls.get(t)?.delete(fn)) f.listeners--; },
    getAnimations: () => anims,
    fire: (type, propertyName, target) => { for (const fn of [...(ls.get(type) ?? [])]) fn({ type, propertyName, target: target ?? f } as unknown as Event); },
  };
  return f;
};
const deps = (over: Partial<FoldDeps> = {}) => {
  const frames: (() => void)[] = [];
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  const d: FoldDeps = {
    reducedMotion: false,
    nextFrame: (fn) => frames.push(fn),
    setTimer: (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return t; },
    clearTimer: (t) => { (t as { live: boolean }).live = false; },
    ...over,
  };
  return { d, frames, timers };
};
const settleFlag = (p: Promise<void>) => { const s = { done: false }; void p.then(() => { s.done = true; }); return s; };
const tick = () => new Promise<void>((r) => setTimeout(r, 0));

describe("foldSettled: wait until the per-platform part has opened", () => {
  it("while the rows are still transitioning it does NOT resolve; the rows' transitionend resolves it", async () => {
    const fold = fakeFold([{ transitionProperty: "grid-template-rows" }]);
    const { d, frames } = deps();
    const s = settleFlag(foldSettled(fold, d));
    frames.forEach((f) => f()); // a frame later the transition is running
    await tick();
    expect(s.done).toBe(false);
    fold.fire("transitionend", "opacity"); // another property: not the opening
    await tick();
    expect(s.done).toBe(false);
    fold.fire("transitionend", "grid-template-rows", {}); // bubbled from a child: not the fold itself
    await tick();
    expect(s.done).toBe(false);
    fold.fire("transitionend", "grid-template-rows");
    await tick();
    expect(s.done).toBe(true);
    expect(fold.listeners).toBe(0); // listeners removed
  });

  it("under reduced motion it is immediate (no wait for an event)", async () => {
    const fold = fakeFold([{ transitionProperty: "grid-template-rows" }]);
    const { d } = deps({ reducedMotion: true });
    const s = settleFlag(foldSettled(fold, d));
    await tick();
    expect(s.done).toBe(true);
  });

  it("already open (no rows transition running one frame later): immediate", async () => {
    const fold = fakeFold([]);
    const { d, frames } = deps();
    const s = settleFlag(foldSettled(fold, d));
    expect(s.done).toBe(false);
    frames.forEach((f) => f());
    await tick();
    expect(s.done).toBe(true);
    expect(fold.listeners).toBe(0);
  });

  it("a cancelled transition also ends the wait", async () => {
    const fold = fakeFold([{ transitionProperty: "grid-template-rows" }]);
    const { d, frames } = deps();
    const s = settleFlag(foldSettled(fold, d));
    frames.forEach((f) => f());
    fold.fire("transitioncancel", "grid-template-rows");
    await tick();
    expect(s.done).toBe(true);
  });

  it("never hangs: the timer ends the wait after FOLD_WAIT_MS and a finished wait clears its timer", async () => {
    const fold = fakeFold([{ transitionProperty: "grid-template-rows" }]);
    const a = deps();
    const s = settleFlag(foldSettled(fold, a.d));
    a.frames.forEach((f) => f());
    expect(a.timers[0].ms).toBe(FOLD_WAIT_MS);
    a.timers[0].fn();
    await tick();
    expect(s.done).toBe(true);
    const b = deps();
    const fold2 = fakeFold([{ transitionProperty: "grid-template-rows" }]);
    void foldSettled(fold2, b.d);
    fold2.fire("transitionend", "grid-template-rows");
    await tick();
    expect(b.timers[0].live).toBe(false);
  });

  it("no fold element: resolves at once", async () => {
    const s = settleFlag(foldSettled(null, deps().d));
    await tick();
    expect(s.done).toBe(true);
  });
});

// ---- the screen uses them in the right order (no jsdom here: pin the source) ---------------------------------------------
const src = readFileSync(join(__dirname, "..", "components", "composer", "composer.tsx"), "utf8");

describe("F1 wiring in composer.tsx", () => {
  const effect = src.match(/useEffect\(\(\) => \{\s*if \(focusReq === 0\) return;[\s\S]*?\}, \[focusReq\]\);/)?.[0] ?? "";
  it("the cursor goes in WITHOUT the browser's own scroll, then the page waits for the fold, then scrolls by revealDelta", () => {
    expect(effect).not.toBe("");
    const focusAt = effect.indexOf("ta.focus({ preventScroll: true })");
    const waitAt = effect.indexOf("foldSettled(");
    const scrollAt = effect.indexOf("window.scrollBy(");
    expect(focusAt).toBeGreaterThan(-1);
    expect(waitAt).toBeGreaterThan(focusAt);
    expect(scrollAt).toBeGreaterThan(waitAt);
    expect(effect).toMatch(/\.then\(\(\) => \{[\s\S]*revealDelta\(/);
    expect(effect).not.toMatch(/ta\.focus\(\)/);
  });
  it("it looks at the real dock and the real viewport, and cancels when a newer request or the screen goes", () => {
    expect(effect).toMatch(/getElementById\("fold"\)/);
    expect(effect).toMatch(/getElementById\("dockWrap"\)/);
    expect(effect).toMatch(/window\.innerHeight/);
    expect(effect).toMatch(/return \(\) => \{\s*cancelled = true;\s*restore\(\);\s*\}/);
    // scroll anchoring is switched off while we wait, and always given back
    expect(effect).toMatch(/style\.overflowAnchor = "none"[\s\S]*style\.overflowAnchor = ""/);
  });
  it("instant scroll under reduced motion", () => {
    expect(effect).toMatch(/behavior: rm \? "auto" : "smooth"/);
  });
});

