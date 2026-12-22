// What the composer v3 screen SAYS and SHOWS, worked out from the real data (S-114, the approved mockup
// work/design/composer-v3-toggle/index.html). No screen in here, so every state is a plain test.
//
// Nothing below is a fixed sentence about "Bluesky is connected": the bottom bar, the chips, the "asleep" note and the trim helper are
// all computed from the connections, the included flags and the texts. The typing and saving rules stay in composer-model.ts.
import {
  cutAt, departed, isDraftTab, nameList, overBy, platformName, rowState, type ComposerModel, type Counters, type RowState,
} from "@/lib/composer-model";
import { CONNECTABLE_NOW, toggleWords, type Conns } from "@/lib/platform-status";
import { PLATFORM_IDS, prepareText, type PlatformId } from "@/platforms/rules/common";
import type { CounterState } from "@/platforms/rules/counter";
import { xCost, xCostLines } from "@/platforms/rules";
import { findSpans } from "@/platforms/rules/bluesky-facets";
import { linksIn } from "@/platforms/rules/preview";

/** Can Spectravo really send to this platform right now: it has an account and its login still works. */
export function isLive(m: ComposerModel, conns: Conns, p: PlatformId): boolean {
  const t = m.tabs[p];
  if (!t.connected) return false;
  const c = conns[p];
  return c ? c.active : true;
}

// ---- the bottom bar --------------------------------------------------------------------------------------------------------------

export type GoesTo = { title: string; sub: string };

/**
 * "Goes to: Bluesky (own text). X, LinkedIn, Threads are copy-only for now." Exactly what Schedule / Post now will do:
 *   - "Goes to" = included, connected, login works (the platforms the server will send to);
 *   - a connected platform whose login stopped is NOT in that list: the bar says to reconnect it;
 *   - "copy-only for now" = included but nothing can be sent (no account, or Spectravo cannot post there yet);
 *   - "Not sending" = switched off with its own switch; "Already out" = already scheduled or sent.
 * `on` = the switch says "individual platforms": only then is "(own text)" said, like the mockup.
 */
export function goesTo(m: ComposerModel, conns: Conns, on: boolean): GoesTo {
  const draft = PLATFORM_IDS.filter((p) => isDraftTab(m.tabs[p]));
  const go = draft.filter((p) => m.tabs[p].included && isLive(m, conns, p));
  const stale = draft.filter((p) => m.tabs[p].included && m.tabs[p].connected && !isLive(m, conns, p));
  // copy-only = cannot be posted to yet (nobody can connect it). A platform that CAN be connected but is not (Bluesky) is not "copy-only":
  // it is sendable once connected (S-116 N2).
  const copy = draft.filter((p) => m.tabs[p].included && !m.tabs[p].connected && !CONNECTABLE_NOW[p]);
  const toConnect = draft.filter((p) => !m.tabs[p].connected && CONNECTABLE_NOW[p]);
  const skipped = draft.filter((p) => !m.tabs[p].included);
  const out = departed(m);

  const title = go.length
    ? "Goes to: " + go.map((p) => platformName(p) + (on && rowState(m, p) === "own" ? " (own text)" : "")).join(", ")
    : out.length && draft.length === 0
      ? "Already scheduled"
      : "Nothing will be sent";
  const bits: string[] = [];
  if (!go.length && !stale.length && !out.length) {
    const wants = toConnect.filter((p) => m.tabs[p].included);
    const connectedButOff = draft.some((p) => m.tabs[p].connected && !m.tabs[p].included);
    if (wants.length) bits.push(`Connect ${nameList(wants)} to send.`);
    else if (toConnect.length && !connectedButOff) bits.push(`Connect ${nameList(toConnect)} and switch ${toConnect.length > 1 ? "them" : "it"} on to send.`);
    else bits.push("Switch on a connected platform or connect one.");
  }
  if (stale.length) bits.push(`Reconnect ${nameList(stale)} first: the saved login stopped working.`);
  if (copy.length) bits.push(`${copy.map(platformName).join(", ")} ${copy.length > 1 ? "are" : "is"} copy-only for now.`);
  if (skipped.length) bits.push(`Not sending: ${skipped.map(platformName).join(", ")}.`);
  if (out.length) bits.push(`Already out: ${out.map(platformName).join(", ")}.`);
  return { title, sub: bits.join(" ") };
}

