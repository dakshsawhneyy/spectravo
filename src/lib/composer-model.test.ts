import { describe, expect, it } from "vitest";
import {
  FIELD_MAX_CHARS, blockers, copyOnly, countersOf, counterFor, departed, editTab, emptyModel, fixWords, followers, leftOut, modelFromDraft, nameList,
  ownTextTabs, perPlatformOn, postable, relink, setMain, setMode, toPayload, toggleIncluded, toggleStep, undoOwnText, toOneText, writeOwnVersion, type ComposerModel,
} from "./composer-model";
import type { WireDraft } from "./autosave";

// Daksh's rule: typing in a place changes ONLY that place. Everything here is the model behind the screen.
const CONNECTED = { bluesky: true, x: true, linkedin: false, threads: false };
const bodies = (m: ComposerModel) => Object.fromEntries(Object.entries(m.tabs).map(([p, t]) => [p, t.body]));

describe("tab isolation (the 'typing leaks into other places' fix)", () => {
  const start = () => setMain(emptyModel(CONNECTED), "main text");

  it("typing in X's own box changes X and NOTHING else (main, other places, their flags)", () => {
    const m0 = start();
    const { model: m1 } = editTab(m0, "x", "main text AAA");
    expect(bodies(m1)).toEqual({ bluesky: "main text", x: "main text AAA", linkedin: "main text", threads: "main text" });
    expect(m1.main).toBe("main text");
    expect(m1.tabs.x.linked).toBe(false);
    for (const p of ["bluesky", "linkedin", "threads"] as const) expect(m1.tabs[p]).toEqual(m0.tabs[p]);
  });

  it("a second place edited next to it: each keeps only its own words", () => {
    let m = start();
    m = editTab(m, "x", "X words").model;
    m = editTab(m, "bluesky", "Bluesky words").model;
    expect(bodies(m)).toEqual({ bluesky: "Bluesky words", x: "X words", linkedin: "main text", threads: "main text" });
  });

  it("typing in the MAIN box reaches only the places that still follow it", () => {
    let m = start();
    m = editTab(m, "x", "X words").model;
    m = setMain(m, "main text MMM");
    expect(bodies(m)).toEqual({ bluesky: "main text MMM", x: "X words", linkedin: "main text MMM", threads: "main text MMM" });
    expect(followers(m)).toEqual(["bluesky", "linkedin", "threads"]);
  });

  it("'Match main text' links one place again; the next main edit reaches it; editing it again unlinks it", () => {
    let m = start();
    m = editTab(m, "x", "X words").model;
    m = relink(m, "x");
    expect(m.tabs.x).toMatchObject({ body: "main text", linked: true });
    m = setMain(m, "changed");
    expect(m.tabs.x.body).toBe("changed");
    m = editTab(m, "x", "changed!").model;
    expect(m.tabs.x.linked).toBe(false);
    expect(m.tabs.bluesky.body).toBe("changed");
  });

  it("Same everywhere: typing in a place gives ONLY that place its own text, flips to Fit each, and Undo restores the shared text", () => {
    let m = setMode(start(), "same");
    const r = editTab(m, "threads", "Threads own");
    expect(r.switchedFromSame).toBe(true);
    m = r.model;
    expect(m.mode).toBe("fit");
    expect(bodies(m)).toEqual({ bluesky: "main text", x: "main text", linkedin: "main text", threads: "Threads own" });
    m = undoOwnText(m, "threads");
    expect(bodies(m).threads).toBe("main text");
    expect(m.mode).toBe("same"); // everything follows the main text again
  });

  it("Undo does not go back to Same everywhere while another place still has its own text", () => {
    let m = start();
    m = editTab(m, "x", "X own").model;
    m = setMode(m, "same");
    m = editTab(m, "threads", "T own").model;
    m = undoOwnText(m, "threads");
    expect(m.mode).toBe("fit");
    expect(m.tabs.x.body).toBe("X own");
  });

  it("a tab that already left draft is read-only: neither the main box nor its own box touches it", () => {
    const m0 = start();
    m0.tabs.bluesky = { ...m0.tabs.bluesky, status: "scheduled", id: "v1" };
    const edit = editTab(m0, "bluesky", "sneaky");
    expect(edit.model).toBe(m0);
    const m1 = setMain(m0, "new main");
    expect(m1.tabs.bluesky.body).toBe("main text");
    expect(m1.tabs.x.body).toBe("new main");
    expect(relink(m0, "bluesky")).toBe(m0);
    expect(toggleIncluded(m0, "bluesky")).toBe(m0);
    expect(departed(m1)).toEqual(["bluesky"]);
    expect(followers(m1)).toEqual(["x", "linkedin", "threads"]);
  });

  it("the main box says who it feeds: nobody when every platform has its own text", () => {
    let m = start();
    for (const p of ["bluesky", "x", "linkedin", "threads"] as const) m = editTab(m, p, `own ${p}`).model;
    expect(followers(m)).toEqual([]);
    expect(setMain(m, "x").tabs.x.body).toBe("own x");
  });
});

