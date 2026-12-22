import { describe, expect, it } from "vitest";
import { editTab, emptyModel, setMain, setMode, type ComposerModel } from "./composer-model";
import { acceptSuggestion, openSuggestion, rememberEdits, type FitEnv, type LogId, type OpenSuggestion } from "./fit-actions";
import { PLATFORM_IDS, type PlatformId } from "@/platforms/rules/common";

// S-128 F3: the steps behind "Suggest a fit" (make it, Accept, Undo, keep edited parts), called for real with a fake screen. Before this, these
// lines sat inside a React hook and only a test that matched the SOURCE TEXT could see them: an inserted line (a stale-text bypass), an
// Undo button cut off the message, or Accept writing the wrong platform all survived (the Skeptic's UF1b, UF7, UF8).

const allConnected = Object.fromEntries(PLATFORM_IDS.map((p) => [p, true])) as Record<PlatformId, boolean>;
const LONG = Array.from({ length: 10 }, (_, i) => `This is sentence number ${i} about shipping the composer today.`).join(" "); // 560 chars: over X's 280 and Bluesky's 300, under LinkedIn's
const model0 = (main = LONG) => setMain(emptyModel(allConnected), main);

type Call = { msg: string; action?: { label: string; run: () => void }; id: number };
function screen(initial: ComposerModel, picked: PlatformId | null = "bluesky") {
  const s = {
    model: initial,
    picked,
    toasts: [] as Call[],
    closed: [] as number[],
    updates: 0,
    focused: 0,
    logs: [] as { logId: LogId; status: string }[],
    records: [] as { platform: PlatformId; kind: string; base: string }[],
  };
  const env: FitEnv = {
    model: () => s.model,
    update: (m) => {
      s.model = m;
      s.updates++;
    },
    picked: () => s.picked,
    toast: (msg, action) => {
      const id = s.toasts.length + 1;
      s.toasts.push({ msg, action, id });
      return id;
    },
    closeToast: (id) => void s.closed.push(id),
    focusBox: () => void s.focused++,
    resolveLog: (logId, status) => void s.logs.push({ logId, status }),
    record: async (platform, kind, base) => {
      s.records.push({ platform, kind, base });
      return "row-1";
    },
  };
  return { s, env };
}
const openFitFor = (env: FitEnv, p: PlatformId) => openSuggestion(env, p, "fit", 1);

describe("making a suggestion changes nothing", () => {
  it("openSuggestion shows a suggestion and does not touch the model, the toasts or the cursor (never silently applied)", () => {
    const { s, env } = screen(model0());
    const before = s.model;
    const o = openFitFor(env, "bluesky");
    expect(o.kind === "fit" && o.result.kind).toBe("suggestion");
    expect(s.updates).toBe(0);
    expect(s.model).toBe(before);
    expect(s.toasts).toHaveLength(0);
    expect(s.focused).toBe(0);
  });
  it("it writes the log for a real suggestion, once, with the text it was made from; nothing for 'nothing to suggest'", () => {
    const { s, env } = screen(model0());
    openFitFor(env, "bluesky");
    expect(s.records).toEqual([{ platform: "bluesky", kind: "fit", base: LONG }]);
    const small = screen(model0("short and fine"));
    const o = openFitFor(small.env, "bluesky");
    expect(o.kind === "fit" && o.result.kind).toBe("nothing");
    expect(small.s.records).toHaveLength(0);
    expect(o.logId).toBeNull();
  });
  it("the suggestion is made from what is in THAT platform's box, not the main text", () => {
    const m = editTab(model0("main text"), "x", LONG).model;
    const { env } = screen(m, "x");
    const o = openFitFor(env, "x");
    expect(o.base).toBe(LONG);
  });
});

