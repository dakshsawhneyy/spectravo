import { describe, expect, it } from "vitest";
import {
  FIELD_MAX_CHARS, blockers, copyOnly, countersOf, counterFor, departed, editTab, emptyModel, followers, leftOut, modelFromDraft, nameList,
  ownTextTabs, postable, relink, setMain, setMode, toPayload, toggleIncluded, undoOwnText, type ComposerModel,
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

  it("the main box says who it feeds: nobody when every place has its own text", () => {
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