describe("what goes to the server", () => {
  it("linked tabs carry no text of their own; unlinked tabs carry theirs; scheduled tabs are NOT sent at all", () => {
    let m = setMain(emptyModel(CONNECTED), "hello");
    m = editTab(m, "x", "hello X").model;
    m.tabs.threads = { ...m.tabs.threads, status: "scheduled" };
    expect(toPayload(m)).toEqual({
      main: "hello",
      tabs: [
        { platform: "bluesky", linked: true, included: true },
        { platform: "x", linked: false, included: true, body: "hello X" },
        { platform: "linkedin", linked: true, included: true },
      ],
    });
  });

  it("left-out places travel as included:false", () => {
    const m = toggleIncluded(setMain(emptyModel(CONNECTED), "hi"), "x");
    expect(toPayload(m).tabs.find((t) => t.platform === "x")).toMatchObject({ included: false });
    expect(leftOut(m)).toEqual(["x"]);
    expect(postable(m)).toEqual(["bluesky"]);
  });

  it("a copy-only place cannot be 'left out' (it is never sent anyway)", () => {
    const m0 = setMain(emptyModel(CONNECTED), "hi");
    expect(toggleIncluded(m0, "linkedin")).toBe(m0);
    expect(copyOnly(m0)).toEqual(["linkedin", "threads"]);
  });
});

describe("modes", () => {
  const draft = (over: Partial<WireDraft["tabs"][number]> & { platform: "bluesky" | "x" | "linkedin" | "threads" }, main = "m"): Pick<WireDraft, "main" | "tabs"> => ({
    main,
    tabs: (["bluesky", "x", "linkedin", "threads"] as const).map((platform) => ({
      id: platform, platform, status: "draft", linked: true, included: true, body: main, connected: CONNECTED[platform], threadPosition: 0,
      ...(platform === over.platform ? over : {}),
    })),
  });

  it("derived from the data: any included draft place with its own text = Fit each, otherwise Same everywhere", () => {
    expect(modelFromDraft(draft({ platform: "x" }), CONNECTED).mode).toBe("same");
    expect(modelFromDraft(draft({ platform: "x", linked: false, body: "own" }), CONNECTED).mode).toBe("fit");
    // a place that is left OUT with its own text does not make it Fit each (same rule as the server's switch)
    expect(modelFromDraft(draft({ platform: "x", linked: false, included: false, body: "parked" }), CONNECTED).mode).toBe("same");
  });

  it("an unlinked place that equals the main text counts as following it in Same everywhere", () => {
    const m = modelFromDraft(draft({ platform: "x", linked: false, body: "m" }), CONNECTED);
    expect(m.mode).toBe("same");
    expect(m.tabs.x.linked).toBe(true);
  });

  it("the parked text of a left-out place survives a main edit in Same everywhere", () => {
    let m = modelFromDraft(draft({ platform: "x", linked: false, included: false, body: "parked" }), CONNECTED);
    m = setMain(m, "new main");
    expect(m.tabs.x.body).toBe("parked");
  });

  it("'3 places have their own text': only included draft places with different text count", () => {
    let m = setMain(emptyModel(CONNECTED), "main");
    m = editTab(m, "x", "X").model;
    m = editTab(m, "linkedin", "main").model; // edited back to the same words: nothing would be replaced
    m = toggleIncluded(editTab(m, "bluesky", "B").model, "bluesky"); // left out: not counted
    expect(ownTextTabs(m)).toEqual(["x"]);
  });
});

describe("counters and blockers", () => {
  it("copy-only places never block; a connected place over its limit does, and only it", () => {
    let m = setMain(emptyModel(CONNECTED), "x".repeat(301)); // over Bluesky (300) and X (280); LinkedIn fine
    expect(blockers(m, countersOf(m))).toEqual(["bluesky", "x"]);
    m = toggleIncluded(m, "x");
    expect(blockers(m, countersOf(m))).toEqual(["bluesky"]);
    // Threads (copy-only, 500) is fine anyway; make a copy-only place over its own limit: still no block
    m = setMain(m, "y".repeat(600));
    expect(blockers(m, countersOf(m))).toEqual(["bluesky"]);
    expect(countersOf(m).threads.ok).toBe(false);
  });

  it("text past the save limit is not run through twitter-text and is simply 'over'", () => {
    const t0 = Date.now();
    const c = counterFor("x", "a.".repeat(FIELD_MAX_CHARS));
    expect(c).toMatchObject({ level: "over", ok: false });
    expect(Date.now() - t0).toBeLessThan(100);
  });

  it("nameList", () => {
    expect(nameList(["bluesky"])).toBe("Bluesky");
    expect(nameList(["bluesky", "x"])).toBe("Bluesky and X");
    expect(nameList(["bluesky", "x", "linkedin"])).toBe("Bluesky, X and LinkedIn");
  });
});

