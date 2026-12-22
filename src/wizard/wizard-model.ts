// What the wizard says around the steps, and the two small checks it runs. Pure: no React, no database, no network, so the browser can run
// "Check what I pasted" on the text the person typed without anything leaving the page.
import type { WizardDef, WizardStep } from "./types";
import { endDateText } from "@/lib/connections-countdown";

/** "Connect X: 11 steps, about 15 minutes. You only do this once." The minutes are an ESTIMATE until a timed walk replaces them (design 8a). */
export function wizardHeader(def: WizardDef, name: string): string {
  return `Connect ${name}: ${def.steps.length} steps, about ${def.minutes} minutes. You only do this once.`;
}

/** Under every step: where its wording comes from. Never claims more than a person has done. LinkedIn's steps also hold things people only REPORT (a Company Page, verify first), so they say "docs and reports". */
export function provenance(step: WizardStep, name: string): string {
  if (step.lastWalked === null) return `From ${name}'s docs${name === "LinkedIn" ? " and reports" : ""}, not yet walked: a button may be called something else.`;
  const [y, m, d] = step.lastWalked.split("-").map(Number);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `Last checked on ${d} ${months[m - 1]} ${y}.`;
}

/**
 * Where a person tells us the portal looks different (design 8a: a GitHub issue link). The address is the project's own repository, the one
 * install.sh clones (REPO_URL, without ".git"), plus /issues: a test keeps the two in step.
 */
export const ISSUES_URL = "https://github.com/dakshsawhneyy/spectravo/issues";
export const WIZARD_FOOTER_BEFORE = "If your screen looks different, the portal changed: tell us (";
export const WIZARD_FOOTER_LINK = "open an issue on the project's GitHub page";
export const WIZARD_FOOTER_AFTER = ").";
export const WIZARD_FOOTER = `${WIZARD_FOOTER_BEFORE}${WIZARD_FOOTER_LINK}${WIZARD_FOOTER_AFTER}`;

// ---- "Check what I pasted" -----------------------------------------------------------------------------------------------------------

export type PasteLine = { field: "clientId" | "clientSecret" | "both"; ok: boolean; text: string };
export type PasteResult = { ok: boolean; lines: PasteLine[] };

/** The button's own label says what it does; this sentence sits next to it. */
export const checkPastedNote = (name: string) =>
  name === "X"
    ? "This only looks at what you typed. It does not ask X: X cannot check keys until you log in."
    : `This only looks at what you typed. It does not ask ${name}: your keys are only tried when you press Connect.`;
/** The X sentence, kept under its old name. */
export const CHECK_PASTED_NOTE = checkPastedNote("X");

/** "an X key", "a LinkedIn key": X is said "ex". */
export const an = (name: string) => (/^[aeiou]/i.test(name) || name === "X" ? "An" : "A");

/** Where on the platform's site the key is copied from (named in the "empty" line). */
const keysPage = (name: string) => (name === "LinkedIn" ? "the Auth tab of your LinkedIn app" : `${name}'s Keys and tokens page`);

const SHORT = 10; // "very short" (design 8c). A real key is far longer; the exact shape of X's and LinkedIn's keys is UNKNOWN, so nothing else about the shape is checked.

