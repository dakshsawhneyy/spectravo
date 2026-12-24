// The four data files of the report card, loaded in ONE place and checked before anything reads them. The page imports this; so does every test.
// The files are plain JSON on purpose: the offline script writes the ledger, a person writes the other three, and the build reads them all.
import bannedFile from "./banned.json";
import checksFile from "~/data/checks.json";
import incidentsFile from "~/data/incidents.json";
import ledgerFile from "~/data/record-ledger.json";
import tagsFile from "~/data/record-tags.json";
import { compileBanned } from "./banned.mjs";
import { checkRecord } from "./gate.mjs";

export type LedgerLine = {
  ref: string;
  platform: "bluesky" | "linkedin" | "x";
  day: string;
  outcome: string;
  tries: number;
  path: string[];
  everFailed: boolean;
  everMissed: boolean;
  everUnsure: boolean;
  everHeld: boolean;
  lookedNotSeen: boolean;
  maybeLive: boolean;
  unsureEnding: string | null;
  resentBy: string | null;
  doubleCandidate: string | null;
  link: string | null;
  goneFromApp: boolean;
  firstSeen: string;
  lastSeen: string;
};
export type Ledger = { ledgerVersion: 1; asOf: string | null; unsureEvidenceFrom: string | null; missedEvidenceFrom: string | null; lines: LedgerLine[] };
export type Incident = {
  id: string;
  date: string;
  severity: "High" | "Medium" | "Low";
  class: "I1" | "I2" | "I3" | "I4" | "I5";
  cause: "platform" | "spectravo" | "me" | "not found";
  title: string;
  whatHappened: string;
  whatYouWouldHaveSeen: string;
  whatChanged: string;
  status: "open" | "fixed" | "accepted";
  evidence: { label: string; href: string }[];
  refs: string[];
  recordedAsAutomatic?: string;
  outcomeChanges?: { ref: string; from: string; to: string; reason: string }[];
};
export type Checks = { checks: { platform: "bluesky" | "linkedin" | "x"; date: string; method: "by_eye"; windowFrom: string; windowTo: string; n: number; result: "none_found" | "found"; incident: string | null }[] };
export type Tags = { madeWhileTesting: string[]; removedByMe: string[] };
export type RecordData = { ledger: Ledger; incidents: { entries: Incident[] }; tags: Tags; checks: Checks };

export const BANNED = compileBanned(bannedFile);

/** The files as committed. */
export const RECORD_DATA: RecordData = {
  ledger: ledgerFile as unknown as Ledger,
  incidents: incidentsFile as unknown as { entries: Incident[] },
  tags: tagsFile as unknown as Tags,
  checks: checksFile as unknown as Checks,
};

/**
 * Called when the page is built: a ledger that breaks a rule stops `next build` (R1 to R8, R13), so no page is made from numbers that do not hold.
 * (R4 compares with git HEAD and needs git: that one runs in `npm test`, see record-data.test.ts.) Warnings are printed for whoever builds, never shown.
 */
export function assertRecordOk(data: RecordData = RECORD_DATA, now: Date = new Date()): void {
  const { errors, warnings } = checkRecord({ ...data, banned: BANNED, now });
  for (const w of warnings) console.warn(`report card: ${w}`);
  if (errors.length) throw new Error(`the report card's data breaks its own rules, so the page is not built:\n - ${errors.join("\n - ")}`);
}