// ---- S-106: the ONE switch "Write differently for each platform" -----------------------------------------------------------------
// OFF = every place follows the main text. ON = a place may have its own text. These are the states the screen can be in, and the
// moves between them, without a browser (the browser run in work/builder/s106-report.md checks the drawing).
describe("S-106 the switch: OFF, ON, OFF with edits, the over-limit fix, reload", () => {
  const wire = (main: string, own: Partial<Record<"bluesky" | "x" | "linkedin" | "threads", { body: string; included?: boolean }>> = {}): Pick<WireDraft, "main" | "tabs"> => ({
    main,
    tabs: (["bluesky", "x", "linkedin", "threads"] as const).map((platform) => ({
      id: platform, platform, status: "draft", linked: !own[platform], included: own[platform]?.included ?? true, body: own[platform]?.body ?? main, connected: CONNECTED[platform], threadPosition: 0,
    })),
  });

  it("a new draft starts with the switch OFF, and typing in the main box reaches every platform", () => {
    const m = setMain(emptyModel(CONNECTED), "hello");
    expect(perPlatformOn(m)).toBe(false);
    expect(followers(m)).toEqual(["bluesky", "x", "linkedin", "threads"]);
    expect(bodies(m)).toEqual({ bluesky: "hello", x: "hello", linkedin: "hello", threads: "hello" });
  });

  it("ON is free: nothing changes in the texts, every box starts with the main text, nothing is replaced or asked", () => {
    const m0 = setMain(emptyModel(CONNECTED), "hello");
    const step = toggleStep(m0, true);
    expect(step.kind).toBe("on");
    if (step.kind !== "on") return;
    expect(perPlatformOn(step.model)).toBe(true);
    expect(bodies(step.model)).toEqual(bodies(m0));
    expect(toPayload(step.model)).toEqual(toPayload(m0)); // the data that is saved does not change by turning it on
  });

  it("ON, nothing edited, then OFF again: goes straight back, no question", () => {
    const on = toggleStep(setMain(emptyModel(CONNECTED), "hello"), true);
    if (on.kind !== "on") throw new Error("expected on");
    const off = toggleStep(on.model, false);
    expect(off.kind).toBe("off");
    if (off.kind === "off") expect(perPlatformOn(off.model)).toBe(false);
  });

  it("OFF with an edited place: it ASKS (names the place) and changes nothing until the server has replaced the text", () => {
    let m = setMode(setMain(emptyModel(CONNECTED), "hello"), "fit");
    m = editTab(m, "x", "X's own words").model;
    expect(perPlatformOn(m)).toBe(true);
    const step = toggleStep(m, false);
    expect(step).toEqual({ kind: "confirm", places: ["x"] });
    expect(m.tabs.x.body).toBe("X's own words"); // nothing was thrown away by asking
  });

  it("OFF asks about several places, and does not count a place that was edited back to the main text or is switched off", () => {
    let m = setMode(setMain(emptyModel(CONNECTED), "main"), "fit");
    m = editTab(m, "x", "X").model;
    m = editTab(m, "linkedin", "L").model;
    m = editTab(m, "threads", "main").model; // same words again: nothing to replace
    m = toggleIncluded(editTab(m, "bluesky", "B").model, "bluesky"); // switched off: its text is parked, not counted
    expect(toggleStep(m, false)).toEqual({ kind: "confirm", places: ["x", "linkedin"] });
  });

  it("OFF with nothing to replace makes a place that was edited back to the main text follow it again", () => {
    let m = setMode(setMain(emptyModel(CONNECTED), "main"), "fit");
    m = editTab(m, "x", "changed").model;
    m = editTab(m, "x", "main").model; // back to the main words, but still unlinked
    expect(m.tabs.x.linked).toBe(false);
    const step = toggleStep(m, false);
    expect(step.kind).toBe("off");
    if (step.kind !== "off") return;
    expect(step.model.tabs.x.linked).toBe(true);
    const after = setMain(step.model, "main, later");
    expect(bodies(after)).toEqual({ bluesky: "main, later", x: "main, later", linkedin: "main, later", threads: "main, later" }); // one text means one text
  });

  it("toOneText never touches a switched-off place's parked text or a place that already left", () => {
    let m = setMode(setMain(emptyModel(CONNECTED), "main"), "fit");
    m = toggleIncluded(editTab(m, "x", "parked").model, "x");
    m.tabs.linkedin = { ...m.tabs.linkedin, status: "scheduled" };
    const n = toOneText(m);
    expect(n.tabs.x.body).toBe("parked");
    expect(n.tabs.linkedin.status).toBe("scheduled");
  });

  it("the switch follows the data when the draft is opened again (reload): own text = ON, no own text = OFF", () => {
    expect(perPlatformOn(modelFromDraft(wire("m"), CONNECTED))).toBe(false);
    expect(perPlatformOn(modelFromDraft(wire("m", { x: { body: "X own" } }), CONNECTED))).toBe(true);
    expect(perPlatformOn(modelFromDraft(wire("m", { bluesky: { body: "B own" }, threads: { body: "T own" } }), CONNECTED))).toBe(true);
    // the flag alone does not survive a reload: ON with nothing edited loads OFF (the texts are the same either way)
    const on = setMode(modelFromDraft(wire("m"), CONNECTED), "fit");
    expect(perPlatformOn(on)).toBe(true);
    expect(perPlatformOn(modelFromDraft(wire("m"), CONNECTED))).toBe(false);
  });

  it("the switch cannot say OFF while a place that will be sent has its own text (e.g. a switched-off place with its own words is switched back on)", () => {
    let m = modelFromDraft(wire("m", { x: { body: "parked", included: false } }), CONNECTED);
    expect(perPlatformOn(m)).toBe(false); // parked text of a switched-off place: OFF, same rule as the server's
    m = toggleIncluded(m, "x"); // from the card's "Send to this platform" switch
    expect(m.mode).toBe("same");
    expect(perPlatformOn(m)).toBe(true); // its own text is about to be sent, so the boxes must be showing
    expect(toggleStep(m, false)).toEqual({ kind: "confirm", places: ["x"] });
  });

  describe("OFF and over the limit: the plain line and the one-click fix", () => {
    const long = setMain(emptyModel(CONNECTED), "x".repeat(312)); // Bluesky 300 -> over by 12, X 280 -> over by 32, LinkedIn fine
    const words = (m: ComposerModel, p: "bluesky" | "x" | "linkedin" | "threads") => fixWords(m, p, countersOf(m)[p]);

    it("says 'Too long for Bluesky by 12.' and offers 'Write a shorter Bluesky version'", () => {
      expect(words(long, "bluesky")).toEqual({ line: "Too long for Bluesky by 12.", button: "Write a shorter Bluesky version" });
      expect(words(long, "x")).toEqual({ line: "Too long for X by 32.", button: "Write a shorter X version" });
    });

    it("says nothing for a place that fits, an empty text, a switched-off place, or a place that already left", () => {
      expect(words(long, "linkedin")).toBeNull();
      expect(words(emptyModel(CONNECTED), "bluesky")).toBeNull();
      expect(words(toggleIncluded(long, "bluesky"), "bluesky")).toBeNull();
      const gone = { ...long, tabs: { ...long.tabs, bluesky: { ...long.tabs.bluesky, status: "scheduled" } } };
      expect(words(gone, "bluesky")).toBeNull();
    });

    it("one click turns the switch ON, goes to that platform, and CUTS NOTHING: every text is exactly what it was", () => {
      const r = writeOwnVersion(long, "bluesky");
      expect(r.platform).toBe("bluesky");
      expect(perPlatformOn(r.model)).toBe(true);
      expect(bodies(r.model)).toEqual(bodies(long));
      expect(r.model.main).toBe(long.main);
      // and what is saved is unchanged: the place still follows the main text until the user types in its box
      expect(toPayload(r.model)).toEqual(toPayload(long));
    });

    it("after the fix, typing in that platform's box changes only that platform and the others still say the main text", () => {
      const { model } = writeOwnVersion(long, "bluesky");
      const edited = editTab(model, "bluesky", "short one").model;
      expect(edited.tabs.bluesky.body).toBe("short one");
      expect(edited.tabs.x.body).toBe("x".repeat(312));
      expect(blockers(edited, countersOf(edited))).toEqual(["x"]); // X is still too long, and still says so
      expect(perPlatformOn(edited)).toBe(true);
    });

    it("a platform that is blocked for another reason than length gets the generic words", () => {
      const links = setMain(emptyModel(CONNECTED), "https://a.com https://b.com https://c.com https://d.com https://e.com https://f.com");
      const c = countersOf(links).threads;
      expect(c.level).toBe("blocked");
      expect(fixWords(links, "threads", c)).toEqual({ line: "Threads needs a change.", button: "Write a different Threads version" });
    });
  });
});
