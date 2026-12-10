import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// S-106 / S-108 / S-114: guards on the DRAWN screen. There is no jsdom in this repo, so these read the source of the screen (comments
// removed, whitespace collapsed): the few lines that turn the model's answers into dialogs, buttons and scrolling. The states themselves
// (every tile, row, label, sentence and buddy) are drawn for real with react-dom/server in composer-v3-views.test.ts, and the moves
// between them are in composer-v3.test.ts. The real-browser run is in work/builder/s114-report.md.
// Each pin was written to fail for one specific wrong behaviour (the mutations are listed in s114-report.md).

const root = join(__dirname, "..");
const code = (f: string) =>
  readFileSync(join(root, f), "utf8")
    .split("\n")
    .filter((l) => !/^\s*(\/\/|\/\*|\*|\{\/\*)/.test(l))
    .join("\n")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "");

// S-124 step 0 split composer.tsx into focused files (banners, dock, dialogs, toasts, howto, use-trim-reveal, format). Everything pinned here
// was kept verbatim in composer.tsx; the pins read composer.tsx plus the pieces moved out of it, so a forbidden word or a stray buddy in
// any of them is caught too.
const PIECES = ["composer.tsx", "banners.tsx", "dock.tsx", "dialogs.tsx", "toasts.tsx", "howto.tsx", "use-trim-reveal.ts", "format.ts", "types.ts"].map((f) => `components/composer/${f}`);
const composer = PIECES.map(code).join("\n");
const views = code("components/composer/v3-views.tsx");
const flat = composer.replace(/\s+/g, " ");
const css = readFileSync(join(root, "app", "sv", "composer-v3.css"), "utf8");
const svCss = readFileSync(join(root, "app", "sv", "sv.css"), "utf8");

