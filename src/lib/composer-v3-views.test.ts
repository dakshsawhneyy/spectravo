import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { countersOf, editTab, emptyModel, perPlatformOn, setMain, toggleIncluded, toggleStep, trimForPlatform, type ComposerModel } from "./composer-model";
import { screenView, type ScreenView } from "./composer-v3";
import type { Conns } from "./platform-status";
import { PLATFORM_IDS, type PlatformId } from "@/platforms/rules/common";
import { AllView, EachView, ToggleSwitch, TrimHelper } from "@/components/composer/v3-views";

// The real art files are bundled images (not importable in a node test): the buddy is drawn as a plain <img data-art=...>, which is all
// the tests need to know WHICH pose is on the screen and WHERE.
vi.mock("@/components/sv/art", () => ({
  Buddy: ({ art }: { art: string }) => h("img", { "data-art": art, alt: "", "aria-hidden": "true" }),
  Face: ({ art }: { art: string }) => h("img", { "data-face": art, alt: "", "aria-hidden": "true" }),
}));

// S-114: every state of the right card and the switch, DRAWN for real (react-dom/server), not just computed.

const NONE: Conns = { bluesky: null, x: null, linkedin: null, threads: null };
const BSKY: Conns = { ...NONE, bluesky: { label: "fake.test", active: true } };
const connected = (c: Conns) => Object.fromEntries(PLATFORM_IDS.map((p) => [p, c[p] !== null])) as Record<PlatformId, boolean>;
const LONG = "word ".repeat(62) + "end"; // 313: over Bluesky and X
const fresh = (c: Conns, main = LONG) => setMain(emptyModel(connected(c)), main);
const asOn = (m: ComposerModel) => {
  const s = toggleStep(m, true);
  if (s.kind !== "on") throw new Error("on");
  return s.model;
};
const noop = () => {};
const conn = { connectHref: "/connect?return=/compose", onConnect: noop };
const who = { name: "Daksh", initials: "DA" };
const ref = { current: null };
const viewOf = (m: ComposerModel, c: Conns, picked: PlatformId | null): ScreenView => screenView({ model: m, counters: countersOf(m), conns: c, picked, on: perPlatformOn(m) });

/** The whole right card + the switch, the way composer.tsx draws it. */
const draw = (m: ComposerModel, c: Conns, picked: PlatformId | null = null) => {
  const v = viewOf(m, c, picked);
  const card = h("div", null,
    h(ToggleSwitch, { view: v, busy: false, onChange: noop }),
    h("h2", { id: "rh" }, v.words.heading),
    h(TrimHelper, { view: v, onTrim: noop }),
    v.on
      ? h(EachView, { view: v, conn, who, editorValue: m.tabs[picked ?? "bluesky"].body, taRef: ref, onPick: noop, onSend: noop, onEdit: noop, onUseMain: noop, onCopy: noop })
      : h(AllView, { view: v, conn, onTrim: noop, onSend: noop, onCopy: noop }));
  return renderToStaticMarkup(card);
};
const poses = (html: string) => [...html.matchAll(/data-art="(\w+)"/g)].map((x) => x[1]).sort();

describe("the switch: its name AND its description change with its state, and the ids it points at exist", () => {
  const sw = (m: ComposerModel) => renderToStaticMarkup(h(ToggleSwitch, { view: viewOf(m, BSKY, null), busy: false, onChange: noop }));
  it("OFF: 'Writing for all platforms at once' / 'One text goes everywhere. Switch on to write for one platform at a time.'", () => {
    const html = sw(fresh(BSKY));
    expect(html).toContain('<b id="togT">Writing for all platforms at once</b>');
    expect(html).toContain('<small id="togHelp">One text goes everywhere. Switch on to write for one platform at a time.</small>');
    expect(html).not.toMatch(/checked/);
  });
  it("ON: 'Writing for individual platforms' / 'Pick a platform and write just for it. Switch off to send one text to all.'", () => {
    const html = sw(asOn(fresh(BSKY)));
    expect(html).toContain('<b id="togT">Writing for individual platforms</b>');
    expect(html).toContain('<small id="togHelp">Pick a platform and write just for it. Switch off to send one text to all.</small>');
    expect(html).toMatch(/checked/);
  });
  it("it is a real switch: role=switch, a checkbox, named by #togT and described by #togHelp (both exist, so the description stays valid)", () => {
    for (const m of [fresh(BSKY), asOn(fresh(BSKY))]) {
      const html = sw(m);
      expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*role="switch"|<input[^>]*role="switch"[^>]*type="checkbox"/);
      expect(html).toContain('aria-labelledby="togT"');
      expect(html).toContain('aria-describedby="togHelp"');
      expect(html.match(/id="togT"/g)).toHaveLength(1);
      expect(html.match(/id="togHelp"/g)).toHaveLength(1);
    }
  });
});