function one(name: string, label: string, raw: unknown, field: PasteLine["field"]): PasteLine {
  if (typeof raw !== "string" || raw.trim() === "") return { field, ok: false, text: `${label} is empty. Paste it from ${keysPage(name)}.` };
  const v = raw.trim();
  if (v.length > 512) return { field, ok: false, text: `${label} is far too long to be a key. Did you paste a whole page?` };
  if (/\s/.test(v)) return { field, ok: false, text: `${label} has a space or a line break in it. Copy only the key.` };
  if (/["'`]/.test(v)) return { field, ok: false, text: `${label} has a quote mark in it. Copy only the key, without quotes.` };
  if (v.length < SHORT) return { field, ok: false, text: `${label} is very short (${v.length} characters). ${an(name)} ${name} key is much longer: copy it again.` };
  return { field, ok: true, text: `${label} looks like a key (${v.length} characters; not shown).` };
}

/** Looks at the two boxes only. Same rules as the server's checkPastedKey (a test compares them) plus "very short" and "the same text in both boxes". */
export function checkPasted(name: string, input: { clientId: unknown; clientSecret: unknown }): PasteResult {
  const lines = [one(name, "The Client ID", input.clientId, "clientId"), one(name, "The Client Secret", input.clientSecret, "clientSecret")];
  const a = typeof input.clientId === "string" ? input.clientId.trim() : "";
  const b = typeof input.clientSecret === "string" ? input.clientSecret.trim() : "";
  if (a && a === b) lines.push({ field: "both", ok: false, text: "The Client ID and the Client Secret are the same text. They are two different keys: copy each one from its own line." });
  return { ok: lines.every((l) => l.ok), lines };
}

// ---- a doubled or swapped paste, and showing a saved Client ID back (S-169 L3) ---------------------------------------------------------

export type KeyMix = "same" | "swapped";

/**
 * What Spectravo can PROVE is a mistake in what was pasted, without knowing what a real key looks like (a0-facts did not record the shape of a LinkedIn
 * or X key, so no shape is guessed):
 *  - "same": the two boxes hold the same text (the secret pasted twice);
 *  - "swapped": a box holds the OTHER key that is already saved (the saved secret in the Client ID box, or the saved Client ID in the secret box).
 * Pure: the caller (the Server Action) decrypts the saved keys, this function only compares and returns a word, never a key.
 */
export function keyMix(input: { clientId: unknown; clientSecret: unknown }, saved: { clientId: string; clientSecret: string } | null): KeyMix | null {
  const a = typeof input.clientId === "string" ? input.clientId.trim() : "";
  const b = typeof input.clientSecret === "string" ? input.clientSecret.trim() : "";
  if (!a || !b) return null;
  if (a === b) return "same";
  if (saved && (a === saved.clientSecret.trim() || b === saved.clientId.trim())) return "swapped";
  return null;
}

/** The plain sentence for a `?why=` word on the connect page. Any other word (it comes from the address bar) gives null: never echoed. */
export function keyMixText(why: unknown): string | null {
  if (why === "same") return "The Client ID and the Client Secret you pasted are the same text, so nothing was saved. They are two different keys: copy each one from its own line.";
  if (why === "swapped") return "Nothing was saved: it looks like the Client Secret was pasted in the Client ID box (or the Client ID in the Client Secret box). The Client ID goes in the first box and the Client Secret in the second.";
  return null;
}

/**
 * How the page names a saved Client ID. It is never shown in full, whatever it holds: an old save may have put the Client SECRET in that box
 * (S-169 L3) and the page must not show it back. A long one says how it starts and how long it is; a short one only its length.
 */
export function savedIdHint(clientId: string): string {
  const n = clientId.length;
  return n >= 12 ? `starts ${clientId.slice(0, 4)}, ${n} characters` : `${n} characters`;
}

// ---- the checklist after Connect (design 8c) -------------------------------------------------------------------------------------------

/** What the connect step and the read-only calls would have saved. NOTHING WRITES THIS YET: the X callback (slice B1) is not built. The reader is built to this shape. */
export type XCheckInput = {
  connected: boolean;
  /** connections.status ("active" when the saved login works; anything else = it stopped working, S-151 F9). Left out = active. */
  status?: string | null;
  /** connections.scopes: the words X said it granted, or null when X's answer had no scope field (XA-05). */
  scopes: string | null;
  accountLabel: string | null;
  /** From connections.last_check. */
  lastCheck: { creditsUsd?: number | null; creditsCheckedAt?: string | null; error?: string | null } | null;
};
export type CheckItem = { key: string; state: "ok" | "bad" | "unknown"; text: string; fixStep: number | null };

const has = (scopes: string | null, word: string) => (scopes ?? "").split(/\s+/).includes(word);

/** One line per thing that was (or was not) proven. "unknown" = not checked yet or X did not say: never shown as a pass. */
export function xChecklist(i: XCheckInput): CheckItem[] {
  if (!i.connected) return [{ key: "connected", state: "unknown", text: "Not connected yet, so nothing has been checked.", fixStep: 10 }];
  // S-151 F9: a login that stopped working must not be shown as a pass ("X gave Spectravo a login") on the very page that says it stopped working
  if (i.status !== undefined && i.status !== null && i.status !== "active") {
    return [{ key: "token", state: "bad", text: "The saved login stopped working, so nothing about it can be trusted. Press Reconnect X.", fixStep: 10 }];
  }
  const out: CheckItem[] = [{ key: "token", state: "ok", text: "X gave Spectravo a login.", fixStep: null }];
  if (i.scopes === null) out.push({ key: "write", state: "unknown", text: "X did not say which permissions it gave, so write permission is not proven. The first real post is the test.", fixStep: 7 });
  else if (has(i.scopes, "tweet.write")) out.push({ key: "write", state: "ok", text: "Write permission: X says the login may post.", fixStep: null });
  else out.push({ key: "write", state: "bad", text: "X connected but only with read permission. Set Read and write, then connect again.", fixStep: 7 });
  if (i.scopes === null) out.push({ key: "refresh", state: "unknown", text: "Not shown whether X gave a way to renew the login.", fixStep: null });
  else if (has(i.scopes, "offline.access")) out.push({ key: "refresh", state: "ok", text: "X gave a way to renew the login without asking you again.", fixStep: null });
  else out.push({ key: "refresh", state: "bad", text: "No way to renew the login: it will stop after about 2 hours. Connect again and allow offline access.", fixStep: 7 });
  out.push(i.accountLabel ? { key: "account", state: "ok", text: `Account read: @${i.accountLabel}.`, fixStep: null } : { key: "account", state: "unknown", text: "The account name was not read.", fixStep: null });
  const lc = i.lastCheck;
  if (lc?.error === "client-not-enrolled") out.push({ key: "credits", state: "bad", text: "X says this app is not in Pay-per-use + Production.", fixStep: 4 });
  else if (lc && typeof lc.creditsUsd === "number") {
    const when = lc.creditsCheckedAt ? ` (checked ${lc.creditsCheckedAt})` : "";
    out.push(lc.creditsUsd > 0 ? { key: "credits", state: "ok", text: `X said you had $${lc.creditsUsd.toFixed(2)} of credit left${when}.`, fixStep: null } : { key: "credits", state: "bad", text: `X said your credit is $${lc.creditsUsd.toFixed(2)}. Add credits, then test again.`, fixStep: 3 });
  } else out.push({ key: "credits", state: "unknown", text: "Credit not checked yet. Spectravo only asks X for it when you press a button, because the call may itself cost money.", fixStep: 3 });
  return out;
}

export const CHECKLIST_LAST_LINE = "None of this proves a post will work. The first real post is the final test: schedule one for 5 minutes from now and watch for the live ping.";

// ---- LinkedIn's checklist (design 8c, LinkedIn line) -------------------------------------------------------------------------------------

/** What the LinkedIn connect saved (src/lib/oauth/callback.ts): the words LinkedIn said it granted (or null), the member's name, the end date. */
export type LinkedInCheckInput = {
  connected: boolean;
  /** connections.status; anything but "active" = the saved login stopped working. Left out = active. */
  status?: string | null;
  scopes: string | null;
  accountLabel: string | null;
  hardExpiresAt: Date | null;
  timeZone: string;
};

/**
 * One line per thing that was (or was not) proven. Every line is a fact Spectravo HOLDS (a saved answer), never a guess:
 *  - permission to post: only from the scope words LinkedIn gave. If the answer had no scope words (a0-facts: response bodies were not
 *    recorded, so the field is UNKNOWN) the line is "unknown", never a pass;
 *  - the end date is shown as LinkedIn's answer said it, without a promise that it is 60 days (a0-facts: "~60 days ... from docs, not by this run").
 */
export function linkedinChecklist(i: LinkedInCheckInput): CheckItem[] {
  if (!i.connected) return [{ key: "connected", state: "unknown", text: "Not connected yet, so nothing has been checked.", fixStep: 7 }];
  if (i.status !== undefined && i.status !== null && i.status !== "active") {
    return [{ key: "token", state: "bad", text: "The saved login stopped working, so nothing about it can be trusted. Press Reconnect LinkedIn.", fixStep: 7 }];
  }
  const out: CheckItem[] = [{ key: "token", state: "ok", text: "LinkedIn gave Spectravo a login.", fixStep: null }];
  if (i.scopes === null) out.push({ key: "write", state: "unknown", text: "LinkedIn did not say which permissions it gave, so permission to post is not proven. The first real post is the test.", fixStep: 4 });
  else if (has(i.scopes.replace(/,/g, " "), "w_member_social")) out.push({ key: "write", state: "ok", text: "Permission to post: LinkedIn says the login may post as you.", fixStep: null });
  else out.push({ key: "write", state: "bad", text: "LinkedIn connected, but without permission to post. Add the Share on LinkedIn product, then connect again.", fixStep: 4 });
  out.push(
    !i.accountLabel
      ? { key: "account", state: "unknown", text: "Your name was not read from LinkedIn.", fixStep: null }
      : i.accountLabel === "LinkedIn member"
        ? { key: "account", state: "unknown", text: "LinkedIn did not give your name, so the account is shown as \"LinkedIn member\". Posting is not affected by this.", fixStep: null }
        : { key: "account", state: "ok", text: `Account read: ${i.accountLabel}.`, fixStep: null },
  );
  out.push(
    i.hardExpiresAt
      ? { key: "expiry", state: "ok", text: `LinkedIn said this login ends on ${endDateText(i.hardExpiresAt, i.timeZone)}. Spectravo shows a countdown on the Settings page and warns you 7 days before. Reconnecting is one button.`, fixStep: null }
      : { key: "expiry", state: "unknown", text: "LinkedIn did not say when this login ends, so Spectravo cannot count down to it.", fixStep: null },
  );
  return out;
}

/** Shown on /connect/x while this version of Spectravo cannot connect to X yet (no provider): the steps include buying credits, which would be money spent for nothing (S-151 F10). */
export const notReadyNote = (name: string) =>
  `Do not add a card or buy credits yet: connecting ${name} is not ready in this version of Spectravo. The steps below are only a preview of what is coming.`;
