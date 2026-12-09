import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { FitArea, escapeAction, shownDiff, type FitAreaProps, type FitOpen } from "@/components/composer/fit-panel";
import { AllView, TrimHelper } from "@/components/composer/v3-views";
import { countersOf, emptyModel, setMain, type ComposerModel } from "./composer-model";
import { screenView } from "./composer-v3";
import type { Conns } from "./platform-status";
import { fit, splitThread } from "@/platforms/rules/fit";
import { PLATFORM_IDS, type PlatformId } from "@/platforms/rules/common";

// M4 S5b: the suggestion panel and the thread preview, DRAWN for real (react-dom/server) and with every button called. There is no jsdom in
// this repo, so the panel is a plain function of its props (no hooks), and a test can walk the tree it returns and press its buttons.
// The wiring that needs a browser (the cursor, the scroll, the Undo message) is pinned in the source below and run for real in s124-report.md.

vi.mock("@/components/sv/art", () => ({
  Buddy: ({ art }: { art: string }) => h("img", { "data-art": art, alt: "", "aria-hidden": "true" }),
  Face: ({ art }: { art: string }) => h("img", { "data-face": art, alt: "", "aria-hidden": "true" }),
}));

type El = { type: unknown; props: Record<string, unknown> };
/** Walk an element tree, calling hook-free function components on the way (the panel's pieces have no hooks). */
function find(node: unknown, pred: (e: El) => boolean, out: El[] = []): El[] {
  if (Array.isArray(node)) {
    node.forEach((n) => find(n, pred, out));
    return out;
  }
  if (!node || typeof node !== "object") return out;
  const e = node as El;
  if (e.props === undefined) return out;
  if (pred(e)) out.push(e);
  if (typeof e.type === "function") find((e.type as (p: unknown) => unknown)(e.props), pred, out);
  find(e.props.children, pred, out);
  return out;
}
const byTestId = (id: string) => (e: El) => e.props["data-testid"] === id;
const textOf = (n: unknown): string => (Array.isArray(n) ? n.map(textOf).join("") : typeof n === "string" || typeof n === "number" ? String(n) : n && typeof n === "object" && "props" in n ? textOf((n as El).props.children) : "");

const LONG = Array.from({ length: 10 }, () => "This is a sentence about shipping the composer today.").join(" ");
const noop = () => {};
const base = (over: Partial<FitAreaProps> = {}): FitAreaProps => ({
  platform: "x", text: LONG, readOnly: false, canSplit: true, splitEnabled: true, open: null, panelRef: { current: null },
  onSuggest: noop, onSplit: noop, onAccept: noop, onDismiss: noop, onAgain: noop, onEditPart: noop, onCopyPart: noop, onCopyAll: noop, ...over,
});
const fitOpen = (text = LONG, p: PlatformId = "x"): FitOpen => ({ kind: "fit", result: fit(text, p), base: text, n: 1 });
const threadOpen = (text = LONG, p: PlatformId = "x"): FitOpen => {
  const result = splitThread(text, p);
  return { kind: "thread", result, base: text, n: 1, parts: result.kind === "thread" ? result.parts.map((x) => x.text) : [] };
};
const draw = (props: FitAreaProps) => renderToStaticMarkup(h(FitArea, props));
const tree = (props: FitAreaProps) => h(FitArea, props);

