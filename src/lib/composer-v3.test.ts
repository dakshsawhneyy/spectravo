import { describe, expect, it } from "vitest";
import {
  cutAt, editTab, emptyModel, modelFromDraft, perPlatformOn, relink, rowState, setAllIncluded, setMain, toPayload, toggleIncluded, toggleStep, trimForPlatform,
  countersOf, ownTextTabs, type ComposerModel,
} from "./composer-model";
import { buddyPlan, connectionChip, emptyWords, goesTo, isLive, platformNotes, screenView, sleepNote, sleepers, STATUS_WORDS, trimHelper } from "./composer-v3";
import { counterState } from "@/platforms/rules/counter";
import type { Conns } from "./platform-status";
import type { WireDraft } from "./autosave";
import { PLATFORM_IDS, type PlatformId } from "@/platforms/rules/common";

// S-114: what the composer v3 screen says and shows, for every state and every connection state. No browser: the screen draws exactly
// what screenView / goesTo / buddyPlan return (composer-v3-views.test.ts draws them for real), and the moves between states are walked
// below with the same model functions the screen calls.

const NONE: Conns = { bluesky: null, x: null, linkedin: null, threads: null };
const BSKY: Conns = { ...NONE, bluesky: { label: "fake.test", active: true } };
const STOPPED: Conns = { ...NONE, bluesky: { label: "fake.test", active: false } };
const connected = (c: Conns) => Object.fromEntries(PLATFORM_IDS.map((p) => [p, c[p] !== null])) as Record<PlatformId, boolean>;
const fresh = (c: Conns, main = "hello") => setMain(emptyModel(connected(c)), main);
const bar = (m: ComposerModel, c: Conns, on = false) => {
  const g = goesTo(m, c, on);
  return `${g.title}${g.sub ? ". " + g.sub : ""}`;
};
const LONG = "word ".repeat(62) + "end"; // 313 characters: over Bluesky (300) and X (280), fits LinkedIn (3000) and Threads (500)