// ---- chips ------------------------------------------------------------------------------------------------------------------------

export type ChipTone = "ok" | "soon" | "bad" | "off";
export type Chip = {
  text: string;
  tone: ChipTone;
  /** "connect" / "reconnect": the chip is a link to the connect screen (S-093, S-094). null = a plain label. */
  action: "connect" | "reconnect" | null;
};

/** The chip next to a platform's name: Connected / Coming soon (the mockup), and the two other honest states Bluesky can be in. */
export function connectionChip(m: ComposerModel, conns: Conns, p: PlatformId, statusWords: Record<string, string>): Chip {
  const t = m.tabs[p];
  if (!isDraftTab(t)) return { text: statusWord(t, statusWords), tone: "off", action: null };
  if (t.connected) return isLive(m, conns, p) ? { text: "Connected", tone: "ok", action: null } : { text: `Reconnect ${platformName(p)}`, tone: "bad", action: "reconnect" };
  return CONNECTABLE_NOW[p] ? { text: `Connect ${platformName(p)}`, tone: "bad", action: "connect" } : { text: "Coming soon", tone: "soon", action: null };
}

/** Platforms Spectravo cannot post to yet and that nobody can connect: the "asleep for now" note is about these. */
export function sleepers(m: ComposerModel): PlatformId[] {
  return PLATFORM_IDS.filter((p) => isDraftTab(m.tabs[p]) && !m.tabs[p].connected && !CONNECTABLE_NOW[p]);
}

/**
 * What an EMPTY tile or preview says (S6, "empty states that teach"): where the post will show up, and the one next step for THIS platform.
 * Plain words, true for every state: the preview works without an account (it only shows your text), so it never says an account is needed to
 * SEE the preview; what an account is needed for is SENDING, and that is what the second sentence says.
 */
export function emptyWords(chip: Chip): string {
  const lead = "Your post appears here as you type.";
  if (chip.action === "connect" || chip.action === "reconnect") return `${lead} ${chip.text} to send it.`;
  if (chip.tone === "soon") return `${lead} You can copy it.`;
  return lead;
}

export function sleepNote(names: PlatformId[]): { title: string; text: string } {
  return {
    title: `${nameList(names)} ${names.length > 1 ? "are" : "is"} asleep for now`,
    text: "Spectravo can't post there yet. You can still check the preview and copy the text.",
  };
}

// ---- the trim helper -------------------------------------------------------------------------------------------------------------

export type TrimHelper = { platform: PlatformId; over: number; /** the one-click "Trim it" exists only for a platform Spectravo can send to */ canTrim: boolean };

/**
 * The blue helper above the tiles (switch OFF): only when a platform that is going out (or would be copied) is REALLY over its limit.
 * It talks about the first one that Spectravo can send to; if only copy-only platforms are over, it still says so, without a button.
 */
export function trimHelper(m: ComposerModel, counters: Counters, conns: Conns): TrimHelper | null {
  const bad = PLATFORM_IDS.filter((p) => isDraftTab(m.tabs[p]) && m.tabs[p].included && overBy(counters[p]) > 0);
  if (!bad.length) return null;
  const live = bad.find((p) => isLive(m, conns, p));
  const p = live ?? bad[0];
  return { platform: p, over: overBy(counters[p]), canTrim: live !== undefined };
}

// ---- the buddies -------------------------------------------------------------------------------------------------------------------

export type BuddyPlan = { post: boolean; retrying: boolean; unsure: boolean };