describe("the buttons (closed)", () => {
  it("'Suggest a fit' is there, never pressed by itself; 'Split into a thread' is drawn on a platform with threads whatever the length, and can be pressed only when there is something to split", () => {
    const html = draw(base());
    expect(html).toContain("Suggest a fit");
    expect(html).toContain("Split into a thread");
    expect(html).not.toMatch(/id="fit-split"[^>]*disabled/);
    expect(html).not.toContain('data-testid="fit-panel"'); // nothing is shown until a button is pressed
    expect(draw(base({ canSplit: false, splitEnabled: false }))).not.toContain("Split into a thread"); // no threads on this platform
  });
  it("S-128 F5: under the limit the thread button is STILL DRAWN (same size, same place), only disabled, with its reason: it must not appear while typing", () => {
    const idle = draw(base({ text: "short", splitEnabled: false }));
    expect(idle).toMatch(/id="fit-split"[^>]*disabled/);
    expect(idle).toContain("Nothing is over the X limit, so there is nothing to split.");
    // the same markup apart from the disabled attribute and the tooltip: nothing that changes the size of the line
    const strip = (s: string) => s.replace(/ disabled=""/g, "").replace(/ title="[^"]*"/g, "").replace(/>short</g, ">x<").replace(/>[^<>]*<\/textarea/g, "></textarea");
    expect(strip(idle)).toBe(strip(draw(base({ text: "short", splitEnabled: true }))));
    expect(draw(base({ readOnly: true, splitEnabled: false }))).toContain("X already left, so its text cannot change.");
  });
  it("the hint says it is one platform only and nothing changes until accepted (true: that is all it does)", () => {
    expect(draw(base())).toContain("A version for X only. Nothing changes until you accept it.");
    expect(draw(base({ platform: "linkedin" }))).toContain("A version for LinkedIn only.");
  });
  it("nothing to suggest for an empty box (button disabled) or a platform that already left (disabled)", () => {
    expect(draw(base({ text: "  " }))).toMatch(/id="fit-suggest"[^>]*disabled/);
    expect(draw(base({ readOnly: true }))).toMatch(/id="fit-suggest"[^>]*disabled/);
    expect(draw(base())).not.toMatch(/id="fit-suggest"[^>]*disabled/);
  });
  it("each button calls its own callback and nothing else", () => {
    const c = { s: vi.fn(), t: vi.fn(), a: vi.fn() };
    const t = tree(base({ onSuggest: c.s, onSplit: c.t, onAccept: c.a }));
    (find(t, byTestId("fit-suggest"))[0].props.onClick as () => void)();
    expect([c.s.mock.calls.length, c.t.mock.calls.length, c.a.mock.calls.length]).toEqual([1, 0, 0]);
    (find(t, byTestId("fit-split"))[0].props.onClick as () => void)();
    expect([c.s.mock.calls.length, c.t.mock.calls.length, c.a.mock.calls.length]).toEqual([1, 1, 0]);
  });
});