describe("the bottom bar says exactly what will happen, from the real data", () => {
  it("nothing connected: nothing will be sent, and it says what to do; every platform is copy-only", () => {
    expect(goesTo(fresh(NONE), NONE, false)).toEqual({
      title: "Nothing will be sent",
      sub: "Connect Bluesky to send. X, LinkedIn, Threads are copy-only for now.",
    });
  });

  it("S-116 N2: with nothing connected the bar never says 'switch on a connected platform' (impossible) and never calls Bluesky copy-only (it is sendable once connected)", () => {
    const sub = goesTo(fresh(NONE), NONE, false).sub;
    expect(sub).not.toMatch(/connected platform/);
    expect(sub).not.toMatch(/Bluesky[^.]*copy-only/);
    expect(sub).toMatch(/^Connect Bluesky to send\./);
    // Bluesky not connected AND switched off: connect it, and switch it on
    expect(bar(toggleIncluded(fresh(NONE), "bluesky"), NONE)).toBe("Nothing will be sent. Connect Bluesky and switch it on to send. X, LinkedIn, Threads are copy-only for now. Not sending: Bluesky.");
  });

  it("Bluesky connected: 'Goes to: Bluesky.' and the other three are copy-only (the mockup's sentence)", () => {
    expect(goesTo(fresh(BSKY), BSKY, false)).toEqual({ title: "Goes to: Bluesky", sub: "X, LinkedIn, Threads are copy-only for now." });
  });

  it("Bluesky with its own text, switch ON: 'Goes to: Bluesky (own text). X, LinkedIn, Threads are copy-only for now.' (the brief's example)", () => {
    const m = editTab(trimForPlatformless(fresh(BSKY)), "bluesky", "my own words").model;
    expect(bar(m, BSKY, true)).toBe("Goes to: Bluesky (own text). X, LinkedIn, Threads are copy-only for now.");
  });

  it("'(own text)' is only said while the switch is ON", () => {
    const m = editTab(trimForPlatformless(fresh(BSKY)), "bluesky", "my own words").model;
    expect(goesTo(m, BSKY, false).title).toBe("Goes to: Bluesky");
  });

  it("Bluesky switched off: nothing will be sent, and it says Bluesky is not sending", () => {
    const m = toggleIncluded(fresh(BSKY), "bluesky");
    expect(bar(m, BSKY)).toBe("Nothing will be sent. Switch on a connected platform or connect one. X, LinkedIn, Threads are copy-only for now. Not sending: Bluesky.");
  });

  it("a copy-only platform switched off leaves the copy-only list and joins 'Not sending'", () => {
    const m = toggleIncluded(toggleIncluded(fresh(BSKY), "x"), "threads");
    expect(bar(m, BSKY)).toBe("Goes to: Bluesky. LinkedIn is copy-only for now. Not sending: X, Threads.");
  });

  it("a second connected platform joins 'Goes to' (computed, not fixed)", () => {
    const two: Conns = { ...BSKY, x: { label: "x_user", active: true } };
    expect(goesTo(fresh(two), two, false)).toEqual({ title: "Goes to: Bluesky, X", sub: "LinkedIn, Threads are copy-only for now." });
  });

  it("a login that stopped working is NOT 'Goes to': it says to reconnect first", () => {
    expect(bar(fresh(STOPPED), STOPPED)).toBe("Nothing will be sent. Reconnect Bluesky first: the saved login stopped working. X, LinkedIn, Threads are copy-only for now.");
  });

  it("a platform that already left is said, and does not count as going out now", () => {
    const m = fresh(BSKY);
    m.tabs.bluesky = { ...m.tabs.bluesky, status: "scheduled", id: "v1" };
    expect(bar(m, BSKY)).toBe("Nothing will be sent. X, LinkedIn, Threads are copy-only for now. Already out: Bluesky.");
    for (const p of PLATFORM_IDS) m.tabs[p] = { ...m.tabs[p], status: "scheduled", id: p };
    expect(goesTo(m, BSKY, false).title).toBe("Already scheduled");
  });

  it("isLive: an account with a working login", () => {
    expect(isLive(fresh(BSKY), BSKY, "bluesky")).toBe(true);
    expect(isLive(fresh(STOPPED), STOPPED, "bluesky")).toBe(false);
    expect(isLive(fresh(BSKY), BSKY, "x")).toBe(false);
  });
});

// a model with the switch ON and nothing edited yet (what the user has right after flipping it)
function trimForPlatformless(m: ComposerModel): ComposerModel {
  const s = toggleStep(m, true);
  if (s.kind !== "on") throw new Error("expected on");
  return s.model;
}

describe("the chip next to every platform name", () => {
  it("Connected / Coming soon like the mockup, plus the two honest Bluesky states (connect, reconnect), plus 'Already scheduled'", () => {
    const chip = (m: ComposerModel, c: Conns, p: PlatformId) => connectionChip(m, c, p, STATUS_WORDS);
    expect(chip(fresh(BSKY), BSKY, "bluesky")).toEqual({ text: "Connected", tone: "ok", action: null });
    expect(chip(fresh(BSKY), BSKY, "x")).toEqual({ text: "Coming soon", tone: "soon", action: null });
    expect(chip(fresh(BSKY), BSKY, "linkedin")).toEqual({ text: "Coming soon", tone: "soon", action: null });
    expect(chip(fresh(NONE), NONE, "bluesky")).toEqual({ text: "Connect Bluesky", tone: "bad", action: "connect" });
    expect(chip(fresh(STOPPED), STOPPED, "bluesky")).toEqual({ text: "Reconnect Bluesky", tone: "bad", action: "reconnect" });
    const m = fresh(BSKY);
    m.tabs.bluesky = { ...m.tabs.bluesky, status: "published", id: "v" };
    expect(chip(m, BSKY, "bluesky")).toEqual({ text: "Already live", tone: "off", action: null });
  });

  it("the 'asleep for now' note is about the platforms nobody can connect yet, and says so in plain words", () => {
    expect(sleepers(fresh(BSKY))).toEqual(["x", "linkedin", "threads"]);
    expect(sleepers(fresh(NONE))).toEqual(["x", "linkedin", "threads"]); // Bluesky is 'Not connected', not asleep: it can be connected
    expect(sleepNote(["x", "linkedin", "threads"])).toEqual({ title: "X, LinkedIn and Threads are asleep for now", text: "Spectravo can't post there yet. You can still check the preview and copy the text." });
    expect(sleepNote(["x"]).title).toBe("X is asleep for now");
  });
});

