// The composer's data rules, with no screen in them (M4 slices S3a/S3b-safety UI; work/builder/m4-design.md 1b, 1c).
//
// The screen keeps ONE `ComposerModel`. Every typing rule lives here so it can be tested without a browser:
//
//   * typing in a PLACE's own box changes only that place (the tab stops following the main text);
//   * typing in the MAIN box changes only the draft tabs that still follow it, and nothing else;
//   * "Same everywhere" = every included draft tab follows the main text; typing in a place there gives that place its own
//     text and the mode becomes "Fit each" (the screen says so and offers Undo, it never writes one keystroke everywhere);
//   * a tab that already left `draft` (scheduled, sent, cancelled ...) is read-only here: nothing in this file edits it.
import { PLATFORM_IDS, type PlatformId } from "@/platforms/rules/common";
import { counterState, type CounterState } from "@/platforms/rules/counter";
import { PLATFORM_RULES } from "@/platforms/rules";
import type { SavePayload, WireDraft } from "@/lib/autosave";

export type TextMode = "same" | "fit";

export type TabState = {
  id: string | null;
  linked: boolean;
  included: boolean;
  body: string;
  /** The server's status for this tab; "draft" for everything that has not left the composer. */
  status: string;
  /** false = no connected account: a copy-only tab. */
  connected: boolean;
};

export type ComposerModel = { main: string; mode: TextMode; tabs: Record<PlatformId, TabState> };

export const FIELD_MAX_CHARS = 20_000;

export const isDraftTab = (t: TabState) => t.status === "draft";

export function emptyModel(connected: Record<PlatformId, boolean>): ComposerModel {
  const tab = (p: PlatformId): TabState => ({ id: null, linked: true, included: true, body: "", status: "draft", connected: connected[p] });
  return { main: "", mode: "fit", tabs: { bluesky: tab("bluesky"), x: tab("x"), linkedin: tab("linkedin"), threads: tab("threads") } };
}

/** A model from what the server holds (opened by id, or after a switch / load-that-version). */
export function modelFromDraft(draft: Pick<WireDraft, "main" | "tabs">, connected: Record<PlatformId, boolean>): ComposerModel {
  const m = emptyModel(connected);
  m.main = draft.main;
  for (const t of draft.tabs) {
    if (t.threadPosition !== 0) continue;
    m.tabs[t.platform] = { id: t.id, linked: t.linked, included: t.included, body: t.body, status: t.status, connected: t.connected };
  }
  const ownText = PLATFORM_IDS.some((p) => isDraftTab(m.tabs[p]) && m.tabs[p].included && !m.tabs[p].linked && m.tabs[p].body !== m.main);
  m.mode = ownText ? "fit" : "same";
  if (m.mode === "same") {
    // "same" means included draft tabs follow the main text: an unlinked tab that happens to equal it is linked again (same words, nothing lost)
    for (const p of PLATFORM_IDS) {
      const t = m.tabs[p];
      if (isDraftTab(t) && t.included && !t.linked && t.body === m.main) t.linked = true;
    }
  }
  return m;
}

/** What goes to the server: DRAFT tabs only (the server never rewrites the others, and says so). */
export function toPayload(m: ComposerModel): SavePayload {
  return {
    main: m.main,
    tabs: PLATFORM_IDS.filter((p) => isDraftTab(m.tabs[p])).map((p) => {
      const t = m.tabs[p];
      return t.linked ? { platform: p, linked: true, included: t.included } : { platform: p, linked: false, included: t.included, body: t.body };
    }),
  };
}

const clone = (m: ComposerModel): ComposerModel => ({ ...m, tabs: Object.fromEntries(PLATFORM_IDS.map((p) => [p, { ...m.tabs[p] }])) as ComposerModel["tabs"] });

/** Typing in the MAIN box. Only draft tabs that follow the main text are written. */
export function setMain(m: ComposerModel, text: string): ComposerModel {
  const n = clone(m);
  n.main = text;
  for (const p of PLATFORM_IDS) {
    const t = n.tabs[p];
    if (isDraftTab(t) && t.linked) t.body = text;
  }
  return n;
}

export type TabEdit = { model: ComposerModel; /** Typing in Same everywhere: the model switched to Fit each; the screen shows the Undo toast. */ switchedFromSame: boolean };

/** Typing in a PLACE's own box. Changes that place and nothing else. */
export function editTab(m: ComposerModel, platform: PlatformId, text: string): TabEdit {
  const t = m.tabs[platform];
  if (!isDraftTab(t)) return { model: m, switchedFromSame: false }; // read-only: no change
  const n = clone(m);
  n.tabs[platform].body = text;
  n.tabs[platform].linked = false;
  const switched = m.mode === "same";
  if (switched) n.mode = "fit";
  return { model: n, switchedFromSame: switched };
}