describe("the suggestion with its diff", () => {
  const html = draw(base({ open: fitOpen() }));
  it("shows what goes (crossed out) and what stays, in words and in marks, with Accept and Dismiss", () => {
    expect(html).toContain("A version that fits X");
    expect(html).toContain('data-testid="fit-diff"');
    expect(html).toMatch(/<del> This is a sentence about shipping the composer today\./); // the run that goes starts with the space after the last sentence that stays
    expect(html).toContain("<del>Crossed out</del> goes.");
    expect(html).toContain("Everything else stays.");
    expect(html).toContain("Keeps 5 sentences and drops 5 sentences that do not fit. No sentence is cut in the middle.");
    expect(html).toContain(">Accept<");
    expect(html).toContain(">Dismiss<");
    expect(html).toContain("It does not change anything until you press Accept.");
    expect(html).toContain("Your main text and the other platforms stay as they are. You can undo this.");
  });
  it("shows the count before and after, and that it fits", () => {
    const r = fit(LONG, "x");
    if (r.kind !== "suggestion") throw new Error("no suggestion");
    expect(html).toContain(`${r.usedBefore} / 280 now, ${r.used} / 280 after.`);
    expect(html).toContain('<span class="c3-chip ok">fits</span>');
  });
  it("Accept calls onAccept, Dismiss calls onDismiss, and Escape inside the panel dismisses (keyboard)", () => {
    const c = { accept: vi.fn(), dismiss: vi.fn() };
    const t = tree(base({ open: fitOpen(), onAccept: c.accept, onDismiss: c.dismiss }));
    (find(t, byTestId("fit-accept"))[0].props.onClick as () => void)();
    expect(c.accept).toHaveBeenCalledTimes(1);
    expect(c.dismiss).not.toHaveBeenCalled();
    (find(t, byTestId("fit-dismiss"))[0].props.onClick as () => void)();
    expect(c.dismiss).toHaveBeenCalledTimes(1);
    const panel = find(t, byTestId("fit-panel"))[0];
    const stop = vi.fn();
    (panel.props.onKeyDown as (e: unknown) => void)({ key: "Enter", stopPropagation: stop });
    expect(c.dismiss).toHaveBeenCalledTimes(1); // other keys do nothing
    (panel.props.onKeyDown as (e: unknown) => void)({ key: "Escape", stopPropagation: stop });
    expect(c.dismiss).toHaveBeenCalledTimes(2);
    expect(stop).toHaveBeenCalledTimes(1);
  });
  it("the panel can take the cursor (tabIndex -1, labelled by its heading, a region of its own) and says it only once", () => {
    const panel = find(tree(base({ open: fitOpen() })), byTestId("fit-panel"))[0];
    expect(panel.props.tabIndex).toBe(-1);
    expect(panel.props["aria-labelledby"]).toBe("fitH");
    expect(html.match(/id="fitH"/g)).toHaveLength(1);
    expect(html.match(/ id="fit-panel"/g)).toHaveLength(1);
  });
  it("the diff is a real <del>/<ins> (not colour alone): crossed out + a name for it in words", () => {
    const tidyOnly = draw(base({ text: "a  \r\n\r\n\r\n\r\nb", open: fitOpen("a  \r\n\r\n\r\n\r\nb") }));
    expect(tidyOnly).toContain("Tidies spaces and empty lines. Your words stay.");
    const diffBlock = (h2: string) => h2.slice(h2.indexOf('data-testid="fit-diff"'), h2.indexOf('class="c3-diff-key"'));
    expect(diffBlock(tidyOnly)).not.toContain("<del>"); // only spaces change: nothing is crossed out (it would be an invisible strike-through)
    const threads = draw(base({ platform: "threads", text: "Hi #one and #two now. Bye.", open: fitOpen("Hi #one and #two now. Bye.", "threads") }));
    expect(threads).toContain("<del>#two</del>");
    expect(threads).toContain("<ins>two</ins>");
    expect(threads).toContain("<ins>Underlined</ins> is new.");
  });
  it("shownDiff drops a crossed-out run of only spaces", () => {
    expect(shownDiff([{ kind: "same", text: "a" }, { kind: "removed", text: "  \n" }, { kind: "removed", text: "b" }])).toEqual([{ kind: "same", text: "a" }, { kind: "removed", text: "b" }]);
  });
  it("when your text changed after it was made: Accept is GONE, it says so, and offers to ask again", () => {
    const stale = base({ open: fitOpen(), text: LONG + " And I kept typing." });
    const html2 = draw(stale);
    expect(html2).toContain("Your text changed after this was made, so it no longer matches. Ask again for a new one.");
    expect(html2).not.toContain("fit-accept");
    expect(html2).toContain("Suggest again");
    const again = vi.fn();
    (find(tree({ ...stale, onAgain: again }), (e) => e.type === "button" && textOf(e.props.children) === "Suggest again")[0].props.onClick as () => void)();
    expect(again).toHaveBeenCalledTimes(1);
  });
  it("no suggestion: it says why in plain words; the first-sentence-too-long case offers the thread instead (X) and has no Accept", () => {
    const one = "word ".repeat(70).trim() + ". And more.";
    const html2 = draw(base({ text: one, open: fitOpen(one) }));
    expect(html2).toContain("first sentence alone is 70 characters over the X limit");
    expect(html2).toContain("split it into a thread");
    expect(html2).not.toContain("fit-accept");
    expect(draw(base({ text: "Short.", open: fitOpen("Short.") }))).toContain("Already fits X. Nothing to change.");
    expect(draw(base({ platform: "linkedin", canSplit: false, text: "x ".repeat(3000), open: fitOpen("one two three ".repeat(300), "linkedin") }))).not.toContain("split it into a thread");
  });
});