describe("the trim helper: only when a platform is REALLY over its limit", () => {
  const helper = (m: ComposerModel, c: Conns) => trimHelper(m, countersOf(m), c);
  it("nothing over: no helper", () => {
    expect(helper(fresh(BSKY, "short"), BSKY)).toBeNull();
    expect(helper(fresh(BSKY, "word ".repeat(55) + "end"), BSKY)).toBeNull(); // 278 characters: fits Bluesky (300) and X (280)
  });
  it("exactly at the limit is not over; one more is", () => {
    expect(helper(fresh(BSKY, "x".repeat(280)), BSKY)).toBeNull(); // the tightest limit of the connected ones is X's 280 only once X is on; here X is copy-only but still counted
    expect(helper(fresh(BSKY, "x".repeat(281)), BSKY)).toMatchObject({ platform: "x", over: 1, canTrim: false });
    const bsOnly = toggleIncluded(fresh(BSKY, "x".repeat(300)), "x");
    expect(helper(bsOnly, BSKY)).toBeNull();
    expect(helper(toggleIncluded(fresh(BSKY, "x".repeat(301)), "x"), BSKY)).toMatchObject({ platform: "bluesky", over: 1, canTrim: true });
  });
  it("Bluesky first (the one Spectravo can send to), with the real 'over by'", () => {
    const h = helper(fresh(BSKY, LONG), BSKY);
    expect(h).toEqual({ platform: "bluesky", over: 313 - 300, canTrim: true });
  });
  it("only a platform nobody can post to is over: it says so, but offers no Trim it button", () => {
    const m = fresh(BSKY, "y".repeat(290)); // fits Bluesky (300), over X (280)
    expect(helper(m, BSKY)).toEqual({ platform: "x", over: 10, canTrim: false });
  });
  it("a platform that is switched off or already left does not count", () => {
    expect(helper(toggleIncluded(fresh(BSKY, LONG), "bluesky"), BSKY)).toEqual({ platform: "x", over: 33, canTrim: false });
    const m = toggleIncluded(toggleIncluded(fresh(BSKY, LONG), "bluesky"), "x");
    expect(helper(m, BSKY)).toBeNull();
  });
  it("not connected: Bluesky over its limit still gets the helper (it is copy-only), without a button", () => {
    expect(helper(fresh(NONE, LONG), NONE)).toMatchObject({ platform: "bluesky", canTrim: false });
  });
});