describe("OFF: ONE text, every platform on screen as a tile", () => {
  const html = draw(fresh(BSKY), BSKY);
  it("heading and four tiles, in order, each with its chip", () => {
    expect(html).toContain("Where it goes: all platforms");
    const tiles = [...html.matchAll(/data-testid="tile-(\w+)"/g)].map((m) => m[1]);
    expect(tiles).toEqual(["bluesky", "x", "linkedin", "threads"]);
    expect(html.match(/>Connected</g)).toHaveLength(1);
    expect(html.match(/>Coming soon</g)).toHaveLength(3);
    expect(html).not.toContain('data-testid="each-view"');
    expect(html).not.toContain('data-testid="editor"');
  });
  it("every tile has the same excerpt, a meter, and 'Fits (n / limit)' or 'Over by n'", () => {
    expect(html.match(/class="c3-ex"/g)).toHaveLength(4);
    expect(html.match(/class="c3-meter/g)).toHaveLength(4);
    expect(html).toContain("Over by 13.");
    expect(html).toContain("Over by 33.");
    expect(html).toContain("Fits (313 / 3,000)");
    expect(html).toContain("Fits (313 / 500)");
  });
  it("'Trim it' is on the Bluesky tile only (the others are coming soon); the coming-soon tiles offer 'Copy text' instead", () => {
    const tile = (p: string) => html.slice(html.indexOf(`data-testid="tile-${p}"`)).split("</article>")[0];
    expect(tile("bluesky")).toContain(">Trim it<");
    expect(tile("x")).not.toContain(">Trim it<");
    expect(tile("x")).toContain(">Copy text<");
    expect(tile("bluesky")).not.toContain(">Copy text<");
  });
  it("the over tiles are marked over, the meters fill to the real share", () => {
    expect(html.match(/c3-tile over/g)).toHaveLength(2);
    expect(html).toContain('class="c3-meter bad"');
    expect(html).toMatch(/style="width:100%"/);
    expect(html).toMatch(/style="width:10\.4333/); // 313 / 3000
  });
  it("the asleep note names the platforms that cannot be posted to yet", () => {
    expect(html).toContain("X, LinkedIn and Threads are asleep for now");
    expect(html).toContain("Spectravo can&#x27;t post there yet. You can still check the preview and copy the text.");
  });
  it("buddies OFF + over limit: only retrying (the helper); the asleep note has NO buddy (S-116 F4)", () => {
    expect(poses(html)).toEqual(["retrying"]);
    expect(html).toContain("Bluesky is 13 over its limit");
    expect(html).toContain("Nothing is cut for you.");
    expect(html).toContain("Trim it for Bluesky");
  });
  it("nothing over the limit: NO retrying buddy, no helper", () => {
    const ok = draw(fresh(BSKY, "A short one."), BSKY);
    expect(poses(ok)).toEqual([]);
    expect(ok).not.toContain("over its limit");
    expect(ok).toContain("Fits (12 / 300)");
  });
  it("S-116 F4: the asleep note is ONE block of words with no picture in it, in every OFF state that shows it", () => {
    const states: ComposerModel[] = [fresh(BSKY), fresh(BSKY, "A short one."), fresh(NONE, "")];
    for (const m of states) {
      const out = draw(m, m === states[2] ? NONE : BSKY);
      const note = out.slice(out.indexOf('data-testid="sleep-note"')).split("</div></div>")[0];
      expect(note).toContain("asleep for now");
      expect(note).not.toContain("<img");
      expect(note).not.toContain("data-art");
      expect(out).not.toContain('data-art="scheduled"');
    }
  });
  it("nothing to asleep-note when every platform can be sent to or connected: no note at all", () => {
    const all: Conns = { bluesky: { label: "a", active: true }, x: { label: "b", active: true }, linkedin: { label: "c", active: true }, threads: { label: "d", active: true } };
    const out = draw(fresh(all, "hi"), all);
    expect(poses(out)).toEqual([]);
    expect(out).not.toContain("sleep-note");
  });
  it("Bluesky not connected: its chip is a link to connect, not a plain label", () => {
    const html0 = draw(fresh(NONE, "hi"), NONE);
    expect(html0).toContain('<a class="c3-chip bad" href="/connect?return=/compose">Connect Bluesky</a>');
  });
  it("a switched-off platform's tile says Not sending and offers to switch it on", () => {
    const off = draw(toggleIncluded(fresh(BSKY, "hi"), "bluesky"), BSKY);
    const t = off.slice(off.indexOf('data-testid="tile-bluesky"')).split("</article>")[0];
    expect(t).toContain('data-state="off"');
    expect(t).toContain("Not sending.");
    expect(t).toContain("Send to Bluesky");
  });
  it("the text is text: markup in it is escaped (never HTML)", () => {
    const evil = draw(fresh(BSKY, "<script>alert(1)</script> <b>x</b>"), BSKY);
    expect(evil).not.toContain("<script>");
    expect(evil).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });
});

describe("ON, nothing picked", () => {
  const html = draw(asOn(fresh(BSKY)), BSKY);
  it("heading, the list of four, every row 'Main text', every send switch on, no box, no tiles", () => {
    expect(html).toContain("Where it goes: pick a platform");
    expect([...html.matchAll(/data-testid="row-(\w+)"/g)].map((m) => m[1])).toEqual(["bluesky", "x", "linkedin", "threads"]);
    expect([...html.matchAll(/data-testid="state-\w+">([^<]+)</g)].map((m) => m[1])).toEqual(["Main text", "Main text", "Main text", "Main text"]);
    expect(html.match(/data-testid="send-\w+"[^>]*checked=""/g)).toHaveLength(4);
    expect(html).not.toContain('data-testid="editor"');
    expect(html).not.toContain('data-testid="all-view"');
    expect(html).toContain('aria-label="Platforms"');
  });
  it("the unsure buddy and its words show until a platform is picked, and nothing else (ON has no trim helper, no asleep note)", () => {
    expect(poses(html)).toEqual(["unsure"]);
    expect(html).toContain("Which platform is this for?");
    expect(html).toContain("Pick one from the list, then write just for it. Switch a platform off to skip it.");
  });
  it("every row has its own send switch with a real name", () => {
    for (const p of ["Bluesky", "X", "LinkedIn", "Threads"]) expect(html).toContain(`aria-label="Send to ${p}"`);
  });
  it("each row is a button that says pressed or not, and the chips are what it is described by", () => {
    expect(html.match(/class="c3-pick" aria-pressed="false" aria-describedby="chips-\w+"/g)).toHaveLength(4);
    expect(html.match(/id="chips-\w+"/g)).toHaveLength(4);
  });
  it("the over rows say 'over n'", () => {
    expect(html).toContain(">over 13<");
    expect(html).toContain(">over 33<");
  });
});

describe("ON, a platform picked", () => {
  const m = asOn(fresh(BSKY));
  const html = draw(m, BSKY, "bluesky");
  it("'Writing for Bluesky' with its OWN box (named), counter, 'over by', and the preview with the cut part marked", () => {
    expect(html).toContain("Writing for Bluesky");
    expect(html).toContain('aria-label="Bluesky text"');
    expect(html).toContain("313 / 300");
    expect(html).toContain("over by 13");
    expect(html).toContain("Starts from your main text");
    const cut = html.match(/data-testid="cut">([^<]*)</)?.[1] ?? "";
    expect(cut.length).toBe(13);
    expect(html).toContain("Daksh");
  });
  it("the unsure buddy is gone once a platform is picked", () => {
    expect(poses(html)).toEqual([]);
    expect(html).not.toContain("Which platform is this for?");
    expect(html).toContain('aria-pressed="true"');
  });
  it("a picked copy-only platform says so in its preview and offers to copy", () => {
    const li = draw(m, BSKY, "linkedin");
    expect(li).toContain("Writing for LinkedIn");
    expect(li).toContain("copy only for now");
    expect(li).toContain("Copy this version");
    expect(li).toContain(">fits<");
  });
  it("with its own text: the row says Own text and the box offers 'Use the main text again'", () => {
    const own = editTab(m, "bluesky", "my own words").model;
    const o = draw(own, BSKY, "bluesky");
    expect(o).toMatch(/data-testid="state-bluesky">Own text</);
    expect(o).toContain("Use the main text again");
    expect(o).not.toContain("Starts from your main text");
    expect(o).toContain(">fits<");
  });
  it("a send switch off: the row says Not sending and its switch is not checked", () => {
    const off = draw(toggleIncluded(m, "x"), BSKY, "bluesky");
    expect(off).toMatch(/data-testid="state-x">Not sending</);
    expect(off).toMatch(/data-testid="send-x"(?! checked)/);
    expect(off).toMatch(/data-testid="send-bluesky"[^>]*checked=""/);
    const xrow = off.slice(off.indexOf('data-testid="row-x"')).split("</li>")[0];
    expect(xrow).toContain('data-state="off"');
  });
  it("after Trim it: Bluesky is picked, says Own text, fits, and no retrying buddy (the helper is an OFF thing)", () => {
    const r = trimForPlatform(fresh(BSKY), "bluesky");
    const t = draw(r.model, BSKY, r.platform);
    expect(t).toMatch(/data-testid="state-bluesky">Own text</);
    expect(t).toContain("Writing for Bluesky");
    expect(poses(t)).toEqual([]);
    expect(t).toContain(">fits<");
  });
  it("a platform that already left: read-only, no send switch, its own words", () => {
    const g = asOn(fresh(BSKY));
    g.tabs.bluesky = { ...g.tabs.bluesky, status: "scheduled", id: "v" };
    const html2 = draw(g, BSKY, "bluesky");
    expect(html2).toContain("Already scheduled");
    expect(html2).toContain("This text can no longer change here.");
    expect(html2).toContain('readOnly=""');
    expect(html2).not.toContain("over by"); // an already-scheduled text is not 'over' anything: it is out
    expect(html2).not.toContain('data-testid="send-bluesky"');
  });
});

describe("no pose twice, in any state of the right card", () => {
  it("over every state, each pose appears at most once and the allowed poses match the state", () => {
    const states: Array<[string, ComposerModel, Conns, PlatformId | null]> = [
      ["off", fresh(BSKY, "short"), BSKY, null],
      ["off over", fresh(BSKY), BSKY, null],
      ["off none connected", fresh(NONE), NONE, null],
      ["on none", asOn(fresh(BSKY)), BSKY, null],
      ["on picked", asOn(fresh(BSKY)), BSKY, "x"],
      ["on own", editTab(asOn(fresh(BSKY)), "bluesky", "own").model, BSKY, null],
    ];
    for (const [name, m, c, p] of states) {
      const found = poses(draw(m, c, p));
      expect(new Set(found).size, name).toBe(found.length);
      for (const pose of found) expect(["retrying", "unsure"], name).toContain(pose);
      if (perPlatformOn(m)) expect(found, name).toEqual(p ? [] : ["unsure"]);
    }
  });
});

// ---- S-116 F3 / F2: what the controls DO when used ----------------------------------------------------------------------------------
// No jsdom in this repo. The views are plain functions of their props (no hooks), so a test can call them, walk the element tree they
// return and call the handlers they put on the buttons and switches: that proves "this control calls its callback with the right
// platform" (Skeptic S-115 O3: the ON-list send switch could be wired to nothing and every test still passed).
type El = { type: unknown; props: Record<string, unknown> };
function find(node: unknown, pred: (e: El) => boolean): El[] {
  const out: El[] = [];
  const go = (n: unknown): void => {
    if (Array.isArray(n)) return n.forEach(go);
    if (!n || typeof n !== "object" || !("props" in n)) return;
    const e = n as El;
    if (pred(e)) out.push(e);
    if (typeof e.type === "function") go((e.type as (p: unknown) => unknown)(e.props));
    else go(e.props.children);
  };
  go(node);
  return out;
}
const byTestId = (id: string) => (e: El) => e.props["data-testid"] === id;
const textOf = (n: unknown): string => (Array.isArray(n) ? n.map(textOf).join("") : typeof n === "string" || typeof n === "number" ? String(n) : n && typeof n === "object" && "props" in n ? textOf((n as El).props.children) : "");

describe("S-116 F3: the controls call their callbacks with the platform they belong to", () => {
  const calls = () => ({ send: vi.fn(), pick: vi.fn(), trim: vi.fn(), copy: vi.fn(), useMain: vi.fn() });

  it("O3: ON list: each platform's send switch calls onSend(that platform) when changed, and shows whether it is sending", () => {
    const c = calls();
    const m = toggleIncluded(asOn(fresh(BSKY)), "bluesky"); // Bluesky switched off, the rest on
    const tree = h(EachView, { view: viewOf(m, BSKY, null), conn, who, editorValue: "", taRef: ref, onPick: c.pick, onSend: c.send, onEdit: noop, onUseMain: c.useMain, onCopy: c.copy });
    for (const p of PLATFORM_IDS) {
      const sw = find(tree, byTestId(`send-${p}`));
      expect(sw, p).toHaveLength(1);
      expect(sw[0].props.checked, p).toBe(p !== "bluesky");
      expect(sw[0].props["aria-label"]).toMatch(/^Send to /);
      (sw[0].props.onChange as (e: unknown) => void)({ target: { checked: false } });
      expect(c.send).toHaveBeenLastCalledWith(p);
    }
    expect(c.send).toHaveBeenCalledTimes(4);
    expect(c.pick).not.toHaveBeenCalled();
  });

  it("ON list: picking a row calls onPick(that platform), and nothing else", () => {
    const c = calls();
    const tree = h(EachView, { view: viewOf(asOn(fresh(BSKY)), BSKY, null), conn, who, editorValue: "", taRef: ref, onPick: c.pick, onSend: c.send, onEdit: noop, onUseMain: c.useMain, onCopy: c.copy });
    for (const p of PLATFORM_IDS) {
      const row = find(tree, byTestId(`row-${p}`))[0];
      const btn = find(row, (e) => e.type === "button" && typeof e.props.onClick === "function")[0];
      (btn.props.onClick as () => void)();
      expect(c.pick).toHaveBeenLastCalledWith(p);
    }
    expect(c.send).not.toHaveBeenCalled();
  });

  it("F2/O3: OFF tile of a switched-off platform: its 'Send to <platform>' button calls onSend(that platform); the other tiles have no such button", () => {
    const c = calls();
    const m = toggleIncluded(fresh(BSKY, "hi"), "bluesky");
    const tree = h(AllView, { view: viewOf(m, BSKY, null), conn, onTrim: c.trim, onSend: c.send, onCopy: c.copy });
    const tile = find(tree, byTestId("tile-bluesky"))[0];
    const btns = find(tile, (e) => e.type === "button");
    const sendBtn = btns.find((b) => textOf(b.props.children) === "Send to Bluesky");
    expect(sendBtn).toBeDefined();
    (sendBtn!.props.onClick as () => void)();
    expect(c.send).toHaveBeenCalledTimes(1);
    expect(c.send).toHaveBeenCalledWith("bluesky");
    for (const p of ["x", "linkedin", "threads"] as const) {
      expect(find(find(tree, byTestId(`tile-${p}`))[0], (e) => e.type === "button").some((b) => /^Send to/.test(textOf(b.props.children))), p).toBe(false);
    }
  });

  it("F2: every tile can take the cursor: stable id, tabIndex -1 (not an extra Tab stop), named by its own heading that exists once", () => {
    const html = draw(fresh(BSKY, "hi"), BSKY);
    const tree = h(AllView, { view: viewOf(fresh(BSKY, "hi"), BSKY, null), conn, onTrim: noop, onSend: noop, onCopy: noop });
    for (const p of PLATFORM_IDS) {
      const tile = find(tree, byTestId(`tile-${p}`))[0];
      expect(tile.props.id, p).toBe(`tile-${p}`);
      expect(tile.props.tabIndex, p).toBe(-1);
      expect(tile.props["aria-labelledby"], p).toBe(`tile-${p}-h`);
      expect(html.match(new RegExp(` id="tile-${p}-h"`, "g")), p).toHaveLength(1);
      expect(html.match(new RegExp(` id="tile-${p}"`, "g")), p).toHaveLength(1);
    }
  });

  it("OFF tile: 'Trim it' calls onTrim(that platform); the helper's button does too", () => {
    const c = calls();
    const v = viewOf(fresh(BSKY), BSKY, null);
    const tile = find(h(AllView, { view: v, conn, onTrim: c.trim, onSend: c.send, onCopy: c.copy }), byTestId("trim-bluesky"))[0];
    (tile.props.onClick as () => void)();
    expect(c.trim).toHaveBeenLastCalledWith("bluesky");
    const helper = find(h(TrimHelper, { view: v, onTrim: c.trim }), byTestId("trim-it"))[0];
    (helper.props.onClick as () => void)();
    expect(c.trim).toHaveBeenCalledTimes(2);
  });

  it("the one switch passes the NEW state to onChange (checked on -> true, off -> false)", () => {
    const onChange = vi.fn();
    const input = find(h(ToggleSwitch, { view: viewOf(fresh(BSKY), BSKY, null), busy: false, onChange }), byTestId("per-platform-switch"))[0];
    (input.props.onChange as (e: unknown) => void)({ target: { checked: true } });
    (input.props.onChange as (e: unknown) => void)({ target: { checked: false } });
    expect(onChange.mock.calls).toEqual([[true], [false]]);
  });
});

// S-130 S6: the empty states that teach, DRAWN. A tile or a preview with no text says where the post will appear and the ONE next step for that platform.
describe("empty states (S6)", () => {
  const empty = (c: Conns, on = false, picked: PlatformId | null = null) => draw(on ? asOn(fresh(c, "")) : fresh(c, ""), c, picked);
  const words = (html: string) => [...html.matchAll(/data-testid="empty-words">([^<]+)</g)].map((m) => m[1]);
  it("nothing connected, switch OFF: Bluesky says to connect it to send; X, LinkedIn, Threads say they can be copied", () => {
    expect(words(empty(NONE))).toEqual([
      "Your post appears here as you type. Connect Bluesky to send it.",
      "Your post appears here as you type. You can copy it.",
      "Your post appears here as you type. You can copy it.",
      "Your post appears here as you type. You can copy it.",
    ]);
  });
  it("Bluesky connected: its tile just says the post appears as you type (no next step to take)", () => {
    expect(words(empty(BSKY))[0]).toBe("Your post appears here as you type.");
  });
  it("a Bluesky login that stopped: it says to reconnect to send", () => {
    expect(words(empty({ ...NONE, bluesky: { label: "x", active: false } }))[0]).toBe("Your post appears here as you type. Reconnect Bluesky to send it.");
  });
  it("switch ON with a platform picked: the same words under its preview (and only there)", () => {
    expect(words(empty(NONE, true, "bluesky"))).toEqual(["Your post appears here as you type. Connect Bluesky to send it."]);
    expect(words(empty(BSKY, true, "bluesky"))).toEqual(["Your post appears here as you type."]);
    expect(words(empty(BSKY, true, null))).toEqual([]); // nothing picked: the 'Which platform is this for?' words are the empty state
  });
  it("once there is text, the empty words are gone and the text is shown", () => {
    const html = draw(fresh(NONE, "hello there"), NONE);
    expect(words(html)).toEqual([]);
    expect(html).toContain("hello there");
  });
  it("the words never say a preview needs an account (it does not), never use a technical word, and each is one or two short sentences", () => {
    const all = new Set<string>();
    for (const c of [NONE, BSKY, { ...NONE, bluesky: { label: "x", active: false } }]) for (const w of words(empty(c))) all.add(w);
    expect(all.size).toBeGreaterThanOrEqual(4);
    for (const w of all) {
      expect(w, w).not.toMatch(/to see (your|the|a)[a-z ]*preview/i);
      expect(w, w).not.toMatch(/\b(oauth|token|api|provider|facet|queue|worker|webhook|payload|credential|session|cache|endpoint|config)/i);
      expect(w.length, w).toBeLessThanOrEqual(70);
    }
  });
});