/** "Undo" after the Same everywhere -> Fit each toast: that place follows the main text again. */
export function undoOwnText(m: ComposerModel, platform: PlatformId): ComposerModel {
  const n = clone(m);
  const t = n.tabs[platform];
  if (!isDraftTab(t)) return m;
  t.body = n.main;
  t.linked = true;
  if (PLATFORM_IDS.every((p) => !isDraftTab(n.tabs[p]) || !n.tabs[p].included || n.tabs[p].linked)) n.mode = "same";
  return n;
}

/** "Match main text" on one place. */
export function relink(m: ComposerModel, platform: PlatformId): ComposerModel {
  const n = clone(m);
  const t = n.tabs[platform];
  if (!isDraftTab(t)) return m;
  t.body = n.main;
  t.linked = true;
  return n;
}

/** "Leave X out today" / "Add X back". Only a connected draft tab can be left out. */
export function toggleIncluded(m: ComposerModel, platform: PlatformId): ComposerModel {
  const t = m.tabs[platform];
  if (!isDraftTab(t) || !t.connected) return m;
  const n = clone(m);
  n.tabs[platform].included = !t.included;
  return n;
}

/** The switch itself. (Fit each -> Same everywhere replaces own texts: the screen asks first, and the server does it.) */
export function setMode(m: ComposerModel, mode: TextMode): ComposerModel {
  return m.mode === mode ? m : { ...clone(m), mode };
}

/** Places that have their own text (what "Replace with the main text?" is about). Included draft tabs only, like the server. */
export function ownTextTabs(m: ComposerModel): PlatformId[] {
  return PLATFORM_IDS.filter((p) => {
    const t = m.tabs[p];
    return isDraftTab(t) && t.included && !t.linked && t.body !== m.main;
  });
}

/** Which places a keystroke in the main box reaches right now (the "Typing here changes ..." line). */
export function followers(m: ComposerModel): PlatformId[] {
  return PLATFORM_IDS.filter((p) => isDraftTab(m.tabs[p]) && m.tabs[p].linked);
}

/** Places that will actually be scheduled by Schedule / Post now: connected, included, still a draft. */
export function postable(m: ComposerModel): PlatformId[] {
  return PLATFORM_IDS.filter((p) => m.tabs[p].connected && m.tabs[p].included && isDraftTab(m.tabs[p]));
}
export const copyOnly = (m: ComposerModel): PlatformId[] => PLATFORM_IDS.filter((p) => !m.tabs[p].connected && isDraftTab(m.tabs[p]));
export const leftOut = (m: ComposerModel): PlatformId[] => PLATFORM_IDS.filter((p) => m.tabs[p].connected && !m.tabs[p].included && isDraftTab(m.tabs[p]));
/** Tabs that already left the composer (P4: the user must SEE this, or they keep typing into a post that went away). */
export const departed = (m: ComposerModel): PlatformId[] => PLATFORM_IDS.filter((p) => !isDraftTab(m.tabs[p]));

export const hasAnyText = (m: ComposerModel): boolean => m.main.trim() !== "" || PLATFORM_IDS.some((p) => isDraftTab(m.tabs[p]) && !m.tabs[p].linked && m.tabs[p].body.trim() !== "");

// ---- counters ------------------------------------------------------------------------------------------------------

/** Text longer than a field may be is not run through the counters (twitter-text is slow on huge dotted text, design N1). */
export function counterFor(platform: PlatformId, text: string): CounterState {
  if (text.length > FIELD_MAX_CHARS) {
    const limit = PLATFORM_RULES[platform].limit;
    return {
      platform,
      used: text.length,
      limit,
      remaining: limit - text.length,
      level: "over",
      label: `${text.length.toLocaleString("en-US")} / ${limit.toLocaleString("en-US")}`,
      problems: [{ code: "too_long", severity: "error", message: `This text is longer than ${FIELD_MAX_CHARS.toLocaleString("en-US")} characters, which Spectravo cannot save.` }],
      ok: false,
    };
  }
  return counterState(platform, text);
}

export type Counters = Record<PlatformId, CounterState>;
export function countersOf(m: ComposerModel): Counters {
  return Object.fromEntries(PLATFORM_IDS.map((p) => [p, counterFor(p, m.tabs[p].body)])) as Counters;
}

/** Included, connected, draft places whose text does not fit (they block Schedule and Post now). Copy-only places never block. */
export function blockers(m: ComposerModel, counters: Counters): PlatformId[] {
  return postable(m).filter((p) => !counters[p].ok);
}

export const overBy = (c: CounterState): number => Math.max(0, c.used - c.limit);

// ---- words ---------------------------------------------------------------------------------------------------------
export const platformName = (p: PlatformId): string => PLATFORM_RULES[p].label;

export function nameList(ids: PlatformId[]): string {
  const n = ids.map(platformName);
  if (n.length < 3) return n.join(" and ");
  return `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
}