describe("the buddies: which pose, when, never twice", () => {
  const plan = buddyPlan;
  const helper = { platform: "bluesky" as const, over: 5, canTrim: true };
  it("post is always there", () => {
    for (const on of [false, true]) expect(plan({ on, picked: null, helper: null }).post).toBe(true);
  });
  it("retrying ONLY while a platform is really over its limit AND the tiles are showing", () => {
    expect(plan({ on: false, picked: null, helper }).retrying).toBe(true);
    expect(plan({ on: false, picked: null, helper: null }).retrying).toBe(false);
    expect(plan({ on: true, picked: null, helper }).retrying).toBe(false);
  });
  it("unsure ONLY until a platform is picked (switch ON)", () => {
    expect(plan({ on: true, picked: null, helper: null }).unsure).toBe(true);
    expect(plan({ on: true, picked: "bluesky", helper: null }).unsure).toBe(false);
    expect(plan({ on: false, picked: null, helper: null }).unsure).toBe(false);
  });
  it("S-116 F4: there is NO scheduled buddy on the composer in any state, and the plan has no input for it either", () => {
    // the 'asleep for now' note is a platform fact, not a post state (website/ART.md: one buddy = one post state)
    expect(plan({ on: false, picked: null, helper: null })).toEqual({ post: true, retrying: false, unsure: false });
    expect(Object.keys(plan({ on: false, picked: null, helper: null }))).not.toContain("scheduled");
    // even with every platform asleep (the screen still says so in words), the plan is the same
    const m = fresh(NONE);
    expect(sleepers(m)).toEqual(["x", "linkedin", "threads"]);
    expect(screenView({ model: m, counters: countersOf(m), conns: NONE, picked: null, on: false }).buddies).not.toHaveProperty("scheduled");
  });
  it("over every combination of the inputs, the poses on screen are all different (a plan is a set of three flags, one per pose)", () => {
    for (const on of [false, true]) for (const picked of [null, "bluesky"] as const) for (const h of [null, helper]) {
      const p = plan({ on, picked, helper: h });
      expect(Object.keys(p).sort()).toEqual(["post", "retrying", "unsure"]);
      // ON: only post (+ unsure until a pick); OFF: post (+ retrying)
      if (on) expect(p.retrying).toBe(false);
      else expect(p.unsure).toBe(false);
    }
  });
});

// ---- the moves between states, walked with the model functions the screen calls ------------------------------------------------------
const view = (m: ComposerModel, c: Conns, picked: PlatformId | null) => screenView({ model: m, counters: countersOf(m), conns: c, picked, on: perPlatformOn(m) });
/** what the server does after "Use one text" with confirmReplace (text-mode.ts): every included draft tab becomes linked and equal to main */
const serverReplace = (m: ComposerModel): ComposerModel => {
  const n: ComposerModel = { ...m, mode: "same", tabs: { ...m.tabs } };
  for (const p of PLATFORM_IDS) {
    const t = n.tabs[p];
    if (t.status === "draft" && t.included) n.tabs[p] = { ...t, linked: true, body: m.main };
  }
  return n;
};