/**
 * Which of the three poses are on the composer. One of each at most, and they never repeat:
 *   post      always: it peeks over the writing card;
 *   retrying  ONLY while a platform is really over its limit (the trim helper, switch OFF);
 *   unsure    ONLY while the switch is ON and no platform is picked yet.
 * The "asleep for now" note has NO buddy (S-116 F4, Daksh's rule): a buddy means one post state (website/ART.md), and a platform that
 * cannot post yet is not a post state. The lavender "scheduled" buddy there would read as "these will go out later", which is false.
 */
export function buddyPlan(i: { on: boolean; picked: PlatformId | null; helper: TrimHelper | null }): BuddyPlan {
  return { post: true, retrying: !i.on && i.helper !== null, unsure: i.on && i.picked === null };
}

// ---- the right card: tiles (switch OFF), list + the picked platform's box (switch ON) ------------------------------------------------

/**
 * The word for a tab that already left the composer. M5a A5 (the A2 follow-up "Sending now" for a stuck LinkedIn tab): a `publishing` tab whose answer was
 * lost and that nobody can look up is NOT being sent right now, so the chip says it is not sure. Only that state; every other word is the table's.
 */
export const statusWord = (t: { status: string; unsure?: boolean }, words: Record<string, string> = STATUS_WORDS) => (t.unsure && t.status === "publishing" ? "Not sure yet" : (words[t.status] ?? t.status));

export const STATUS_WORDS: Record<string, string> = {
  scheduled: "Already scheduled",
  publishing: "Sending now",
  published: "Already live",
  failed: "Failed",
  cancelled: "Cancelled",
  missed: "Missed",
  paused: "Paused", // S-165 F5.3: a tab whose login ended (A3); without this the chip showed the raw word "paused"
};

export type Tile = {
  p: PlatformId;
  name: string;
  chip: Chip;
  text: string;
  used: number;
  limit: number;
  /** fill of the meter, 0..100 */
  pct: number;
  over: number;
  /** "main" = going out as written; "off" = switched off; "gone" = already scheduled / sent */
  state: "main" | "off" | "gone";
  /** the platform can be sent to, so the one-click "Trim it" is offered on its tile */
  canTrim: boolean;
  /** a reason other than length that the text cannot go as written (Threads: too many links ...) */
  needs: string | null;
  /** nothing can be sent there: the tile offers to copy the text */
  copyable: boolean;
  /** what the tile says while there is no text yet (emptyWords) */
  empty: string;
};

export type Row = {
  p: PlatformId;
  name: string;
  chip: Chip;
  state: RowState;
  /** the words for the second chip: Main text / Own text / Not sending (or the platform's own status when it already left) */
  stateWord: string;
  over: number;
  needsChange: boolean;
  selected: boolean;
  /** the send switch is on */
  sending: boolean;
  /** false once the platform already left: nothing to switch */
  canSwitch: boolean;
};

export type EditorView = {
  p: PlatformId;
  name: string;
  chip: Chip;
  used: number;
  limit: number;
  over: number;
  /** this platform has its own text (it differs from the main text): "Use the main text again" is offered */
  own: boolean;
  readOnly: boolean;
  /** the preview: [the part that fits, the part past the limit] */
  preview: [string, string];
  copyable: boolean;
  /** what the preview says while there is no text yet (emptyWords) */
  empty: string;
  notes: Array<{ text: string; bad: boolean }>;
  gone: string | null;
};

export type ScreenView = {
  on: boolean;
  words: ReturnType<typeof toggleWords>;
  tiles: Tile[];
  rows: Row[];
  editor: EditorView | null;
  helper: TrimHelper | null;
  sleeping: PlatformId[];
  goes: GoesTo;
  buddies: BuddyPlan;
};

