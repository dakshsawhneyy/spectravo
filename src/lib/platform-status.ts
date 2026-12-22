// What each place says about itself, in plain words (S-093, user #1 feedback). No screen in here, so every state is a test.
//
// The facts this file must not paper over:
//   * today only Bluesky can really send; X, LinkedIn and Threads can only be copied (the real connections are M5);
//   * so "not connected" has two honest meanings: "you can connect it" (Bluesky) and "Spectravo cannot send there yet" (the others).
import { copyOnly, isDraftTab, leftOut, nameList, platformName, postable, type ComposerModel } from "@/lib/composer-model";
import { PLATFORM_IDS, type PlatformId } from "@/platforms/rules/common";

/** Per platform: can the user connect it on the connect screen today? Flip a value to true when its connect form exists (M5). */
export const CONNECTABLE_NOW: Record<PlatformId, boolean> = { bluesky: true, x: false, linkedin: false, threads: false };

export type ConnInfo = { label: string; active: boolean } | null;
export type Conns = Record<PlatformId, ConnInfo>;

export type StatusKind = "ready" | "left_out" | "connect" | "reconnect" | "soon" | "gone";
export type PlatformStatus = {
  kind: StatusKind;
  /** The chip on the card. */
  chip: string;
  /** One line under the chip: what the chip means. */
  line: string;
  /** Only "connect" and "reconnect": the chip is a link to the connect screen. */
  connectLabel: string | null;
  /** Can the "Send to this platform" switch be turned on or off here? */
  canToggle: boolean;
  /** Is the "Send to this platform" switch on? */
  sendOn: boolean;
};

const handle = (p: PlatformId, c: ConnInfo) => (c && c.label ? (p === "linkedin" ? c.label : `@${c.label.replace(/^@/, "")}`) : "");

export function platformStatus(p: PlatformId, conn: ConnInfo, tab: { connected: boolean; included: boolean; status: string }): PlatformStatus {
  const name = platformName(p);
  if (tab.status !== "draft") {
    return { kind: "gone", chip: "Already out", line: "It already left, so its text can no longer be changed here.", connectLabel: null, canToggle: false, sendOn: false };
  }
  if (tab.connected && conn && !conn.active) {
    return {
      kind: "reconnect",
      chip: `Login stopped - Reconnect ${name}`,
      line: `The saved ${name} login stopped working. Reconnect it to send here.`,
      connectLabel: `Reconnect ${name}`,
      canToggle: true,
      sendOn: tab.included,
    };
  }
  if (tab.connected) {
    return tab.included
      ? { kind: "ready", chip: "Connected - will be sent", line: `Goes to ${handle(p, conn) || name} when you press Schedule or Post now.`, connectLabel: null, canToggle: true, sendOn: true }
      : { kind: "left_out", chip: "Connected - switched off", line: `Not sent to ${name} for this post. Switch it on to send it.`, connectLabel: null, canToggle: true, sendOn: false };
  }
  if (CONNECTABLE_NOW[p]) {
    return {
      kind: "connect",
      chip: `Not connected - Connect ${name}`,
      line: `Nothing is sent to ${name} until you connect it. You can still copy the text.`,
      connectLabel: `Connect ${name}`,
      canToggle: false,
      sendOn: false,
    };
  }
  return { kind: "soon", chip: "Coming soon - copy text", line: noAccountWords(p).line, connectLabel: null, canToggle: false, sendOn: false };
}

/**
 * The words for a place that has no connected account, on the screens AFTER the composer (the Posts list and the post page), so they say the
 * same thing as the composer's chip (S-099, Skeptic S-094 F1). Two honest cases: Bluesky "is not connected" (connecting fixes it) and
 * X, LinkedIn, Threads "coming soon" (Spectravo cannot post there yet, so a "connect" hint would be a lie). Never "copy only".
 */
export function noAccountWords(p: PlatformId | null): { kind: "connect" | "soon"; chip: string; line: string } {
  const name = p ? platformName(p) : "This platform";
  if (p && CONNECTABLE_NOW[p]) {
    return { kind: "connect", chip: "Not connected", line: `${name} is not connected, so nothing is sent there. Connect it to send, or copy the text and paste it yourself.` };
  }
  return { kind: "soon", chip: "Coming soon", line: `Spectravo cannot post to ${name} yet. Copy the text and paste it yourself.` };
}

// ---- the dead end ("Nothing to schedule") --------------------------------------------------------------------------------

export type Blocked =
  | { kind: "connect"; title: string; body: string; action: string }
  | { kind: "reconnect"; title: string; body: string; action: string }
  | { kind: "switch_on"; title: string; body: string; action: string; platform: PlatformId };

/**
 * Called when Schedule / Post now finds nothing to send. Says what is wrong in plain words and offers the one fix that
 * works. null = something can be sent (or everything already left: the screen has its own words for that).
 */
