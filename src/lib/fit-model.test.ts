import { describe, expect, it } from "vitest";
import { editTab, emptyModel, isDraftTab, modelFromDraft, relink, setMain, toPayload, toggleIncluded, type ComposerModel } from "./composer-model";
import { acceptFit, undoFit } from "./fit-model";
import { PLATFORM_IDS, type PlatformId } from "@/platforms/rules/common";

// S5b: what Accept and Undo do to the composer's data. Pure functions, so every rule is checked here without a browser.

const allConnected = Object.fromEntries(PLATFORM_IDS.map((p) => [p, true])) as Record<PlatformId, boolean>;
const fresh = (main = "the main text") => setMain(emptyModel(allConnected), main);
const snapshot = (m: ComposerModel) => JSON.stringify(m);
const others = (m: ComposerModel, p: PlatformId) => JSON.stringify([m.main, ...PLATFORM_IDS.filter((x) => x !== p).map((x) => m.tabs[x])]);

describe("Accept", () => {
  it("changes ONE platform's text; the main text, the other platforms and every send switch are exactly as they were", () => {
    const m = toggleIncluded(fresh(), "linkedin"); // LinkedIn switched off
    const a = acceptFit(m, "x", "a shorter version")!;
    expect(a.model.tabs.x.body).toBe("a shorter version");
    expect(a.model.tabs.x.linked).toBe(false); // like any edit in its own box: it stops following the main text
    expect(others(a.model, "x")).toBe(others(m, "x"));
    expect(a.model.tabs.x.included).toBe(m.tabs.x.included);
    expect(a.model.main).toBe("the main text");
    expect(a.before).toEqual({ body: "the main text", linked: true });
    // and it is the same as typing that text in the platform's box (the one edit rule)
    expect(a.model.tabs).toEqual(editTab(m, "x", "a shorter version").model.tabs);
  });
  it("goes into the per-platform payload as that platform's own text, and only that one's", () => {
    const a = acceptFit(fresh("main"), "bluesky", "short")!;
    const payload = toPayload(a.model).tabs;
    expect(payload.find((t) => t.platform === "bluesky")).toEqual({ platform: "bluesky", linked: false, included: true, body: "short" });
    for (const t of payload.filter((x) => x.platform !== "bluesky")) expect(t).toEqual({ platform: t.platform, linked: true, included: true });
  });
  it("a platform that already left (scheduled / sent) is not edited: nothing happens", () => {
    const m = fresh();
    m.tabs.x = { ...m.tabs.x, status: "scheduled" };
    expect(acceptFit(m, "x", "anything")).toBeNull();
  });
  it("does not mutate the model it was given", () => {
    const m = fresh();
    const s = snapshot(m);
    acceptFit(m, "x", "short");
    expect(snapshot(m)).toBe(s);
  });
});

describe("Undo", () => {
  it("gives the platform back exactly what it had: a linked tab follows the main text again", () => {
    const m = fresh("main text here");
    const a = acceptFit(m, "x", "short")!;
    const u = undoFit(a.model, "x", a.accepted, a.before);
    expect(u.ok).toBe(true);
    if (u.ok) {
      expect(u.model.tabs.x).toEqual(m.tabs.x);
      expect(u.model.tabs.x.linked).toBe(true);
      expect(toPayload(u.model).tabs).toEqual(toPayload(m).tabs);
    }
  });
  it("a platform that had its OWN text gets that text back, still its own", () => {
    const own = editTab(fresh("main"), "x", "my own x text").model;
    const a = acceptFit(own, "x", "shorter")!;
    const u = undoFit(a.model, "x", a.accepted, a.before);
    expect(u.ok && u.model.tabs.x).toMatchObject({ body: "my own x text", linked: false });
  });
  it("if the main text changed after Accept, a platform that followed it follows it as it is NOW (not the old words)", () => {
    const a = acceptFit(fresh("old main"), "x", "short")!;
    const typed = setMain(a.model, "new main");
    const u = undoFit(typed, "x", a.accepted, a.before);
    expect(u.ok && u.model.tabs.x).toMatchObject({ body: "new main", linked: true });
  });
  it("REFUSES when the person typed in that box since: their typing is not thrown away", () => {
    const a = acceptFit(fresh(), "x", "short")!;
    const typed = editTab(a.model, "x", "short, and I kept typing").model;
    const u = undoFit(typed, "x", a.accepted, a.before);
    expect(u).toEqual({ ok: false, reason: "changed" });
    expect(typed.tabs.x.body).toBe("short, and I kept typing");
  });
  it("REFUSES when the platform left the composer meanwhile", () => {
    const a = acceptFit(fresh(), "x", "short")!;
    const gone: ComposerModel = { ...a.model, tabs: { ...a.model.tabs, x: { ...a.model.tabs.x, status: "scheduled" } } };
    expect(undoFit(gone, "x", a.accepted, a.before)).toEqual({ ok: false, reason: "gone" });
    expect(isDraftTab(gone.tabs.x)).toBe(false);
  });
  it("does not touch any other platform, the main text or the send switches", () => {
    const m = toggleIncluded(fresh(), "threads");
    const a = acceptFit(m, "bluesky", "short")!;
    const u = undoFit(a.model, "bluesky", a.accepted, a.before);
    expect(u.ok && others(u.model, "bluesky")).toBe(others(m, "bluesky"));
  });
  it("accept then undo round-trips on a model read back from the server", () => {
    const m = modelFromDraft(
      { main: "main", tabs: PLATFORM_IDS.map((p, i) => ({ id: `id${i}`, platform: p, status: "draft", linked: true, included: true, body: "main", connected: true, threadPosition: 0 })) },
      allConnected,
    );
    const a = acceptFit(m, "linkedin", "short")!;
    const u = undoFit(a.model, "linkedin", a.accepted, a.before);
    expect(u.ok && u.model.tabs.linkedin).toEqual(m.tabs.linkedin);
    expect(relink(a.model, "linkedin").tabs.linkedin.body).toBe("main"); // "Use the main text again" is still the other way back
  });
});