describe("the screen's words and its one switch", () => {
  it("shows nothing called 'Same everywhere' or 'Fit each' (labels, toasts, dialogs, aria)", () => {
    for (const [name, src] of [["composer.tsx", composer], ["v3-views.tsx", views]] as const) expect(src, name).not.toMatch(/same everywhere|fit each/i);
  });

  it("the old two-button switch, the old one-box-fits-all preview cards and their CSS are gone", () => {
    expect(composer).not.toMatch(/radiogroup|modeSwitch|mode-explain|role="radio"|PreviewCard|focus mode|Show all platforms/);
    expect(svCss).not.toMatch(/\.sv \.switch\b|\.mode-explain/);
  });

  it("there is exactly ONE switch for the text: a real checkbox with role=switch whose NAME and DESCRIPTION are the words of the current state", () => {
    const sw = views.match(/<input[^>]*per-platform-switch[\s\S]*?\/>/)?.[0] ?? "";
    expect(sw).toMatch(/type="checkbox"/);
    expect(sw).toMatch(/role="switch"/);
    expect(sw).toMatch(/aria-labelledby="togT"/);
    expect(sw).toMatch(/aria-describedby="togHelp"/);
    expect(sw).toMatch(/checked=\{view\.on\}/);
    expect(views.match(/per-platform-switch/g)).toHaveLength(1);
    // the two ids the input points at are drawn, and what they say comes from the state (so the name and the description change with it)
    expect(views).toMatch(/<b id="togT">\{view\.words\.label\}<\/b>/);
    expect(views).toMatch(/<small id="togHelp">\{view\.words\.help\}<\/small>/);
  });

  it("the switch follows the data (no stored flag), and the words come from the one place that defines them", () => {
    expect(flat).toMatch(/const on = perPlatformOn\(model\);/);
    expect(flat).toMatch(/screenView\(\{ model, counters, conns: init\.connections, picked, on \}\)/);
    expect(composer).not.toMatch(/localStorage|sessionStorage/);
    expect(composer).toMatch(/\{view\.words\.lede\}/);
    expect(composer).toMatch(/\{view\.words\.heading\}/);
    expect(composer).toMatch(/\{view\.words\.hint\}/);
  });

  it("nothing is picked at the start (a reload picks nothing), and the card shows the list while ON and the tiles while OFF", () => {
    expect(flat).toMatch(/const \[picked, setPicked\] = useState<PlatformId \| null>\(null\);/);
    expect(flat).toMatch(/\{on \? \( <EachView[\s\S]*\) : \( <AllView/);
  });
});

describe("the switch's wiring (ask first, keep separate keeps)", () => {
  it("C1: switching OFF when platforms have their own text OPENS THE QUESTION and stops; only a step with nothing to replace changes the model", () => {
    expect(flat).toMatch(/const step = toggleStep\(model, wantOn\); if \(step\.kind === "confirm"\) \{ setConfirm\("same"\); return; \} update\(step\.model\); if \(!wantOn\) setPicked\(null\);/);
    expect(flat).toMatch(/const onToggle = \(wantOn: boolean\) => \{ if \(busy \|\| wantOn === on\) return;/);
    expect(flat).toMatch(/<ToggleSwitch view=\{view\} busy=\{busy\} onChange=\{onToggle\} \/>/);
    expect(views).toMatch(/onChange=\{\(e\) => onChange\(e\.target\.checked\)\}/);
  });

  it("C1 + C5: the ONLY thing that replaces the texts is the 'Use one text' button: exactly one call of confirmSame, and it is that button's onClick", () => {
    expect(composer.match(/confirmSame\(/g)).toHaveLength(1); // the one call (the definition has no brackets)
    expect(composer.match(/\bconfirmSame\b/g)).toHaveLength(2);
    expect(flat).toMatch(/const confirmSame = async \(\) => \{/);
    expect(flat).toMatch(/<button type="button" className="btn btn-ghost" data-testid="use-one-text" onClick=\{\(\) => void confirmSame\(\)\}>\{q\.use\}<\/button>/);
  });

  it("C5: 'Keep separate' (the one that holds the cursor) and closing the question (Esc / outside click) only close it", () => {
    expect(flat).toMatch(/autoFocus data-autofocus data-testid="keep-separate" onClick=\{\(\) => setConfirm\(null\)\}>\{q\.keep\}<\/button>/);
    expect(flat).toMatch(/<Modal open=\{confirm === "same"\} onClose=\{\(\) => setConfirm\(null\)\} labelledBy="cfTitle">/);
    // the question names the platforms that would lose their text, from the model (not a fixed sentence)
    expect(flat).toMatch(/oneTextQuestion\(ownTextTabs\(model\)\.map\(platformName\)\)/);
  });

  it("'Use one text': switch every platform back on and SAVE that first, THEN ask the server to replace (the server only replaces platforms that are switched on); on any failure put everything back", () => {
    const body = flat.match(/const confirmSame = async \(\) => \{[\s\S]*?\n? ?const copyText/)?.[0] ?? flat.slice(flat.indexOf("const confirmSame"));
    const onAt = body.indexOf("update(setAllIncluded(before));");
    const flushAt = body.indexOf("await autosave.flush()");
    const serverAt = body.indexOf("switchSameAction({ postId: f.draft.postId, seenRevision: f.draft.revision, confirmReplace: true })");
    expect(onAt).toBeGreaterThan(-1);
    expect(flushAt).toBeGreaterThan(onAt);
    expect(serverAt).toBeGreaterThan(flushAt);
    expect(body.match(/update\(before\);/g)?.length).toBe(2); // not saved / refused: back to what it was
    expect(body).toMatch(/autosave\.adopt\(r\.draft, toPayload\(next\)\)/);
  });
});

describe("Trim it", () => {
  it("C4: the ONE trim path turns the switch ON through the model, picks that platform, asks for the scroll, and says what happened", () => {
    expect(flat).toMatch(/const trim = \(p: PlatformId\) => \{ const r = trimForPlatform\(model, p\); update\(r\.model\); setPicked\(r\.platform\); setTrimReq\(\(n\) => n \+ 1\); toast\(/);
  });

  it("the helper button and the tile link both go through it, and only the helper can show the retrying buddy", () => {
    // S-124: the helper also gets onSuggest (the "suggest a fit" link next to "Trim it"); "Trim it" still goes through the one trim path
    expect(flat).toMatch(/<TrimHelper view=\{view\} onTrim=\{trim\}( onSuggest=\{suggestFromTile\})? \/>/);
    expect(flat).toMatch(/<AllView view=\{view\} conn=\{connectLink\} onTrim=\{trim\}/);
    expect(views).toMatch(/onClick=\{\(\) => onTrim\(h\.platform\)\}/);
    expect(views).toMatch(/onClick=\{\(\) => onTrim\(t\.p\)\}/);
    expect(views.match(/art="retrying"/g)).toHaveLength(1);
    expect(views).toMatch(/if \(!h \|\| !view\.buddies\.retrying\) return null;/);
  });

  it("picking a row puts the cursor in that platform's box without the page jumping", () => {
    expect(flat).toMatch(/const pick = \(id: PlatformId\) => \{ setPicked\(id\); setPickReq\(\(n\) => n \+ 1\); \};/);
    expect(flat).toMatch(/tabRef\.current\?\.focus\(\{ preventScroll: true \}\)/);
  });

  it("'Use the main text again' and the send switches go through the model", () => {
    expect(flat).toMatch(/onUseMain=\{\(p\) => update\(relink\(model, p\)\)\}/);
  });

  // S-116 F3 (Skeptic S-115 O3: the ON-list send switch wired to `() => undefined` survived all 213 tests). The views' own callbacks are
  // proven by calling them in composer-v3-views.test.ts; these pin what composer.tsx hands to each view.
  it("O3: ONE send function turns a platform on/off through the model, and BOTH views are handed a function that really calls it", () => {
    expect(flat).toMatch(/const send = \(p: PlatformId\) => update\(toggleIncluded\(model, p\)\);/);
    expect(composer.match(/\bonSend=/g)).toHaveLength(2); // the list and the tiles: no third, none missing
    expect(flat).toMatch(/<EachView[^>]*\bonSend=\{send\}/); // the ON list: the plain send
    expect(flat).toMatch(/<AllView[^>]*\bonSend=\{sendFromTile\}/); // the OFF tiles: send, then the cursor to the tile
    expect(flat).not.toMatch(/onSend=\{\(\) =>/); // never a function that ignores which platform
    expect(flat).not.toMatch(/onSend=\{(undefined|null|noop)\}/);
  });

  it("F2: pressing 'Send to <platform>' on a tile sends, THEN puts the cursor on that tile (the button it was on is gone: never the page body)", () => {
    expect(flat).toMatch(/const sendFromTile = \(p: PlatformId\) => \{ send\(p\); setTileReq\(\(r\) => \(\{ p, n: \(r\?\.n \?\? 0\) \+ 1 \}\)\); \};/);
    expect(flat).toMatch(/useEffect\(\(\) => \{ if \(!tileReq\) return; document\.getElementById\(`tile-\$\{tileReq\.p\}`\)\?\.focus\(\{ preventScroll: true \}\); \}, \[tileReq\]\);/);
    // and the tile is something that can take the cursor: a stable id, tabIndex -1 (not a Tab stop), named by its heading
    expect(views).toMatch(/id=\{`tile-\$\{t\.p\}`\} tabIndex=\{-1\} aria-labelledby=\{`tile-\$\{t\.p\}-h`\}/);
    expect(views).toMatch(/<h3 id=\{`tile-\$\{t\.p\}-h`\}>/);
  });
});

describe("the buddies (the approved mockup's poses, never a pose twice)", () => {
  const all = [...(composer + views).matchAll(/<Buddy art="(\w+)"/g)].map((m) => m[1]);
  it("exactly three poses are ever drawn, one place each: post (the writing card), retrying (the trim helper), unsure (the pick help). NOT scheduled: the asleep note has no buddy (S-116 F4)", () => {
    expect(all.sort()).toEqual(["post", "retrying", "unsure"]);
    expect(composer + views).not.toMatch(/art="scheduled"/);
  });
  it("each pose is decorative: the shared Buddy draws alt='' and aria-hidden", () => {
    const art = readFileSync(join(root, "components", "sv", "art.tsx"), "utf8");
    expect(art).toMatch(/alt="" aria-hidden="true"/);
  });
  it("no other art on this screen: no Face in the dialogs or the toasts (a pose would repeat behind the buddies)", () => {
    expect(composer).not.toMatch(/<Face\b|\bFace\b/);
    expect(composer).not.toMatch(/<Buddy art=\{/);
  });
  it("the pose files are the mockup's own (same bytes as work/design/composer-v3-toggle/assets/art)", () => {
    // the files are copied into the app already (composer-v2); this pins the names the screen imports
    const art = readFileSync(join(root, "components", "sv", "art.tsx"), "utf8");
    // (the scheduled file stays in art.tsx: the Posts list uses it)
    for (const f of ["buddy-post", "buddy-retrying", "buddy-scheduled", "buddy-unsure"]) expect(art).toContain(`@/app/sv/art/${f}.webp`);
  });
  it("reduced motion: every animation and transition on the screen is switched off", () => {
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{[\s\S]*transition: none !important; animation: none !important/);
  });
});

describe("the text is always text", () => {
  // The word is built at run time: the ban on it (src/repo-safety/source-bans.test.ts, test 65) scans every file under src/ with no exemptions,
  // so this guard must not spell it (S-122).
  const banned = new RegExp(["dangerously", "SetInner", "HTML"].join(""));
  it("nothing on the screen sets HTML from a string", () => {
    expect(composer).not.toMatch(banned);
    expect(views).not.toMatch(banned);
  });
  it("the guard really checks something: it would see the prop in a source text", () => {
    expect(`<div ${banned.source}={{ __html: x }} />`).toMatch(banned);
  });
});

// S-108 N3: one noun on every screen. The words say "platform" (Daksh's word, and the switch's), never "place". Comments may use the
// internal word; what is DRAWN (strings, JSX text, aria-labels) may not. (`place-items` is a CSS property, not a word.)
describe("S-108 N3: no 'place' on any screen string", () => {
  const drawn = [
    "components/composer/composer.tsx",
    "components/composer/v3-views.tsx",
    "components/composer/banners.tsx",
    "components/composer/dock.tsx",
    "components/composer/dialogs.tsx",
    "components/composer/howto.tsx",
    "components/composer/toasts.tsx",
    "components/composer/format.ts",
    "lib/composer-v3.ts",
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

// S-116 F1 (Skeptic S-115: the keyboard ring was 'accent at 40% opacity' = 1.79:1 on white; WCAG 1.4.11 needs 3:1). Every focus ring on the
// composer is now the app's solid ring colour (--accent-text), 2 px, and the colour itself is measured here against every background a
// ring is drawn on, in both themes.
describe("S-116 F1: keyboard focus rings are solid and at least 3:1", () => {
  const rules = [...css.matchAll(/([^{}]*:focus-visible[^{}]*)\{([^}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
  it("there are focus-visible rules for the box, the switches, the platform rows and the tiles", () => {
    const sels = rules.map((r) => r.sel).join(" | ");
    expect(sels).toMatch(/textarea:focus-visible/);
    expect(sels).toMatch(/\.c3-sw input:focus-visible \+ \.c3-track/);
    expect(sels).toMatch(/\.c3-mini input:focus-visible \+ \.c3-track/);
    expect(sels).toMatch(/\.c3-pick:focus-visible::after/);
    expect(sels).toMatch(/\.c3-tile:focus-visible/);
  });
  it("every ring on the composer is a SOLID outline of 2 px or more in --accent-text (no colour-mix, no alpha, no transparent), unless it hands the ring to ::after", () => {
    for (const r of rules) {
      if (/outline:\s*none/.test(r.body)) {
        // .c3-pick hands its ring to its ::after (which covers the whole row); that rule is checked in its own entry
        expect(r.sel, r.sel).toMatch(/\.c3-pick:focus-visible$/);
        continue;
      }
      expect(r.body, r.sel).toMatch(/outline:\s*(\d+)px solid var\(--accent-text\);/);
      const px = Number(/outline:\s*(\d+)px/.exec(r.body)![1]);
      expect(px, r.sel).toBeGreaterThanOrEqual(2);
      expect(r.body, r.sel).not.toMatch(/color-mix|transparent|rgba|#[0-9a-f]{4}\b|#[0-9a-f]{8}\b|opacity/i);
    }
    expect(css).not.toMatch(/outline:[^;]*color-mix/);
  });
  it("nothing else on the screen removes a ring (outline none / 0 only on the one rule above)", () => {
    const stripped = css.replace(/\.sv \.c3-pick:focus-visible \{ outline: none; \}/, "");
    expect(stripped).not.toMatch(/outline:\s*(none|0)\b/);
  });
  it("the app-wide ring (links, buttons, chips, dialogs: everything not listed above) is the same solid colour", () => {
    expect(svCss).toMatch(/\.sv :focus-visible \{ outline: 2px solid var\(--accent-text\);/);
  });

  // measured: WCAG 2 contrast of the ring colour against every background it is drawn on
  const theme = (sel: string): Record<string, string> => {
    const start = svCss.indexOf(sel);
    const body = svCss.slice(svCss.indexOf("{", start) + 1, svCss.indexOf("}", start));
    return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{3,8})\b/g)].map((m) => [m[1], m[2]]));
  };
  const lin = (v: number) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const rgb = (hex: string): [number, number, number] => { const h = hex.replace("#", ""); const f = h.length === 3 ? h.split("").map((x) => x + x).join("") : h; return [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16)) as [number, number, number]; };
  const L = (hex: string) => { const [r, g, b] = rgb(hex); return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b); };
  const ratio = (a: string, b: string) => { const x = L(a), y = L(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const mix = (a: string, b: string, pa: number) => { const A = rgb(a), B = rgb(b); return "#" + A.map((v, i) => Math.round(v * pa + B[i] * (1 - pa)).toString(16).padStart(2, "0")).join(""); };

  const light = theme(".sv {");
  const dark = { ...light, ...theme('.sv[data-theme="dark"] {') };
  it("the colour tokens were read (so the measurement below is not vacuous)", () => {
    expect(light["accent-text"]).toBe("#1a6e49");
    expect(dark["accent-text"]).toBe("#5fd39a");
    expect(dark.surface).toBe("#141816");
  });
  for (const [name, t] of [["light", light], ["dark", dark]] as const) {
    // what a ring is drawn next to: the card (surface), the tinted switch bar (subtle), a tile that is switched off (inset), the page (bg),
    // the selected row (accent-soft over surface, 40 %), the dock (surface)
    const grounds: Array<[string, string]> = [
      ["card / dock (surface)", t.surface], ["switch bar (subtle)", t.subtle], ["tile switched off (inset)", t.inset], ["page (bg)", t.bg],
      ["selected row", mix(t["accent-soft"], t.surface, 0.4)],
    ];
    for (const [label, bg] of grounds) {
      it(`${name}: ring colour on ${label} is at least 3:1 (WCAG 1.4.11)`, () => {
        expect(ratio(t["accent-text"], bg)).toBeGreaterThanOrEqual(3);
      });
    }
    it(`${name}: the OLD ring (accent at 40 %) was below 3:1 on the card, which is what the Skeptic measured`, () => {
      expect(ratio(mix(t.accent, t.surface, 0.4), t.surface)).toBeLessThan(3);
    });
  }
});

// S-116 nits N1 + N3 (Skeptic S-115). N1 was also MEASURED in a real browser, 63 widths 320-1440, both states: work/builder/s116/n1-sweep-after.json
describe("S-116 N1: flipping the switch never moves the page under the thumb", () => {
  it("the line under the title is drawn with BOTH states' words in one grid cell (the other one invisible and aria-hidden), so its box is the taller of the two", () => {
    expect(flat).toMatch(/<p id="heroSub" className="c3-lede"><span>\{view\.words\.lede\}<\/span><span className="c3-ghost" aria-hidden="true">\{TOGGLE_WORDS\[on \? "off" : "on"\]\.lede\}<\/span><\/p>/);
    expect(css).toMatch(/\.sv \.c3-lede \{ display: grid; \}/);
    expect(css).toMatch(/\.sv \.c3-lede > span \{ grid-area: 1 \/ 1; \}/);
    expect(css).toMatch(/\.sv \.c3-lede > \.c3-ghost \{ visibility: hidden; \}/);
  });
  it("under 500 px the counter row under the main box always has room for two lines (the ON hint wraps there)", () => {
    expect(css).toMatch(/@media \(max-width: 499px\) \{ \.sv \.c3-main \.c3-cnt \{ min-height: calc\(2 \* 1\.5 \* 13px\); align-items: flex-start; \} \}/);
  });
});

describe("S-116 N3: the avatar initials are readable in both themes", () => {
  it("the initials use --accent-text (not --accent) on the soft green, and both themes measure at least 4.5:1", () => {
    expect(css).toMatch(/\.sv \.c3-av \{[^}]*background: var\(--accent-soft\); color: var\(--accent-text\);/);
    const block = (sel: string) => { const i = svCss.indexOf(sel); return svCss.slice(svCss.indexOf("{", i) + 1, svCss.indexOf("}", i)); };
    const tok = (b: string, n: string) => new RegExp("--" + n + ":\\s*(#[0-9a-fA-F]{6})").exec(b)![1];
    const L = (hex: string) => { const f = (v: number) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; const n = (i: number) => parseInt(hex.slice(1 + i, 3 + i), 16); return 0.2126 * f(n(0)) + 0.7152 * f(n(2)) + 0.0722 * f(n(4)); };
    const ratio = (a: string, b: string) => (Math.max(L(a), L(b)) + 0.05) / (Math.min(L(a), L(b)) + 0.05);
    for (const sel of [".sv {", '.sv[data-theme="dark"] {']) {
      const b = block(sel);
      expect(ratio(tok(b, "accent-text"), tok(b, "accent-soft")), sel).toBeGreaterThanOrEqual(4.5);
    }
    // and the old colour really was the problem in the dark theme (the Skeptic's 3.09)
    const d = block('.sv[data-theme="dark"] {');
    expect(ratio(tok(d, "accent"), tok(d, "accent-soft"))).toBeLessThan(4.5);
  });
});
