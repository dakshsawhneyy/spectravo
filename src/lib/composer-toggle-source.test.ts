import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// S-106: guards on the DRAWN screen (no jsdom in this repo, so these read the source): the two-button switch and its jargon are gone, and
// the one switch is a real switch. The real-browser run is in work/builder/s106-report.md.

const root = join(__dirname, "..");
const code = (f: string) =>
  readFileSync(join(root, f), "utf8")
    .split("\n")
    .filter((l) => !/^\s*(\/\/|\/\*|\*|\{\/\*)/.test(l))
    .join("\n")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "");

const composer = code("components/composer/composer.tsx");
const card = code("components/composer/preview-card.tsx");
const css = readFileSync(join(root, "app", "sv", "sv.css"), "utf8");

describe("S-106 the composer screen", () => {
  it("shows nothing called 'Same everywhere' or 'Fit each' (labels, toasts, dialogs, aria)", () => {
    for (const [name, src] of [["composer.tsx", composer], ["preview-card.tsx", card]] as const) {
      expect(src, name).not.toMatch(/same everywhere|fit each/i);
    }
  });

  it("the two-button switch is gone: no radio group, no modeSwitch, no mode-explain block, and no CSS for them", () => {
    expect(composer).not.toMatch(/radiogroup|modeSwitch|mode-explain|role="radio"/);
    expect(css).not.toMatch(/\.sv \.switch\b|\.mode-explain/);
  });

  it("there is exactly ONE switch for the text, it is a real checkbox with role=switch, and it is announced with its line", () => {
    const sw = composer.match(/<input[^>]*per-platform-switch[\s\S]*?\/>/)?.[0] ?? "";
    expect(sw).toMatch(/type="checkbox"/);
    expect(sw).toMatch(/role="switch"/);
    expect(sw).toMatch(/aria-describedby="perPlatformLine"/);
    expect(composer.match(/per-platform-switch/g)).toHaveLength(1);
    expect(composer).toMatch(/id="perPlatformLine"/);
  });

  it("the per-platform part is closed AND inert while the switch is OFF (Tab cannot reach a hidden box), and drawn in both states (no jump)", () => {
    expect(composer).toMatch(/className="fold" id="fold" data-open=\{String\(on\)\} inert=\{!on\}/);
  });

  it("the switch is off by default and comes from the data, not from a stored flag", () => {
    expect(composer).toMatch(/const on = perPlatformOn\(model\)/);
    expect(composer).not.toMatch(/localStorage|sessionStorage/);
  });

  it("the one-click fix and the confirm go through the model's functions, and the dialog's safe button holds the cursor", () => {
    expect(composer).toMatch(/toggleStep\(model, wantOn\)/);
    expect(composer).toMatch(/writeOwnVersion\(model, p\)/);
    expect(composer).toMatch(/autoFocus data-autofocus data-testid="keep-separate"/);
  });

  it("a read-only preview is not a button: no tab stop and no click-to-edit while the switch is OFF", () => {
    expect(card).toMatch(/tabIndex=\{p\.editable \? 0 : undefined\}/);
    expect(card).toMatch(/if \(!p\.editable \|\| /);
  });

  it("reduced motion still covers the opening of the per-platform part (the global rule shortens every transition)", () => {
    expect(css).toMatch(/prefers-reduced-motion: reduce\)\s*\{[^}]*transition-duration: \.001ms !important/);
  });
});

// S-108 N3: one noun on every screen. The words say "platform" (Daksh's word, and the switch's), never "place". Comments may use the
// internal word; what is DRAWN (strings, JSX text, aria-labels) may not. (`place-items` is a CSS property, not a word.)
describe("S-108 N3: no 'place' on any screen string", () => {
  const drawn = [
    "components/composer/composer.tsx",
    "components/composer/preview-card.tsx",
    "app/page.tsx",
    "app/posts/[id]/page.tsx",
    "lib/post-list-view.ts",
    "lib/platform-status.ts",
  ];
  for (const f of drawn) {
    it(`${f}: no code or string line says place / places`, () => {
      const bad = code(f)
        .split("\n")
        .filter((l) => /\bplaces?\b(?!-)/i.test(l));
      expect(bad).toEqual([]);
    });
  }
});