describe("every state of the screen, walked", () => {
  it("OFF (a new draft): ALL four platforms are tiles, each with its excerpt, fill meter, Fits / Over by, and chip; no list, nothing picked", () => {
    const v = view(fresh(BSKY, LONG), BSKY, null);
    expect(v.on).toBe(false);
    expect(v.words.label).toBe("Writing for all platforms at once");
    expect(v.tiles.map((t) => t.p)).toEqual(["bluesky", "x", "linkedin", "threads"]);
    expect(v.tiles.map((t) => [t.used, t.limit, t.over])).toEqual([[313, 300, 13], [313, 280, 33], [313, 3000, 0], [313, 500, 0]]);
    expect(v.tiles.map((t) => t.chip.text)).toEqual(["Connected", "Coming soon", "Coming soon", "Coming soon"]);
    expect(v.tiles.map((t) => t.canTrim)).toEqual([true, false, false, false]); // Trim it: Bluesky only while the others are coming soon
    expect(v.tiles.every((t) => t.text === LONG)).toBe(true); // one text goes to every platform
    expect(v.editor).toBeNull();
    expect(v.buddies).toEqual({ post: true, retrying: true, unsure: false });
  });

  it("OFF and nothing over the limit: no retrying buddy, no helper", () => {
    const v = view(fresh(BSKY, "short and sweet"), BSKY, null);
    expect(v.helper).toBeNull();
    expect(v.buddies.retrying).toBe(false);
    expect(v.tiles.every((t) => t.over === 0 && !t.canTrim)).toBe(true);
  });

  it("ON, nothing picked: the list of four, every one 'Main text', every send switch on, NO editor, the unsure buddy shows", () => {
    const on = trimForPlatformless(fresh(BSKY, LONG));
    const v = view(on, BSKY, null);
    expect(v.on).toBe(true);
    expect(v.words.label).toBe("Writing for individual platforms");
    expect(v.rows.map((r) => r.stateWord)).toEqual(["Main text", "Main text", "Main text", "Main text"]);
    expect(v.rows.every((r) => r.sending && !r.selected)).toBe(true);
    expect(v.rows.map((r) => r.over)).toEqual([13, 33, 0, 0]);
    expect(v.editor).toBeNull();
    expect(v.buddies).toEqual({ post: true, retrying: false, unsure: true });
    expect(toPayload(on)).toEqual(toPayload(fresh(BSKY, LONG))); // turning it ON changes nothing that is saved: every platform stays included and on the main text
  });

  it("ON, Bluesky picked: 'Writing for Bluesky' with its OWN box, its counter, its preview with the cut marked; the unsure buddy is gone", () => {
    const on = trimForPlatformless(fresh(BSKY, LONG));
    const v = view(on, BSKY, "bluesky");
    expect(v.editor).toMatchObject({ p: "bluesky", name: "Bluesky", used: 313, limit: 300, over: 13, own: false, readOnly: false, copyable: false });
    expect(v.editor!.preview[0] + v.editor!.preview[1]).toBe(LONG);
    expect([...v.editor!.preview[0]].length).toBe(300);
    expect(v.rows.find((r) => r.p === "bluesky")!.selected).toBe(true);
    expect(v.buddies.unsure).toBe(false);
    // a copy-only platform picked: its preview says it is copy-only, and offers to copy
    expect(view(on, BSKY, "linkedin").editor).toMatchObject({ p: "linkedin", copyable: true, over: 0 });
  });

  it("typing in the picked platform's box gives it OWN text: the row says Own text, the counter and the bar follow, the main text and the others do not move", () => {
    let m = trimForPlatformless(fresh(BSKY, LONG));
    m = editTab(m, "bluesky", "Calendar view shipped today.").model;
    const v = view(m, BSKY, "bluesky");
    expect(v.rows.map((r) => r.stateWord)).toEqual(["Own text", "Main text", "Main text", "Main text"]);
    expect(v.editor).toMatchObject({ used: 28, over: 0, own: true });
    expect(v.goes.title).toBe("Goes to: Bluesky (own text)");
    expect(v.tiles.find((t) => t.p === "x")!.text).toBe(LONG);
    expect(v.helper?.platform).toBe("x"); // X is still over its limit (OFF would say so)
  });

  it("a send switch off: that row says Not sending, the bar says so, everything else is as it was", () => {
    const m = toggleIncluded(trimForPlatformless(fresh(BSKY, LONG)), "x");
    const v = view(m, BSKY, null);
    expect(v.rows.map((r) => r.stateWord)).toEqual(["Main text", "Not sending", "Main text", "Main text"]);
    expect(v.rows.find((r) => r.p === "x")).toMatchObject({ sending: false, over: 0 }); // not sending: it does not shout 'over' any more
    expect(v.goes.sub).toBe("LinkedIn, Threads are copy-only for now. Not sending: X.");
    expect(m.tabs.x.body).toBe(LONG); // switching off never touches its text
  });

  it("every platform has its own send switch, connected or not (skip a platform)", () => {
    const v = view(trimForPlatformless(fresh(BSKY)), BSKY, null);
    expect(v.rows.every((r) => r.canSwitch)).toBe(true);
  });

  it("OFF with a switched-off platform: its tile says Not sending (and offers to switch it on), so OFF never hides a skipped platform", () => {
    const m = toggleIncluded(fresh(BSKY, LONG), "bluesky");
    const v = view(m, BSKY, null);
    expect(v.tiles[0]).toMatchObject({ p: "bluesky", state: "off", canTrim: false });
    expect(v.helper).toMatchObject({ platform: "x" }); // the skipped platform does not make the helper talk about it
  });

  it("OFF with own texts ASKS FIRST, naming them; 'Keep separate' changes nothing", () => {
    let m = trimForPlatformless(fresh(BSKY, LONG));
    m = editTab(m, "bluesky", "B own").model;
    m = editTab(m, "linkedin", "L own").model;
    const step = toggleStep(m, false);
    expect(step).toEqual({ kind: "confirm", places: ["bluesky", "linkedin"] });
    expect(m.tabs.bluesky.body).toBe("B own"); // asking threw nothing away
    expect(perPlatformOn(m)).toBe(true); // 'Keep separate': the switch stays ON, the texts stay
  });

  it("'Use one text' re-includes EVERY platform first, then the server replaces: everything says the main text and the switch is OFF", () => {
    let m = trimForPlatformless(fresh(BSKY, LONG));
    m = toggleIncluded(editTab(m, "bluesky", "B own").model, "bluesky"); // own text AND switched off: still asked about
    m = toggleIncluded(m, "x");
    expect(toggleStep(m, false)).toEqual({ kind: "confirm", places: ["bluesky"] });
    const reIncluded = setAllIncluded(m);
    expect(PLATFORM_IDS.every((p) => reIncluded.tabs[p].included)).toBe(true);
    const after = serverReplace(reIncluded);
    expect(PLATFORM_IDS.map((p) => after.tabs[p].body)).toEqual([LONG, LONG, LONG, LONG]);
    expect(perPlatformOn(after)).toBe(false);
    const v = view(after, BSKY, null);
    expect(v.on).toBe(false);
    expect(v.tiles.every((t) => t.state === "main")).toBe(true);
    // negative: replacing WITHOUT re-including would leave the switched-off platform's own text behind, and the switch could not say OFF
    expect(perPlatformOn(serverReplace(m))).toBe(true);
  });

  it("Trim it: switch ON, that platform picked, its own text fits and says so, the retrying buddy and the helper are gone (ON)", () => {
    const off = fresh(BSKY, LONG);
    expect(view(off, BSKY, null).helper?.platform).toBe("bluesky");
    const r = trimForPlatform(off, "bluesky");
    const v = view(r.model, BSKY, r.platform);
    expect(v.on).toBe(true);
    expect(v.editor).toMatchObject({ p: "bluesky", over: 0, own: true });
    expect(v.editor!.used).toBeLessThanOrEqual(300);
    expect(v.rows[0].stateWord).toBe("Own text");
    expect(v.buddies.retrying).toBe(false);
    expect(v.buddies.unsure).toBe(false);
    expect(v.goes.title).toBe("Goes to: Bluesky (own text)");
    // 'Use the main text again' puts the long text back (and Bluesky is over again)
    const back = relink(r.model, "bluesky");
    expect(view(back, BSKY, "bluesky").editor).toMatchObject({ over: 13, own: false });
  });

  it("reload follows the data: any platform with its own text => ON and NOTHING picked; otherwise OFF", () => {
    const wire = (own?: { p: PlatformId; body: string; included?: boolean }): WireDraft =>
      ({
        postId: "p", clientRequestId: "c", revision: 1, updatedAt: "now", main: "Main text here",
        tabs: PLATFORM_IDS.map((p) => ({ id: p, platform: p, status: "draft", linked: own?.p !== p, included: own?.p === p ? (own.included ?? true) : true, body: own?.p === p ? own.body : "Main text here", connected: BSKY[p] !== null, threadPosition: 0 })),
      }) as unknown as WireDraft;
    const reOff = modelFromDraft(wire(), connected(BSKY));
    expect(perPlatformOn(reOff)).toBe(false);
    const reOn = modelFromDraft(wire({ p: "bluesky", body: "Bluesky only" }), connected(BSKY));
    expect(perPlatformOn(reOn)).toBe(true);
    const v = view(reOn, BSKY, null); // the screen starts with picked = null
    expect(v.editor).toBeNull();
    expect(v.buddies.unsure).toBe(true);
    expect(v.rows[0].stateWord).toBe("Own text");
    // a switched-off platform with its own text also loads as ON (no column, no hidden text behind OFF)
    expect(perPlatformOn(modelFromDraft(wire({ p: "x", body: "parked", included: false }), connected(BSKY)))).toBe(true);
    expect(ownTextTabs(modelFromDraft(wire({ p: "x", body: "parked", included: false }), connected(BSKY)))).toEqual(["x"]);
  });

  it("a platform that already left is a read-only row/tile with its own words and no send switch", () => {
    const m = fresh(BSKY, "hello");
    m.tabs.bluesky = { ...m.tabs.bluesky, status: "scheduled", id: "v" };
    const on = { ...m, mode: "fit" as const };
    const v = view(on, BSKY, "bluesky");
    expect(v.rows[0]).toMatchObject({ canSwitch: false, stateWord: "Already scheduled" });
    expect(v.editor).toMatchObject({ readOnly: true, gone: "Already scheduled" });
    expect(view(m, BSKY, null).tiles[0]).toMatchObject({ state: "gone" });
  });

  it("cutAt keeps head + tail equal to the text, for every platform", () => {
    for (const p of PLATFORM_IDS) {
      const [a, b] = cutAt(p, LONG);
      expect(a + b).toBe(LONG);
    }
    expect(rowState(fresh(BSKY), "bluesky")).toBe("main");
  });
});

