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

const composer = code("components/composer/composer.tsx");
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
    expect(flat).toMatch(/<TrimHelper view=\{view\} onTrim=\{trim\} \/>/);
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
    expect(flat).toMatch(/onSend=\{\(p\) => update\(toggleIncluded\(model, p\)\)\}/);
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
  it("nothing on the screen sets HTML from a string", () => {
    expect(composer).not.toMatch(/dangerouslySetInnerHTML/);
    expect(views).not.toMatch(/dangerouslySetInnerHTML/);
  });
});

// S-108 N3: one noun on every screen. The words say "platform" (Daksh's word, and the switch's), never "place". Comments may use the
// internal word; what is DRAWN (strings, JSX text, aria-labels) may not. (`place-items` is a CSS property, not a word.)
describe("S-108 N3: no 'place' on any screen string", () => {
  const drawn = [
    "components/composer/composer.tsx",
    "components/composer/v3-views.tsx",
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
