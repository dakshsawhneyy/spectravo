import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { emptyModel, postable, setMain, toggleIncluded, type ComposerModel } from "@/lib/composer-model";
import {
  explainNothingToSend, HOWTO_STEPS, TOGGLE_WORDS, toggleWords, needsReconnect, noAccountWords, notSentBits, oneTextQuestion, platformStatus, reconnectBlocked, type ConnInfo, type Conns,
} from "@/lib/platform-status";
import { PLATFORM_IDS, type PlatformId } from "@/platforms/rules/common";

// S-093: every state the composer can be in when it tells the user what a platform is and what to do. No screen, no browser:
// the words and the choices are decided here, the composer only draws them.

const live: ConnInfo = { label: "daksh.bsky.social", active: true };
const stopped: ConnInfo = { label: "daksh.bsky.social", active: false };
const conns = (bluesky: ConnInfo): Conns => ({ bluesky, x: null, linkedin: null, threads: null });
const modelFor = (c: Conns, text = "hello"): ComposerModel => setMain(emptyModel(Object.fromEntries(PLATFORM_IDS.map((p) => [p, c[p] !== null])) as Record<PlatformId, boolean>), text);
const st = (m: ComposerModel, c: Conns, p: PlatformId) => platformStatus(p, c[p], m.tabs[p]);

describe("platformStatus: what each card says about itself", () => {
  it("connected + switched on: 'Connected - will be sent', no link, the switch is on and can be turned off", () => {
    const c = conns(live);
    const s = st(modelFor(c), c, "bluesky");
    expect(s).toMatchObject({ kind: "ready", chip: "Connected - will be sent", connectLabel: null, canToggle: true, sendOn: true });
    expect(s.line).toContain("@daksh.bsky.social");
  });

  it("connected + switched off: says so, the switch is off and can be turned back on", () => {
    const c = conns(live);
    const m = toggleIncluded(modelFor(c), "bluesky");
    expect(st(m, c, "bluesky")).toMatchObject({ kind: "left_out", chip: "Connected - switched off", canToggle: true, sendOn: false, connectLabel: null });
  });

  it("Bluesky not connected: 'Not connected - Connect Bluesky' is a connect link; the switch is off and cannot be turned on", () => {
    const c = conns(null);
    const s = st(modelFor(c), c, "bluesky");
    expect(s).toMatchObject({ kind: "connect", chip: "Not connected - Connect Bluesky", connectLabel: "Connect Bluesky", canToggle: false, sendOn: false });
    expect(s.line).toMatch(/until you connect it/);
  });

  it.each(["x", "linkedin", "threads"] as const)("%s: 'Coming soon - copy text', NO connect link (there is nothing to connect yet), one line says why", (p) => {
    const c = conns(live);
    const s = st(modelFor(c), c, p);
    expect(s).toMatchObject({ kind: "soon", chip: "Coming soon - copy text", connectLabel: null, canToggle: false, sendOn: false });
    expect(s.line).toMatch(/cannot post to .+ yet/);
    expect(s.line).toMatch(/Copy the text/);
  });

  it("a saved login that stopped working: reconnect link, the switch still shows the user's choice", () => {
    const c = conns(stopped);
    const s = st(modelFor(c), c, "bluesky");
    expect(s).toMatchObject({ kind: "reconnect", connectLabel: "Reconnect Bluesky", canToggle: true, sendOn: true });
    expect(s.chip).toBe("Login stopped - Reconnect Bluesky");
  });

  it("a place that already left draft: 'Already out', nothing to switch", () => {
    const c = conns(live);
    const m = modelFor(c);
    m.tabs.bluesky.status = "scheduled";
    expect(st(m, c, "bluesky")).toMatchObject({ kind: "gone", canToggle: false, sendOn: false, connectLabel: null });
  });
});

