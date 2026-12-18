// What the wizard says around the steps, and the two small checks it runs. Pure: no React, no database, no network, so the browser can run
// "Check what I pasted" on the text the person typed without anything leaving the page.
import type { WizardDef, WizardStep } from "./types";

/** "Connect X: 11 steps, about 15 minutes. You only do this once." The minutes are an ESTIMATE until a timed walk replaces them (design 8a). */
export function wizardHeader(def: WizardDef, name: string): string {
  return `Connect ${name}: ${def.steps.length} steps, about ${def.minutes} minutes. You only do this once.`;
}

/** Under every step: where its wording comes from. Never claims more than a person has done. */
export function provenance(step: WizardStep, name: string): string {
  if (step.lastWalked === null) return `From ${name}'s docs, not yet walked: a button may be called something else.`;
  const [y, m, d] = step.lastWalked.split("-").map(Number);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `Last checked on ${d} ${months[m - 1]} ${y}.`;
}

export const WIZARD_FOOTER = "If your screen looks different, the portal changed: tell us (open an issue on the project's GitHub page).";

// ---- "Check what I pasted" -----------------------------------------------------------------------------------------------------------

export type PasteLine = { field: "clientId" | "clientSecret" | "both"; ok: boolean; text: string };
export type PasteResult = { ok: boolean; lines: PasteLine[] };

/** The button's own label says what it does; this sentence sits next to it. */
export const CHECK_PASTED_NOTE = "This only looks at what you typed. It does not ask X: X cannot check keys until you log in.";

/** "an X key", "a LinkedIn key": X is said "ex". */
export const an = (name: string) => (/^[aeiou]/i.test(name) || name === "X" ? "An" : "A");

const SHORT = 10; // "very short" (design 8c). A real key is far longer; the exact shape of X's keys is UNKNOWN, so nothing else about the shape is checked.

function one(name: string, label: string, raw: unknown, field: PasteLine["field"]): PasteLine {
  if (typeof raw !== "string" || raw.trim() === "") return { field, ok: false, text: `${label} is empty. Paste it from X's Keys and tokens page.` };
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
    return [{ key: "token", state: "bad", text: "The saved login stopped working, so nothing about it can be trusted. Press Reconnect X (step 10).", fixStep: 10 }];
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

/** Shown on /connect/x while this version of Spectravo cannot connect to X yet (no provider): the steps include buying credits, which would be money spent for nothing (S-151 F10). */
export const notReadyNote = (name: string) =>
  `Do not add a card or buy credits yet: connecting ${name} is not ready in this version of Spectravo. The steps below are only a preview of what is coming.`;