/** Short notes that are TRUE for a platform's text (links, costs, escaping) and what else would stop it: shown under the picked platform's preview. */
export function platformNotes(p: PlatformId, text: string, c: CounterState): Array<{ text: string; bad: boolean }> {
  const out: Array<{ text: string; bad: boolean }> = [];
  for (const x of c.problems) if (x.code !== "empty" && x.code !== "too_long") out.push({ text: x.message, bad: x.severity === "error" });
  if (p === "x" && CONNECTABLE_NOW.x) {
    const l = xCostLines(xCost(text));
    out.push({ text: l.price, bad: false }, { text: l.source, bad: false });
  }
  if (p === "bluesky") {
    // S4b: true now. Links and #tags are sent as facets (providers/bluesky.ts) (rules/bluesky-facets.ts). The preview card does not colour them yet (previewPieces has no screen caller); this note is what the screen says.
    const spans = findSpans(prepareText(text));
    if (spans.some((s) => s.kind !== "mention")) out.push({ text: "Links and #tags are clickable on Bluesky.", bad: false });
    if (spans.some((s) => s.kind === "mention")) out.push({ text: "An @name is a link only if Bluesky finds that account when the post goes out.", bad: false });
  }
  if (p === "linkedin") out.push({ text: "LinkedIn shows no link card for API posts.", bad: false });
  if (p === "threads" && linksIn(text).length > 0) out.push({ text: "The first link becomes the preview.", bad: false });
  return out;
}

/**
 * Everything the right card and the bottom bar draw, from the data. `m` and `counters` are the (slightly delayed) model the previews use;
 * `picked` is the platform chosen in the list (null = none: nothing is picked until the user picks one).
 */
export function screenView(i: { model: ComposerModel; counters: Counters; conns: Conns; picked: PlatformId | null; on: boolean }): ScreenView {
  const { model: m, counters, conns, picked, on } = i;
  const chipOf = (p: PlatformId) => connectionChip(m, conns, p, STATUS_WORDS);
  const tiles: Tile[] = PLATFORM_IDS.map((p) => {
    const t = m.tabs[p];
    const c = counters[p];
    const over = overBy(c);
    const gone = !isDraftTab(t);
    const needs = !gone && t.included && over === 0 && c.level === "blocked" ? (c.problems.find((x) => x.severity === "error")?.message ?? `${platformName(p)} needs a change.`) : null;
    return {
      p, name: platformName(p), chip: chipOf(p), text: t.body, used: c.used, limit: c.limit, pct: c.limit ? Math.min(100, (c.used / c.limit) * 100) : 0, over,
      state: gone ? "gone" : t.included ? "main" : "off",
      canTrim: !gone && t.included && over > 0 && isLive(m, conns, p),
      needs, copyable: !gone && !t.connected, empty: emptyWords(chipOf(p)),
    };
  });
  const rows: Row[] = PLATFORM_IDS.map((p) => {
    const t = m.tabs[p];
    const c = counters[p];
    const gone = !isDraftTab(t);
    const st = rowState(m, p);
    const over = !gone && t.included ? overBy(c) : 0;
    return {
      p, name: platformName(p), chip: chipOf(p), state: st, stateWord: gone ? statusWord(t) : st === "own" ? "Own text" : st === "off" ? "Not sending" : "Main text",
      over, needsChange: !gone && t.included && over === 0 && c.level === "blocked", selected: picked === p, sending: t.included, canSwitch: !gone,
    };
  });
  let editor: EditorView | null = null;
  if (on && picked) {
    const t = m.tabs[picked];
    const c = counters[picked];
    const gone = !isDraftTab(t);
    const over = gone ? 0 : overBy(c);
    editor = {
      p: picked, name: platformName(picked), chip: chipOf(picked), used: c.used, limit: c.limit, over,
      // the cut is only worked out when the counter says the text is too long (no counting work for every keystroke)
      own: !gone && !t.linked && t.body !== m.main, readOnly: gone, preview: over > 0 ? cutAt(picked, t.body) : [t.body, ""], copyable: !gone && !t.connected, empty: emptyWords(chipOf(picked)),
      notes: platformNotes(picked, t.body, c), gone: gone ? statusWord(t) : null,
    };
  }
  const helper = trimHelper(m, counters, conns);
  const sleeping = sleepers(m);
  return { on, words: toggleWords(on), tiles, rows, editor, helper, sleeping, goes: goesTo(m, conns, on), buddies: buddyPlan({ on, picked, helper }) };
}