describe("explainNothingToSend: the dead end now says what is wrong and offers the one fix", () => {
  it("nothing connected -> 'Connect Bluesky to schedule' with a connect action; mentions the others cannot be scheduled yet", () => {
    const c = conns(null);
    const m = modelFor(c);
    expect(postable(m)).toEqual([]);
    const b = explainNothingToSend(m);
    expect(b).toMatchObject({ kind: "connect", title: "Connect Bluesky to schedule", action: "Connect Bluesky" });
    expect(b!.body).toContain("X, LinkedIn and Threads can't be sent yet");
    expect(b!.body).toContain("Your text is saved");
    expect(b!.body).toContain("you come straight back to this draft");
  });

  it("Bluesky connected but switched off, the rest cannot be sent -> 'X, LinkedIn and Threads can't be sent yet. Copy the text, or switch on Bluesky.'", () => {
    const c = conns(live);
    const m = toggleIncluded(modelFor(c), "bluesky");
    expect(explainNothingToSend(m)).toMatchObject({
      kind: "switch_on",
      platform: "bluesky",
      title: "Nothing is switched on to send",
      body: "X, LinkedIn and Threads can't be sent yet. Copy the text, or switch on Bluesky.",
      action: "Switch on Bluesky",
    });
  });

  it("mixed: Bluesky connected and on, the others copy-only -> nothing is blocked (Schedule goes ahead with Bluesky only)", () => {
    const c = conns(live);
    const m = modelFor(c);
    expect(postable(m)).toEqual(["bluesky"]);
    expect(explainNothingToSend(m)).toBeNull();
  });

  it("everything already scheduled -> null (not this dialog)", () => {
    const c = conns(live);
    const m = modelFor(c);
    for (const p of PLATFORM_IDS) m.tabs[p].status = "scheduled";
    expect(explainNothingToSend(m)).toBeNull();
  });
});

describe("reconnect", () => {
  it("an included place with a dead login is named before asking the server", () => {
    const c = conns(stopped);
    const m = modelFor(c);
    expect(needsReconnect(m, c)).toEqual(["bluesky"]);
    expect(reconnectBlocked(["bluesky"])).toMatchObject({ kind: "reconnect", title: "Reconnect Bluesky to schedule", action: "Reconnect Bluesky" });
  });
  it("a working login, or a place switched off, needs nothing", () => {
    expect(needsReconnect(modelFor(conns(live)), conns(live))).toEqual([]);
    expect(needsReconnect(toggleIncluded(modelFor(conns(stopped)), "bluesky"), conns(stopped))).toEqual([]);
  });
});

describe("the dock line under 'Goes to ...'", () => {
  it("names what is not sent and what is switched off, in plain words", () => {
    const c = conns(live);
    expect(notSentBits(modelFor(c))).toEqual(["Not sent: X, LinkedIn and Threads"]);
    expect(notSentBits(toggleIncluded(modelFor(c), "bluesky"))).toEqual(["Not sent: X, LinkedIn and Threads", "Switched off: Bluesky"]);
  });
});