// S-130 S4b: the Bluesky note under the preview used to say "Links are plain text on Bluesky for now". It is gone because it is no longer true
// (links, #tags and resolvable @mentions are sent as facets: providers/bluesky.ts, rules/bluesky-facets.ts), and the new words are only said when they apply.
describe("the Bluesky note under the preview (S4b)", () => {
  const notes = (text: string) => platformNotes("bluesky", text, counterState("bluesky", text)).map((n) => n.text);
  it("never says links are plain text", () => {
    for (const t of ["see https://a.co/x", "#tag", "@alice.bsky.social", "nothing here", ""]) expect(notes(t).join(" ")).not.toMatch(/plain text|not be clickable|for now/i);
  });
  it("says links and #tags are clickable only when the post has one", () => {
    expect(notes("see https://a.co/x")).toContain("Links and #tags are clickable on Bluesky.");
    expect(notes("go #build")).toContain("Links and #tags are clickable on Bluesky.");
    expect(notes("just words")).not.toContain("Links and #tags are clickable on Bluesky.");
    expect(notes("hi @alice.bsky.social")).not.toContain("Links and #tags are clickable on Bluesky.");
  });
  it("says an @name is a link only if Bluesky finds the account, only when the post has one", () => {
    expect(notes("hi @alice.bsky.social")).toContain("An @name is a link only if Bluesky finds that account when the post goes out.");
    expect(notes("hi alice")).toEqual([]);
  });
  it("other platforms do not get the Bluesky note", () => {
    expect(platformNotes("x", "see https://a.co/x", counterState("x", "see https://a.co/x")).map((n) => n.text).join(" ")).not.toMatch(/clickable on Bluesky/);
  });
});