describe("the thread preview", () => {
  const html = draw(base({ open: threadOpen() }));
  it("says it plainly: Spectravo cannot post a thread yet, copy the parts", () => {
    expect(html).toContain("X thread: preview");
    expect(html).toContain("Spectravo cannot post a thread yet. Copy the parts and post them one after the other on X yourself.");
    expect(html).toContain("The text in the box above is not changed.");
  });
  it("NEVER offers to schedule a thread: no schedule/post/send word and no such button anywhere in the preview", () => {
    const panel = html.slice(html.indexOf('data-testid="fit-panel"'));
    expect(panel).not.toMatch(/schedul/i);
    expect(panel).not.toMatch(/post it|post now|send it|publish/i);
    const buttons = find(tree(base({ open: threadOpen() })), (e) => e.type === "button").map((b) => textOf(b.props.children));
    expect(buttons.sort()).toEqual(["Close", "Copy all parts", "Copy part 1", "Copy part 2", "Split into a thread", "Suggest a fit"]);
  });
  it("numbered parts, each editable with its own counter, and every one fits", () => {
    expect(html).toContain("Part 1 of 2");
    expect(html).toContain("Part 2 of 2");
    expect(html.match(/<textarea/g)).toHaveLength(2);
    expect(html.match(/>fits</g)).toHaveLength(2);
    expect(html).toMatch(/1\/2<\/textarea>/);
    expect(html).toMatch(/2\/2<\/textarea>/);
  });
  it("an edited part that is too long shows 'over by N' (the numbers follow the edit)", () => {
    const o = threadOpen();
    if (o.kind !== "thread") throw new Error("no");
    const long = draw(base({ open: { ...o, parts: [o.parts[0] + " " + "x".repeat(60), o.parts[1]] } }));
    expect(long).toMatch(/over by \d+/);
  });
  it("copy part N copies THAT part's text as it is now (after editing); 'Copy all' copies every part; editing calls onEditPart(i, text)", () => {
    const o = threadOpen();
    if (o.kind !== "thread") throw new Error("no");
    const copy = vi.fn();
    const all = vi.fn();
    const edit = vi.fn();
    const t = tree(base({ open: { ...o, parts: ["edited one 1/2", o.parts[1]] }, onCopyPart: copy, onCopyAll: all, onEditPart: edit }));
    (find(t, byTestId("copy-part-1"))[0].props.onClick as () => void)();
    expect(copy).toHaveBeenLastCalledWith(0, "edited one 1/2");
    (find(t, byTestId("copy-part-2"))[0].props.onClick as () => void)();
    expect(copy).toHaveBeenLastCalledWith(1, o.parts[1]);
    (find(t, byTestId("copy-all-parts"))[0].props.onClick as () => void)();
    expect(all).toHaveBeenCalledWith(["edited one 1/2", o.parts[1]]);
    (find(t, byTestId("part-ta-2"))[0].props.onChange as (e: unknown) => void)({ target: { value: "typed" } });
    expect(edit).toHaveBeenCalledWith(1, "typed");
  });
  it("one sentence longer than a whole post: the preview says so, and marks the parts", () => {
    const one = Array.from({ length: 80 }, (_, i) => `word${i % 10}`).join(" ") + ".";
    const html2 = draw(base({ platform: "bluesky", text: one, open: threadOpen(one, "bluesky") }));
    expect(html2).toContain("sentence is longer than a whole post on its own, so it is cut between words");
    expect(html2).toContain("starts or ends inside a long sentence");
  });
  it("'can't split' (a link longer than a whole Bluesky post): plain reason, no parts, nothing to copy", () => {
    const text = "See https://example.com/" + "a".repeat(400) + " ok. " + "More here. ".repeat(40);
    const html2 = draw(base({ platform: "bluesky", text, open: threadOpen(text, "bluesky") }));
    expect(html2).toContain("A single link in this text is longer than a whole Bluesky post (300), and Spectravo will not cut inside it. Shorten it first.");
    expect(html2).not.toContain("<textarea");
    expect(html2).not.toContain("Copy all parts");
  });
});

