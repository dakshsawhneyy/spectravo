// The composer's data rules, with no screen in them (M4 slices S3a/S3b-safety UI; work/builder/m4-design.md 1b, 1c).
//
// The screen keeps ONE `ComposerModel`. Every typing rule lives here so it can be tested without a browser:
//
//   * typing in a PLACE's own box changes only that place (the tab stops following the main text);
//   * typing in the MAIN box changes only the draft tabs that still follow it, and nothing else;
//   * S-106 / S-114: the screen has ONE switch, "Writing for all platforms at once" (OFF) / "Writing for individual platforms" (ON).
//     OFF = mode "same" = every draft tab follows the main text. ON = mode "fit" = a platform may have its own text.
//     "Same everywhere" / "Fit each" are internal names only: they never reach the screen. Typing in a platform's box while
//     the mode is "same" still gives only that platform its own text and flips the mode (the screen cannot do that: the
//     platform boxes only exist while the switch is ON);
//   * a tab that already left `draft` (scheduled, sent, cancelled ...) is read-only here: nothing in this file edits it.
import { graphemes, PLATFORM_IDS, type PlatformId } from "@/platforms/rules/common"; // graphemes: the rules folder is the only place that counts text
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
  /** M5a A5: the server says nobody can tell whether this tab's post went out (see DraftTab.unsure). Only drawn; nothing here edits it. */
  unsure?: boolean;
};

export type ComposerModel = { main: string; mode: TextMode; tabs: Record<PlatformId, TabState> };

export const FIELD_MAX_CHARS = 20_000;

export const isDraftTab = (t: TabState) => t.status === "draft";

export function emptyModel(connected: Record<PlatformId, boolean>): ComposerModel {
  const tab = (p: PlatformId): TabState => ({ id: null, linked: true, included: true, body: "", status: "draft", connected: connected[p] });
  // S-106: a new draft starts with the switch OFF (one text for everyone)
  return { main: "", mode: "same", tabs: { bluesky: tab("bluesky"), x: tab("x"), linkedin: tab("linkedin"), threads: tab("threads") } };
}