export function explainNothingToSend(m: ComposerModel): Blocked | null {
  if (postable(m).length > 0) return null;
  if (PLATFORM_IDS.some((p) => !isDraftTab(m.tabs[p]))) return null;
  const others = copyOnly(m).filter((p) => p !== "bluesky");
  const bs = m.tabs.bluesky;
  if (bs.connected && !bs.included) {
    return {
      kind: "switch_on",
      platform: "bluesky",
      title: "Nothing is switched on to send",
      body: others.length
        ? `${nameList(others)} can't be sent yet. Copy the text, or switch on Bluesky.`
        : "Bluesky is switched off for this post. Switch it on to send it.",
      action: "Switch on Bluesky",
    };
  }
  if (!bs.connected) {
    return {
      kind: "connect",
      title: "Connect Bluesky to schedule",
      body: `Bluesky is the only platform Spectravo can send to today, and it is not connected yet.${others.length ? ` ${nameList(others)} can't be sent yet: copy the text for ${others.length > 1 ? "those" : "that one"}.` : ""} Your text is saved. After you connect, you come straight back to this draft.`,
      action: "Connect Bluesky",
    };
  }
  return null;
}

/** Included, connected places whose saved login stopped working: the server refuses these, so say it before asking. */
export function needsReconnect(m: ComposerModel, conns: Conns): PlatformId[] {
  return postable(m).filter((p) => conns[p] && !conns[p]!.active);
}

export function reconnectBlocked(ids: PlatformId[]): Blocked {
  const n = nameList(ids);
  return {
    kind: "reconnect",
    title: `Reconnect ${n} to schedule`,
    body: `The saved login for ${n} stopped working, so nothing can be sent there. Your text is saved. After you reconnect, you come straight back to this draft.`,
    action: ids.length === 1 ? `Reconnect ${n}` : "Open the connect screen",
  };
}

/** The dock line under "Goes to ...": what does NOT go out, in plain words. */
export function notSentBits(m: ComposerModel): string[] {
  const out: string[] = [];
  const co = copyOnly(m);
  const lo = leftOut(m);
  if (co.length) out.push(`Not sent: ${nameList(co)}`);
  if (lo.length) out.push(`Switched off: ${nameList(lo)}`);
  return out;
}

// ---- "how this works" strip ------------------------------------------------------------------------------------------

/** The strip is dismissed for good with a cookie, so the SERVER knows and draws the page right the first time (no jump). */
export const HOWTO_COOKIE = "sv_howto_done";
export const HOWTO_STEPS: ReadonlyArray<{ title: string; text: string }> = [
  { title: "Write it once", text: "Type your idea in the big box. Every platform starts with this same text." },
  { title: "Check each platform", text: "The tiles show how it will look. Need other words for one platform? Use the switch under the box to write for individual platforms." },
  { title: "Choose where and when", text: "Switch off any platform you do not want, then press Schedule or Post now." },
];

// ---- the one switch (S-106, S-114: the approved composer v3 mockup) -----------------------------------------------------------

/**
 * The words of the switch, in BOTH states: its label, its help line, the line under the title, the heading of the right card and the
 * small hint under the main box all change with the switch. The strings are the mockup's, word for word (a test pins every one).
 * Turning the switch ON does NOT rewrite anything: it shows a list of platforms; the one you pick gets its own box, which starts with
 * the main text. "Suggest a fit" and the thread preview (src/components/composer/fit-panel.tsx) are built, but they only ever make a
 * suggestion when a button is pressed and change one platform's text only on Accept; nothing here may claim an automatic conversion.
 * (Switching the toggle itself never writes a suggestion anywhere.)
 */
export const TOGGLE_WORDS = {
  off: {
    label: "Writing for all platforms at once",
    help: "One text goes everywhere. Switch on to write for one platform at a time.",
    lede: "One text, every platform at the same time. Check how it lands, then send.",
    heading: "Where it goes: all platforms",
    hint: "Goes to every platform as written",
  },
  on: {
    label: "Writing for individual platforms",
    help: "Pick a platform and write just for it. Switch off to send one text to all.",
    lede: "Pick a platform, write just for it. Switch off any platform you want to skip.",
    heading: "Where it goes: pick a platform",
    hint: "Your main text. Each platform starts from it.",
  },
} as const;
export const toggleWords = (on: boolean) => (on ? TOGGLE_WORDS.on : TOGGLE_WORDS.off);

/**
 * The question when the switch goes OFF and platforms have their own text. One platform: "X's own text will be replaced by the main
 * text ...". It also says the other thing "Use one text" does (every platform is switched back on), so nothing happens unsaid.
 */
export function oneTextQuestion(names: string[]): { title: string; body: string; keep: string; use: string } {
  const list = names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  const tail = "and every platform is switched back on.";
  return {
    title: "Go back to one text for everyone?",
    body: names.length === 1 ? `${names[0]}'s own text will be replaced by the main text, ${tail}` : `${list} each have their own text. They will be replaced by the main text, ${tail}`,
    keep: "Keep separate",
    use: "Use one text",
  };
}