describe("the over-limit helper and tile: 'suggest a fit' sits next to 'Trim it' (same condition: only where Trim it is)", () => {
  const BSKY: Conns = { bluesky: { label: "fake.test", active: true }, x: null, linkedin: null, threads: null };
  const connected = Object.fromEntries(PLATFORM_IDS.map((p) => [p, BSKY[p] !== null])) as Record<PlatformId, boolean>;
  const m: ComposerModel = setMain(emptyModel(connected), "word ".repeat(62) + "end");
  const v = screenView({ model: m, counters: countersOf(m), conns: BSKY, picked: null, on: false });
  it("Bluesky (connected, over): the helper and its tile offer it; X and the others (coming soon) do not", () => {
    const onSuggest = vi.fn();
    const helper = find(h(TrimHelper, { view: v, onTrim: noop, onSuggest }), byTestId("suggest-it"));
    expect(helper).toHaveLength(1);
    (helper[0].props.onClick as () => void)();
    expect(onSuggest).toHaveBeenLastCalledWith("bluesky");
    const all = h(AllView, { view: v, conn: { connectHref: "/c", onConnect: noop }, onTrim: noop, onSend: noop, onCopy: noop, onSuggest });
    const tile = find(all, byTestId("suggest-bluesky"));
    expect(tile).toHaveLength(1);
    (tile[0].props.onClick as () => void)();
    expect(onSuggest).toHaveBeenLastCalledWith("bluesky");
    for (const p of ["x", "linkedin", "threads"]) expect(find(all, byTestId(`suggest-${p}`)), p).toHaveLength(0);
  });
  it("without the callback nothing new is drawn (the approved screen is unchanged)", () => {
    expect(renderToStaticMarkup(h(TrimHelper, { view: v, onTrim: noop }))).not.toContain("suggest a fit");
    expect(renderToStaticMarkup(h(AllView, { view: v, conn: { connectHref: "/c", onConnect: noop }, onTrim: noop, onSend: noop, onCopy: noop }))).not.toContain("Suggest a fit");
  });
  it("no new pose: the helper still has exactly the retrying buddy, the tiles none", () => {
    const html = renderToStaticMarkup(h("div", null, h(TrimHelper, { view: v, onTrim: noop, onSuggest: noop }), h(AllView, { view: v, conn: { connectHref: "/c", onConnect: noop }, onTrim: noop, onSend: noop, onCopy: noop, onSuggest: noop })));
    expect([...html.matchAll(/data-art="(\w+)"/g)].map((x) => x[1])).toEqual(["retrying"]);
  });
});

// ---- what the panel's files may and may not contain (read as text; the structure checks are in fit-wiring.test.ts) -------------------------
const root = join(__dirname, "..");
const code = (f: string) =>
  readFileSync(join(root, f), "utf8")
    .split("\n")
    .filter((l) => !/^\s*(\/\/|\/\*|\*)/.test(l))
    .join("\n");
const useFit = code("components/composer/use-fit.ts");
const actions = code("lib/fit-actions.ts");
const panelSrc = code("components/composer/fit-panel.tsx");