/** A model from what the server holds (opened by id, or after a switch / load-that-version). */
export function modelFromDraft(draft: Pick<WireDraft, "main" | "tabs">, connected: Record<PlatformId, boolean>): ComposerModel {
  const m = emptyModel(connected);
  m.main = draft.main;
  for (const t of draft.tabs) {
    if (t.threadPosition !== 0) continue;
    m.tabs[t.platform] = { id: t.id, linked: t.linked, included: t.included, body: t.body, status: t.status, connected: t.connected, ...(t.unsure ? { unsure: true } : {}) };
  }
  // S-114: the switch follows the data. ANY draft platform with its own text (switched off or not) means ON: parked text is still own text.
  m.mode = ownTextTabs(m).length > 0 ? "fit" : "same";
  if (m.mode === "same") {
    // "same" means draft tabs follow the main text: an unlinked tab that happens to equal it is linked again (same words, nothing lost)
    for (const p of PLATFORM_IDS) {
      const t = m.tabs[p];
      if (isDraftTab(t) && !t.linked && t.body === m.main) t.linked = true;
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

export type TabEdit = { model: ComposerModel; /** Typing in a place while the model said "one text": the flag flipped to "per platform". */ switchedFromSame: boolean };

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

/** That place follows the main text again (the "Undo" of S-093; no screen uses it since S-106, the model keeps it and its tests). */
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

/**
 * The send switch of a platform ("skip this platform"). S-114: every draft platform has one, connected or not (the mockup's rows say
 * "Not sending" for any of them). It only flips the existing `included` flag: no new data. A platform that already left cannot be switched.
 */
export function toggleIncluded(m: ComposerModel, platform: PlatformId): ComposerModel {
  const t = m.tabs[platform];
  if (!isDraftTab(t)) return m;
  const n = clone(m);
  n.tabs[platform].included = !t.included;
  return n;
}

/** Sets the flag only. (Turning the screen switch OFF goes through toggleStep: it asks first when own texts would be replaced, and the server does the replacing.) */
export function setMode(m: ComposerModel, mode: TextMode): ComposerModel {
  return m.mode === mode ? m : { ...clone(m), mode };
}

/**
 * Is the "Writing for individual platforms" switch ON? It follows the data, so it never says OFF while a platform has its own words:
 * either the model's flag is set, or a draft platform really differs from the main text (no stored flag: a reload gives the same answer).
 */
export const perPlatformOn = (m: ComposerModel): boolean => m.mode === "fit" || ownTextTabs(m).length > 0;

export type ToggleStep =
  | { kind: "on"; model: ComposerModel }
  | { kind: "off"; model: ComposerModel }
  /** Turning it OFF would throw text away: ask first (these places). The server does the replacing, after "Use one text". */
  | { kind: "confirm"; places: PlatformId[] };

/** The user flipped the switch. ON is always free (every box starts with the main text). OFF asks first when a place has its own text. */
export function toggleStep(m: ComposerModel, wantOn: boolean): ToggleStep {
  if (wantOn) return { kind: "on", model: setMode(m, "fit") };
  const places = ownTextTabs(m);
  if (places.length > 0) return { kind: "confirm", places };
  return { kind: "off", model: toOneText(m) };
}

/**
 * OFF with nothing to replace: every draft platform already says the main text, so they all follow it again (a platform edited
 * back to the main text must follow later main edits, or the one-text view would show a lie).
 */
export function toOneText(m: ComposerModel): ComposerModel {
  const n = clone(m);
  n.mode = "same";
  for (const p of PLATFORM_IDS) {
    const t = n.tabs[p];
    if (isDraftTab(t) && !t.linked && t.body === n.main) t.linked = true;
  }
  return n;
}

/** Every draft platform is sent again (what "Use one text" does together with replacing the texts). Platforms that already left are not touched. */
export function setAllIncluded(m: ComposerModel): ComposerModel {
  const n = clone(m);
  for (const p of PLATFORM_IDS) if (isDraftTab(n.tabs[p])) n.tabs[p].included = true;
  return n;
}

/** The way a platform is drawn in the list: "off" = Not sending, "own" = Own text, "main" = Main text (the mockup's three words). */
export type RowState = "off" | "own" | "main";
export function rowState(m: ComposerModel, p: PlatformId): RowState {
  const t = m.tabs[p];
  if (!t.included) return "off";
  return !t.linked && t.body !== m.main ? "own" : "main";
}

/** How many characters (graphemes) of the text fit in the platform: the longest start of the text whose count (plus `tail`) is within the limit. */
function fitCount(platform: PlatformId, parts: string[], tail: string): number {
  const limit = PLATFORM_RULES[platform].limit;
  const fits = (n: number) => counterFor(platform, parts.slice(0, n).join("").trimEnd() + tail).used <= limit;
  let lo = 0;
  let hi = parts.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (fits(mid)) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The text cut at the platform's limit, for "Trim it": the start that fits, then "…". Text that already fits comes back unchanged. */
export function trimmedFor(platform: PlatformId, text: string): string {
  if (counterFor(platform, text).used <= PLATFORM_RULES[platform].limit) return text;
  const parts = graphemes(text);
  return parts.slice(0, fitCount(platform, parts, "…")).join("").trimEnd() + "…";
}

/** The preview marks what a platform would cut off: [the part that fits, the part past the limit]. */
export function cutAt(platform: PlatformId, text: string): [string, string] {
  if (counterFor(platform, text).used <= PLATFORM_RULES[platform].limit) return [text, ""];
  const parts = graphemes(text);
  const n = fitCount(platform, parts, "");
  return [parts.slice(0, n).join(""), parts.slice(n).join("")];
}

/**
 * "Trim it" (S-114, the approved mockup): turn the switch ON and give that platform its OWN text, the main text cut at its limit
 * (with "…"). The main text and every other platform stay as they are. The cut is one click the user made and is shown in the
 * platform's own box, where it can be edited or undone with "Use the main text again": nothing is cut silently.
 */
export function trimForPlatform(m: ComposerModel, platform: PlatformId): { model: ComposerModel; platform: PlatformId } {
  const t = m.tabs[platform];
  if (!isDraftTab(t)) return { model: m, platform };
  const n = clone(setMode(m, "fit"));
  n.tabs[platform].body = trimmedFor(platform, t.body);
  n.tabs[platform].linked = false;
  return { model: n, platform };
}

/**
 * Platforms that have their own text (what "Go back to one text for everyone?" is about): draft tabs that are unlinked AND really
 * differ from the main text. S-114: a switched-off platform counts too (its parked text is still its own text), so the switch cannot
 * say OFF while one is hiding; "Use one text" switches every platform back on first, so the server's replace reaches it too.
 */
export function ownTextTabs(m: ComposerModel): PlatformId[] {
  return PLATFORM_IDS.filter((p) => {
    const t = m.tabs[p];
    return isDraftTab(t) && !t.linked && t.body !== m.main;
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