describe("words: true and plain (S-093 copy rules)", () => {
  const c0 = conns(null);
  const c1 = conns(live);
  const everything: string[] = [];
  for (const c of [c0, c1, conns(stopped)]) {
    for (const flip of [false, true]) {
      let m = modelFor(c);
      if (flip) m = toggleIncluded(m, "bluesky");
      for (const p of PLATFORM_IDS) {
        const s = st(m, c, p);
        everything.push(s.chip, s.line);
      }
      const b = explainNothingToSend(m);
      if (b) everything.push(b.title, b.body, b.action);
    }
  }
  everything.push(reconnectBlocked(["bluesky"]).title, reconnectBlocked(["bluesky"]).body);
  everything.push(...HOWTO_STEPS.flatMap((s) => [s.title, s.text]), ...notSentBits(modelFor(c1)));

  it("no jargon: never 'tab', 'frozen' or 'copy-only' as bare words", () => {
    for (const t of everything) {
      expect(t, t).not.toMatch(/\btabs?\b/i);
      expect(t, t).not.toMatch(/frozen/i);
      expect(t, t).not.toMatch(/copy[- ]only/i);
    }
  });

  it("the how-this-works strip has exactly the three steps: write once, check each platform, choose where and when", () => {
    expect(HOWTO_STEPS.map((s) => s.title)).toEqual(["Write it once", "Check each platform", "Choose where and when"]);
  });

  it("the switch words are the approved mockup's, word for word, in BOTH states, and never claim an automatic rewrite (S-114)", () => {
    expect(TOGGLE_WORDS.off).toEqual({
      label: "Writing for all platforms at once",
      help: "One text goes everywhere. Switch on to write for one platform at a time.",
      lede: "One text, every platform at the same time. Check how it lands, then send.",
      heading: "Where it goes: all platforms",
      hint: "Goes to every platform as written",
    });
    expect(TOGGLE_WORDS.on).toEqual({
      label: "Writing for individual platforms",
      help: "Pick a platform and write just for it. Switch off to send one text to all.",
      lede: "Pick a platform, write just for it. Switch off any platform you want to skip.",
      heading: "Where it goes: pick a platform",
      hint: "Your main text. Each platform starts from it.",
    });
    expect(toggleWords(false)).toBe(TOGGLE_WORDS.off);
    expect(toggleWords(true)).toBe(TOGGLE_WORDS.on);
    const all = [...Object.values(TOGGLE_WORDS.off), ...Object.values(TOGGLE_WORDS.on)].join(" ");
    expect(all).not.toMatch(/automatic|converted|rewrit(?:es|ten) for you|optimi[sz]/i);
  });

  it("S-106: nothing the user can read still says 'Same everywhere' or 'Fit each'", () => {
    const q1 = oneTextQuestion(["X"]);
    const q2 = oneTextQuestion(["X", "LinkedIn"]);
    const words = [...everything, ...Object.values(TOGGLE_WORDS.on), ...Object.values(TOGGLE_WORDS.off), ...Object.values(q1), ...Object.values(q2), ...HOWTO_STEPS.map((s) => s.text)];
    for (const t of words) expect(t, t).not.toMatch(/same everywhere|fit each/i);
  });

  it("N3 (S-108): every word the user can read says 'platform', never 'place' (chips, lines, dialogs, strip titles and steps, the switch, the question)", () => {
    const words = [
      ...everything, ...Object.values(TOGGLE_WORDS.on), ...Object.values(TOGGLE_WORDS.off), ...Object.values(oneTextQuestion(["X"])), ...Object.values(oneTextQuestion(["X", "LinkedIn"])),
      ...HOWTO_STEPS.flatMap((s) => [s.title, s.text]), noAccountWords(null).line, noAccountWords(null).chip,
    ];
    expect(words.length).toBeGreaterThan(20);
    for (const t of words) expect(t, t).not.toMatch(/\bplaces?\b/i);
  });

  it("N2 (S-108): with 2 or more platforms it says 'They will be replaced', with one 'X's own text will be replaced' (never 'It')", () => {
    expect(oneTextQuestion(["X", "LinkedIn"]).body).not.toMatch(/\bIt will\b/);
    expect(oneTextQuestion(["X"]).body).not.toMatch(/\bThey\b/);
  });

  it("S-106 / S-114: the question when the switch goes OFF names the platform in plain words, says every platform is switched back on, and the buttons are Keep separate / Use one text", () => {
    expect(oneTextQuestion(["X"])).toEqual({
      title: "Go back to one text for everyone?",
      body: "X's own text will be replaced by the main text, and every platform is switched back on.",
      keep: "Keep separate",
      use: "Use one text",
    });
    expect(oneTextQuestion(["X", "LinkedIn"]).body).toBe("X and LinkedIn each have their own text. They will be replaced by the main text, and every platform is switched back on.");
    expect(oneTextQuestion(["Bluesky", "X", "Threads"]).body).toBe("Bluesky, X and Threads each have their own text. They will be replaced by the main text, and every platform is switched back on.");
  });

  it("the how-this-works step 2 points at the switch under the box, without quoting a label that changes with the switch", () => {
    expect(HOWTO_STEPS[1].text).toContain("switch under the box");
    expect(HOWTO_STEPS[1].text).not.toMatch(/Write differently|Writing for/);
  });
});

describe("noAccountWords: the same plain words on the Posts list and the post page (S-099, Skeptic S-094 F1)", () => {
  it("Bluesky: 'Not connected', and the line says connecting fixes it", () => {
    expect(noAccountWords("bluesky")).toMatchObject({ kind: "connect", chip: "Not connected" });
    expect(noAccountWords("bluesky").line).toBe("Bluesky is not connected, so nothing is sent there. Connect it to send, or copy the text and paste it yourself.");
  });
  it.each(["x", "linkedin", "threads"] as const)("%s: 'Coming soon' and the SAME sentence as the composer card; it never suggests connecting", (p) => {
    const w = noAccountWords(p);
    expect(w).toMatchObject({ kind: "soon", chip: "Coming soon" });
    expect(w.line).toMatch(/^Spectravo cannot post to .+ yet\. Copy the text and paste it yourself\.$/);
    expect(w.line).not.toMatch(/connect/i);
    const c = conns(live);
    expect(st(modelFor(c), c, p).line).toBe(w.line); // the composer card and the later screens cannot drift apart
  });
  it("an unknown platform gets the safe wording, never a connect hint", () => {
    expect(noAccountWords(null)).toMatchObject({ kind: "soon", chip: "Coming soon" });
  });
  it("the screens after the composer no longer use 'copy only' or 'left out' in what they show", () => {
    const root = join(__dirname, "..", "app");
    for (const f of ["page.tsx", join("posts", "[id]", "page.tsx")]) {
      const shown = readFileSync(join(root, f), "utf8").split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
      expect(shown, f).not.toMatch(/copy.only|left out/i);
    }
  });
});