describe("the panel's files", () => {
  it("the thread preview has no way to schedule: no schedule, publish or post call and no import of the schedule/publish path", () => {
    expect(panelSrc).not.toMatch(/moveDraft|schedule|publish|postNow|moveToScheduled/i);
    expect(useFit + actions).not.toMatch(/moveDraft|schedule|publish|moveToScheduled/i);
    expect(panelSrc + useFit + actions).not.toMatch(/\bfetch\(/);
  });
  it("the Copy buttons copy through the one honest path (clipboard.ts): no bare navigator.clipboard call that says 'Copied' without looking at the answer", () => {
    expect(useFit + panelSrc).not.toMatch(/navigator\.clipboard/);
    expect(useFit).toMatch(/copyAndSay\(/);
    expect(code("components/composer/composer.tsx")).not.toMatch(/navigator\.clipboard/);
  });
  it("the log: written when a suggestion is OPENED, answered on Accept / Dismiss / Undo, best effort and silent; the composer never writes it", () => {
    expect(useFit.match(/recordSuggestionAction\(/g)).toHaveLength(1);
    expect(useFit.match(/resolveSuggestionAction\(/g)).toHaveLength(1);
    expect(code("components/composer/composer.tsx")).not.toMatch(/recordSuggestionAction|resolveSuggestionAction/);
  });
  it("copy: plain words, never a claim about reach or about rewriting by itself", () => {
    expect(panelSrc + useFit + actions).not.toMatch(/reach|engagement|rewrit|AI\b|automatic|algorithm|boost|optimi[sz]/i);
  });
  it("no art in the panel: no new pose (the buddies are the screen's three, once each)", () => {
    expect(panelSrc + useFit).not.toMatch(/Buddy|\bFace\b|\bart=/);
  });
  it("the panel shows text as text: nothing sets HTML from a string", () => {
    expect(panelSrc).not.toMatch(/dangerously/);
  });
});

describe("Escape in the panel (S-128 F10)", () => {
  it("in a part's text box Escape only takes the cursor out of the box (onto the panel); it never closes the panel, so no edit is lost", () => {
    expect(escapeAction({ tagName: "TEXTAREA" } as unknown as EventTarget)).toBe("leave-field");
    expect(escapeAction({ tagName: "BUTTON" } as unknown as EventTarget)).toBe("dismiss");
    expect(escapeAction(null)).toBe("dismiss");
    const o = threadOpen();
    const onDismiss = vi.fn();
    const focus = vi.fn();
    const key = (target: { tagName: string }) => ({ key: "Escape", target, currentTarget: { focus }, stopPropagation: vi.fn() });
    const panel = find(tree(base({ open: o, onDismiss })), byTestId("fit-panel"))[0];
    (panel.props.onKeyDown as (e: unknown) => void)(key({ tagName: "TEXTAREA" }));
    expect(onDismiss).not.toHaveBeenCalled();
    expect(focus).toHaveBeenCalledTimes(1);
    (panel.props.onKeyDown as (e: unknown) => void)(key({ tagName: "SECTION" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
  it("other keys do nothing", () => {
    const onDismiss = vi.fn();
    const panel = find(tree(base({ open: fitOpen(), onDismiss })), byTestId("fit-panel"))[0];
    (panel.props.onKeyDown as (e: unknown) => void)({ key: "a", target: { tagName: "SECTION" }, currentTarget: { focus: vi.fn() }, stopPropagation: vi.fn() });
    expect(onDismiss).not.toHaveBeenCalled();
  });
});

describe("the thread part boxes cannot make the page wider than a phone (S-128 F1)", () => {
  // `field-sizing: content` makes a box as wide as its longest unbreakable run (a normal 85-character link): the Skeptic measured 456 px boxes
  // and a 532 px page at 390. These two rules keep the column and the box inside the panel. They are checked in a real browser at 390 px in
  // s128-report.md; this pin only stops the rules from being deleted without anyone noticing.
  const css = readFileSync(join(__dirname, "..", "app", "sv", "composer-v3.css"), "utf8");
  const rule = (sel: string) => css.split("\n").filter((l) => l.startsWith(sel + " {")).join("\n");
  it("the parts list is one column that may shrink, and each item may shrink", () => {
    expect(rule(".sv .c3-parts")).toMatch(/display:\s*grid/);
    expect(rule(".sv .c3-parts")).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)/);
    expect(rule(".sv .c3-parts li")).toMatch(/min-width:\s*0/);
  });
  it("a part's box takes the column's width and never more, and still follows its text in height", () => {
    const r = rule(".sv .c3-parts textarea");
    expect(r).toMatch(/width:\s*100%/);
    expect(r).toMatch(/min-width:\s*0/);
    expect(r).toMatch(/field-sizing:\s*content/);
  });
});
