import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { revealDelta } from "./reveal-box";

// S-108 F1 (kept in S-114): the box "Trim it" puts the cursor in must be fully on screen, clear of the bottom bar.
// The numbers below are the ones the Skeptic measured in S-107: box at 931..1107 in a 900 px window; at 390 px: 999..1175 in 844.

describe("revealDelta: how far to scroll so the whole box is seen", () => {
  it("S-107 1440x900: box 931..1107, the bar floats from y=794 -> scrolls down until the box is inside the free area", () => {
    const dy = revealDelta({ top: 931, bottom: 1107 }, 900, 794);
    expect(dy).toBeGreaterThan(0);
    const top = 931 - dy;
    const bottom = 1107 - dy;
    expect(top).toBeGreaterThanOrEqual(16);
    expect(bottom).toBeLessThanOrEqual(794 - 16);
  });

  it("S-107 390x844 with the bar floating over the page (v3: fixed on a phone too): the box 999..1175 ends fully above it", () => {
    const dy = revealDelta({ top: 999, bottom: 1175 }, 844, 684);
    expect(999 - dy).toBeGreaterThanOrEqual(16);
    expect(1175 - dy).toBeLessThanOrEqual(684 - 16);
  });

  it("with nothing floating over the page the whole window counts as free", () => {
    const dy = revealDelta({ top: 999, bottom: 1175 }, 844, null);
    expect(999 - dy).toBeGreaterThanOrEqual(16);
    expect(1175 - dy).toBeLessThanOrEqual(844 - 16);
  });

  it("a box already fully in view stays where it is (no needless scroll)", () => {
    expect(revealDelta({ top: 300, bottom: 476 }, 900, 794)).toBe(0);
    expect(revealDelta({ top: 16, bottom: 200 }, 900, null)).toBe(0);
  });

  it("a box hidden UNDER the bar counts as not visible (it fits the window, but not the free area)", () => {
    expect(revealDelta({ top: 700, bottom: 820 }, 900, 794)).toBeGreaterThan(0);
    expect(revealDelta({ top: 700, bottom: 820 }, 900, null)).toBe(0); // same box, no bar over it: fine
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

// ---- the screen uses it in the right order (no jsdom here: pin the source) ------------------------------------------------
const src = readFileSync(join(__dirname, "..", "components", "composer", "composer.tsx"), "utf8");

describe("F1 wiring in composer.tsx (the 'Trim it' effect)", () => {
  const effect = src.match(/useEffect\(\(\) => \{\s*if \(trimReq === 0\) return;[\s\S]*?\}, \[trimReq\]\);/)?.[0] ?? "";
  it("the cursor goes in WITHOUT the browser's own scroll, then (after the redraw) the page scrolls by revealDelta", () => {
    expect(effect).not.toBe("");
    const focusAt = effect.indexOf("ta.focus({ preventScroll: true })");
    const frameAt = effect.indexOf("requestAnimationFrame(");
    const deltaAt = effect.indexOf("revealDelta(");
    const scrollAt = effect.indexOf("window.scrollBy(");
    expect(focusAt).toBeGreaterThan(-1);
    expect(frameAt).toBeGreaterThan(focusAt);
    expect(deltaAt).toBeGreaterThan(frameAt);
    expect(scrollAt).toBeGreaterThan(deltaAt);
    expect(effect).not.toMatch(/ta\.focus\(\)/);
  });
  it("it looks at the real bar and the real viewport, and cancels when a newer request or the screen goes", () => {
    expect(effect).toMatch(/getElementById\("dockWrap"\)/);
    expect(effect).toMatch(/window\.innerHeight/);
    expect(effect).toMatch(/cancelled = true;[\s\S]*cancelAnimationFrame\(raf\);[\s\S]*restore\(\);/);
    // scroll anchoring is switched off while we wait, and always given back
    expect(effect).toMatch(/style\.overflowAnchor = "none"[\s\S]*style\.overflowAnchor = ""/);
  });
  it("the cursor is at the end and the end is shown (S-109 N5: the caret is not hidden inside the box)", () => {
    expect(effect).toMatch(/ta\.setSelectionRange\(ta\.value\.length, ta\.value\.length\)/);
    expect(effect).toMatch(/ta\.scrollTop = ta\.scrollHeight/);
  });
  it("instant scroll under reduced motion", () => {
    expect(effect).toMatch(/behavior: rm \? "auto" : "smooth"/);
  });
  it("the bottom bar is the element it measures: id dockWrap, fixed over the page", () => {
    expect(src).toMatch(/id="dockWrap"/);
    const css = readFileSync(join(__dirname, "..", "app", "sv", "composer-v3.css"), "utf8");
    expect(css).toMatch(/\.sv \.c3-dock \{ position: fixed;/);
  });
});