describe("Accept", () => {
  it.each(["x", "bluesky", "threads"] as PlatformId[])("writes %s's box and ONLY that one (the main text and every other platform stay as they were)", (p) => {
    const { s, env } = screen(model0(), p);
    const o = openFitFor(env, p);
    expect(acceptSuggestion(env, o)).toBe(true);
    const suggested = o.kind === "fit" && o.result.kind === "suggestion" ? o.result.text : "";
    expect(suggested.length).toBeGreaterThan(0);
    expect(s.model.tabs[p].body).toBe(suggested);
    expect(s.model.main).toBe(LONG);
    for (const other of PLATFORM_IDS.filter((x) => x !== p)) {
      expect(s.model.tabs[other], other).toEqual(model0().tabs[other]);
    }
  });
  it("leaves an Undo button on its message, and says that the other platforms are unchanged", () => {
    const { s, env } = screen(model0());
    acceptSuggestion(env, openFitFor(env, "bluesky"));
    expect(s.toasts).toHaveLength(1);
    expect(s.toasts[0].action?.label).toBe("Undo");
    expect(typeof s.toasts[0].action?.run).toBe("function");
    expect(s.toasts[0].msg).toBe("Fitted for Bluesky. Your main text and the other platforms are unchanged.");
    expect(s.focused).toBe(1); // the cursor goes to the box
  });
  it("writes 'accepted' to the log (not dismissed, not shown)", () => {
    const { s, env } = screen(model0());
    const o = openFitFor(env, "bluesky");
    acceptSuggestion(env, o);
    expect(s.logs).toEqual([{ logId: o.logId, status: "accepted" }]);
  });
  it("refuses when the text changed after the suggestion was made: nothing is written, no message, no log", () => {
    const { s, env } = screen(model0(), "bluesky");
    const o = openFitFor(env, "bluesky");
    s.model = editTab(s.model, "bluesky", LONG + " One more thing.").model; // typed meanwhile
    const typed = s.model;
    expect(acceptSuggestion(env, o)).toBe(false);
    expect(s.model).toBe(typed);
    expect(s.toasts).toHaveLength(0);
    expect(s.logs).toHaveLength(0);
    expect(o.base).toBe(LONG); // and the suggestion's own base was not quietly replaced
  });
  it("S-130 N3: a suggestion whose `base` was changed to the current text is still refused (the Skeptic's UF1d): it was made from other text", () => {
    const { s, env } = screen(model0(), "bluesky");
    const o = openFitFor(env, "bluesky");
    s.model = editTab(s.model, "bluesky", "A different first sentence. " + LONG).model; // typed meanwhile, at the START, so the rules now give another answer
    const typed = s.model;
    const forged = { ...o, base: typed.tabs.bluesky.body }; // what a code change that skipped the stale check would hand over
    expect(acceptSuggestion(env, forged)).toBe(false);
    expect(s.model).toBe(typed);
    expect(s.toasts).toHaveLength(0);
    expect(s.logs).toHaveLength(0);
    // and the honest case still works: the same text, nothing typed
    const fresh = screen(model0(), "bluesky");
    expect(acceptSuggestion(fresh.env, openFitFor(fresh.env, "bluesky"))).toBe(true);
  });
  it("refuses a thread preview, a 'nothing to suggest' answer and a platform that already left", () => {
    const { s, env } = screen(model0());
    expect(acceptSuggestion(env, openSuggestion(env, "bluesky", "thread", 1))).toBe(false);
    const fits = screen(model0("short and fine"));
    expect(acceptSuggestion(fits.env, openFitFor(fits.env, "bluesky"))).toBe(false);
    const left = screen(model0());
    left.s.model.tabs.bluesky = { ...left.s.model.tabs.bluesky, status: "scheduled" };
    expect(acceptSuggestion(left.env, openFitFor(left.env, "bluesky"))).toBe(false);
    expect(s.updates + fits.s.updates + left.s.updates).toBe(0);
  });
});