// ---- S-128 F5 + F6: which buttons are drawn under a platform's box, and which can be pressed ----------------------------------------------
import { fitAreaState, threadOffer } from "./fit-model";
import { overLength } from "@/platforms/rules/fit";

describe("threadOffer / fitAreaState", () => {
  const OVER_X = "word ".repeat(70) + "end"; // 353 characters: over X (280) and Bluesky (300), under Threads (500)
  const FAMILIES = "👨‍👩‍👧‍👦".repeat(150) + ". Second sentence."; // 168 characters, 3,768 bytes
  it("drawn on every platform with threads, whatever the length: it never appears or disappears while typing (no layout jump)", () => {
    for (const p of ["x", "bluesky"] as const) for (const text of ["", "short", OVER_X]) expect(threadOffer(p, true, text, false).shown, `${p} ${text.length}`).toBe(true);
    // the length is the ONLY thing that changes between these two, and `shown` does not
    expect(threadOffer("x", true, "short", false).shown).toBe(threadOffer("x", true, OVER_X, false).shown);
  });
  it("pressable only when the text has a length problem on that platform", () => {
    expect(threadOffer("x", true, "short", false).enabled).toBe(false);
    expect(threadOffer("x", true, "", false).enabled).toBe(false);
    expect(threadOffer("x", true, OVER_X, false).enabled).toBe(true);
    expect(threadOffer("bluesky", true, OVER_X, false).enabled).toBe(true);
    expect(threadOffer("x", true, "w".repeat(280), false).enabled).toBe(false); // exactly at the limit is fine
    expect(threadOffer("x", true, "w".repeat(281), false).enabled).toBe(true);
  });
  it("Bluesky bytes: 168 characters is under 300, but 3,768 bytes is over 3,000: the thread button is pressable (it was missing)", () => {
    const o = threadOffer("bluesky", true, FAMILIES, false);
    expect(o).toEqual({ shown: true, enabled: true });
    expect(overLength("bluesky", FAMILIES)).toEqual({ chars: 0, bytes: 768 }); // the reason it is pressable: bytes only
  });
  it("Threads (the platform) only once it is connected; LinkedIn never (no threads)", () => {
    expect(threadOffer("threads", false, OVER_X + OVER_X, false)).toEqual({ shown: false, enabled: false });
    expect(threadOffer("threads", true, OVER_X + OVER_X, false)).toEqual({ shown: true, enabled: true });
    expect(threadOffer("linkedin", true, "w".repeat(5000), false)).toEqual({ shown: false, enabled: false });
  });
  it("a platform that already left (read-only): drawn, never pressable", () => {
    expect(threadOffer("x", true, OVER_X, true)).toEqual({ shown: true, enabled: false });
  });
  it("fitAreaState gives the panel exactly these five values, from the box's own text", () => {
    const tab = { body: OVER_X, connected: true };
    expect(fitAreaState("bluesky", tab, false)).toEqual({ platform: "bluesky", text: OVER_X, readOnly: false, canSplit: true, splitEnabled: true });
    expect(fitAreaState("linkedin", { body: OVER_X, connected: false }, false)).toEqual({ platform: "linkedin", text: OVER_X, readOnly: false, canSplit: false, splitEnabled: false });
    expect(fitAreaState("x", { body: "hi", connected: true }, true)).toEqual({ platform: "x", text: "hi", readOnly: true, canSplit: true, splitEnabled: false });
  });
});