describe("emptyWords (S6)", () => {
  const chip = (text: string, tone: "ok" | "soon" | "bad" | "off", action: "connect" | "reconnect" | null) => ({ text, tone, action });
  it("says where the post appears, then the one next step for THAT platform", () => {
    expect(emptyWords(chip("Connected", "ok", null))).toBe("Your post appears here as you type.");
    expect(emptyWords(chip("Connect Bluesky", "bad", "connect"))).toBe("Your post appears here as you type. Connect Bluesky to send it.");
    expect(emptyWords(chip("Reconnect Bluesky", "bad", "reconnect"))).toBe("Your post appears here as you type. Reconnect Bluesky to send it.");
    expect(emptyWords(chip("Coming soon", "soon", null))).toBe("Your post appears here as you type. You can copy it.");
    expect(emptyWords(chip("Already scheduled", "off", null))).toBe("Your post appears here as you type.");
  });
  it("screenView puts them on every tile and on the picked editor, from the real connection state", () => {
    const m = fresh(NONE, "");
    const v = screenView({ model: m, counters: countersOf(m), conns: NONE, picked: null, on: false });
    expect(v.tiles.map((t) => t.empty)).toEqual([
      "Your post appears here as you type. Connect Bluesky to send it.",
      "Your post appears here as you type. You can copy it.",
      "Your post appears here as you type. You can copy it.",
      "Your post appears here as you type. You can copy it.",
    ]);
  });
});