describe("Undo", () => {
  const accepted = (picked: PlatformId | null = "bluesky") => {
    const sc = screen(model0(), picked);
    const o = openFitFor(sc.env, "bluesky");
    acceptSuggestion(sc.env, o);
    return { ...sc, o, undo: sc.s.toasts[0].action!.run };
  };
  it("gives the earlier text back, and a box that followed the main text follows it again", () => {
    const { s, undo } = accepted();
    undo();
    expect(s.model.tabs.bluesky.body).toBe(LONG);
    expect(s.model.tabs.bluesky.linked).toBe(true);
    expect(s.toasts.at(-1)?.msg).toBe("Undone. Bluesky has its earlier text again.");
  });
  it("closes its own message, writes 'shown' to the log, and puts the cursor back in the box", () => {
    const { s, o, undo } = accepted();
    s.focused = 0;
    undo();
    expect(s.closed).toEqual([1]);
    expect(s.logs.at(-1)).toEqual({ logId: o.logId, status: "shown" });
    expect(s.focused).toBe(1);
  });
  it("works ONCE: pressing it again changes nothing and says nothing", () => {
    const { s, undo } = accepted();
    undo();
    const after = s.model;
    const toasts = s.toasts.length;
    undo();
    expect(s.model).toBe(after);
    expect(s.toasts).toHaveLength(toasts);
  });
  it("refuses, and says so, when the person typed since: their typing is not thrown away", () => {
    const { s, undo } = accepted();
    s.model = editTab(s.model, "bluesky", "my own new words").model;
    undo();
    expect(s.model.tabs.bluesky.body).toBe("my own new words");
    expect(s.toasts.at(-1)?.msg).toBe("Not undone: you changed the Bluesky text since. Nothing was overwritten.");
  });
  it("does not move the cursor into a box that is not on screen (another platform is picked now)", () => {
    const { s, undo } = accepted("x");
    s.focused = 0;
    undo();
    expect(s.focused).toBe(0);
  });
});

describe("keeping the edits of a thread's parts (S-128 F10)", () => {
  const BLUE = "word ".repeat(70).trim() + ".";
  const threadFor = (text = BLUE) => {
    const { env } = screen(editTab(model0(), "bluesky", text).model, "bluesky");
    return { env, open: openSuggestion(env, "bluesky", "thread", 1) };
  };
  const edited = (o: OpenSuggestion): OpenSuggestion => (o.kind === "thread" ? { ...o, parts: ["my edit 1/2", ...o.parts.slice(1)] } : o);
  it("a thread that was not edited remembers nothing", () => {
    const { open } = threadFor();
    expect(open.kind === "thread" && open.result.kind).toBe("thread");
    expect(rememberEdits(open)).toBeNull();
    expect(rememberEdits(null)).toBeNull();
    expect(rememberEdits(openFitFor(screen(model0()).env, "bluesky"))).toBeNull();
  });
  it("closing and opening again gives back the edited parts while the text is the same", () => {
    const { env, open } = threadFor();
    const mem = rememberEdits(edited(open));
    expect(mem).not.toBeNull();
    const again = openSuggestion(env, "bluesky", "thread", 2, mem);
    expect(again.kind === "thread" && again.parts[0]).toBe("my edit 1/2");
  });
  it("the edits are let go when the text above changed, for another platform, or when the number of parts changed", () => {
    const { env, open } = threadFor();
    const mem = rememberEdits(edited(open));
    const other = screen(editTab(model0(), "bluesky", BLUE + " Added.").model, "bluesky");
    const changed = openSuggestion(other.env, "bluesky", "thread", 2, mem);
    expect(changed.kind === "thread" && changed.parts[0]).not.toBe("my edit 1/2");
    const x = screen(editTab(model0(), "x", BLUE).model, "x");
    const xo = openSuggestion(x.env, "x", "thread", 2, mem);
    expect(xo.kind === "thread" && xo.parts[0]).not.toBe("my edit 1/2");
    const fewer = openSuggestion(env, "bluesky", "thread", 2, mem && { ...mem, parts: [...mem.parts, "extra"] });
    expect(fewer.kind === "thread" && fewer.parts).not.toContain("extra");
  });
});

describe("the mode a platform box is in when Accept runs", () => {
  it("Accept puts the composer in 'write for individual platforms' (the box it just wrote is its own text)", () => {
    const { s, env } = screen(model0(), "bluesky");
    expect(s.model.mode).not.toBe("fit");
    acceptSuggestion(env, openFitFor(env, "bluesky"));
    expect(s.model.mode).toBe(setMode(s.model, "fit").mode);
    expect(s.model.mode).toBe("fit");
  });
});
