// S-302 F1: the ledger's "only grows" rule (R4) has to hold AFTER a change is committed, not only while it is a loose edit. These tests make a scratch git
// repository (never this one), commit honest and dishonest ledgers into it, and run the same check the build, `npm run check:record` and CI run.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkRecordDir, requireHistoryFromEnv } from "./lib/record-check.mjs";
import { ledgerHistory } from "./lib/record-files.mjs";
import { ledgerToText, validateLedger } from "../src/lib/record/ledger-schema.mjs";
import { ledgerLine as L, ledgerOf } from "../src/lib/record/fixtures";

const realWebsite = path.resolve(import.meta.dirname, "..");
const roots: string[] = [];
afterAll(() => { for (const d of roots) fs.rmSync(d, { recursive: true, force: true }); });

const ENTRY = (refs: string[], over: Record<string, unknown> = {}) => ({
  id: "refused-once",
  date: "2026-12-10",
  severity: "Medium",
  class: "I3",
  cause: "platform",
  title: "A post was refused",
  whatHappened: "The platform refused it.",
  whatYouWouldHaveSeen: "A failed try on the post page.",
  whatChanged: "Nothing.",
  status: "accepted",
  evidence: [{ label: "the note", href: "https://github.com/dakshsawhneyy/spectravo/commit/abcdef1" }],
  refs,
  ...over,
});

const A = L({ ref: "aaaaaaaaaaaa", day: "2026-12-01" });
const B = L({ ref: "bbbbbbbbbbbb", day: "2026-12-02", outcome: "not_posted_platform_said_so", everFailed: true, tries: 1, path: ["refused"] });
const C = L({ ref: "cccccccccccc", day: "2026-12-03" });
const T1 = "2026-12-10T10:00:00.000Z";
const T2 = "2026-12-17T10:00:00.000Z";
const T3 = "2026-12-24T10:00:00.000Z";
const ledgerAt = (lines: any[], asOf: string) => ledgerOf(lines, { asOf });

/** A scratch repository shaped like this one: website/src/data/*.json and website/src/lib/record/banned.json. */
function scratch() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "s307-history-"));
  roots.push(root);
  const site = path.join(root, "website");
  const data = path.join(site, "src", "data");
  fs.mkdirSync(data, { recursive: true });
  fs.mkdirSync(path.join(site, "src", "lib", "record"), { recursive: true });
  fs.copyFileSync(path.join(realWebsite, "src", "lib", "record", "banned.json"), path.join(site, "src", "lib", "record", "banned.json"));
  for (const f of ["record-tags.json", "checks.json"]) fs.copyFileSync(path.join(realWebsite, "src", "data", f), path.join(data, f));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q", "-b", "main");
  const write = (ledger: unknown, incidents: unknown = { entries: [] }) => {
    fs.writeFileSync(path.join(data, "record-ledger.json"), ledgerToText(ledger as never));
    fs.writeFileSync(path.join(data, "incidents.json"), JSON.stringify(incidents, null, 2) + "\n");
  };
  const commit = (message: string) => { git("add", "-A"); git("commit", "-q", "-m", message); };
  const check = (opts: Record<string, unknown> = {}) => checkRecordDir(site, { now: new Date("2026-12-25T00:00:00Z"), requireHistory: false, ...opts }) as { errors: string[]; warnings: string[]; notes: string[] };
  return { root, site, data, git, write, commit, check };
}

/** Three honest commits: the first export, a second that adds a line, a third that adds another. */
function honest() {
  const s = scratch();
  const inc = { entries: [ENTRY([B.ref])] };
  s.write(ledgerAt([A, B], T1), inc);
  s.commit("first export");
  s.write(ledgerAt([A, B, C], T2), inc);
  s.commit("second export");
  return { ...s, inc };
}

describe("F1: R4 walks the ledger's own history, so it holds after a commit", () => {
  it("honest growth over several commits passes, and says it walked the history", () => {
    const s = honest();
    s.write(ledgerAt([A, B, C, L({ ref: "dddddddddddd", day: "2026-12-04" })], T3), s.inc);
    s.commit("third export");
    const r = s.check();
    expect(r.errors).toEqual([]);
    expect(r.notes.join("\n")).toMatch(/R4 compared along the ledger's history: 3 commits/);
  });

  it("T1: deleting a post's line is caught after it is COMMITTED (the old check compared the file with HEAD, which is the edit itself)", () => {
    const s = honest();
    s.write(ledgerAt([A, C], T3), { entries: [] }); // the refused post and its incident entry both gone
    s.commit("tidy");
    const r = s.check();
    expect(r.errors.join("\n")).toMatch(/R4: post bbbbbbbbbbbb is in .* and gone from the ledger/);
  });

  it("T2: a flag cleared on a committed line (a double-post candidate made to look clean) is caught", () => {
    const s = scratch();
    const d = L({ ref: "dddddddddddd", tries: 2, path: ["maybe_live", "ok"], everFailed: true, maybeLive: true, doubleCandidate: "linkedin_422_then_resend", resentBy: "me" });
    const inc = { entries: [ENTRY([d.ref], { severity: "High", class: "I2" })] };
    s.write(ledgerAt([d], T1), inc);
    s.commit("first export");
    s.write(ledgerAt([{ ...d, everFailed: false, maybeLive: false, doubleCandidate: null, path: ["ok"], tries: 1 }], T2), inc);
    s.commit("clean it up");
    const r = s.check();
    expect(r.errors.join("\n")).toMatch(/R4: post dddddddddddd: everFailed was true and is now false/);
    expect(r.errors.join("\n")).toMatch(/doubleCandidate was set and was changed/);
  });

  it("T3: rolling the ledger back to an older commit is caught", () => {
    const s = honest();
    const first = s.git("log", "--format=%H", "--reverse", "--", "website/src/data/record-ledger.json").trim().split("\n")[0];
    s.git("checkout", first, "--", "website/src/data/record-ledger.json");
    s.commit("revert the ledger");
    const r = s.check();
    expect(r.errors.join("\n")).toMatch(/R4: asOf went back in time/);
    expect(r.errors.join("\n")).toMatch(/R4: the ledger has 2 lines/);
  });

  it("T4: a committed refusal turned into 'sent' with no written reason is caught; with a typed reason it passes", () => {
    const s = honest();
    s.write(ledgerAt([A, { ...B, outcome: "sent", path: ["ok"] }, C], T3), s.inc);
    s.commit("it was fine");
    expect(s.check().errors.join("\n")).toMatch(/R4: post bbbbbbbbbbbb: outcome changed from not_posted_platform_said_so to sent with no typed reason/);
    const reason = { entries: [ENTRY([B.ref], { outcomeChanges: [{ ref: B.ref, from: "not_posted_platform_said_so", to: "sent", reason: "I pressed Post it now and it went out" }] })] };
    s.write(ledgerAt([A, { ...B, outcome: "sent", path: ["ok"] }, C], T3), reason);
    s.commit("write down why");
    expect(s.check().errors.filter((e) => e.startsWith("R4"))).toEqual([]);
  });

  it("two commits in a row cannot hide a step: the first dishonest commit is still compared with its parent", () => {
    const s = honest();
    s.write(ledgerAt([A, C], T3), { entries: [] });
    s.commit("tamper");
    s.write(ledgerAt([A, C, L({ ref: "eeeeeeeeeeee", day: "2026-12-05" })], T3), { entries: [] });
    s.commit("a harmless commit on top");
    expect(s.check().errors.join("\n")).toMatch(/R4: post bbbbbbbbbbbb is in .* and gone/);
  });

  it("a loose (uncommitted) edit is compared with the newest commit, as before", () => {
    const s = honest();
    s.write(ledgerAt([A, C], T3), { entries: [] });
    expect(s.check().errors.join("\n")).toMatch(/R4: post bbbbbbbbbbbb is in .* and gone/);
  });

  it("names the commits it compared, so the person can find the edit", () => {
    const s = honest();
    s.write(ledgerAt([A, C], T3), { entries: [] });
    s.commit("tamper");
    const sha = s.git("rev-parse", "--short=7", "HEAD").trim();
    expect(s.check().errors.join("\n")).toContain(sha);
  });

  it("works on a merge: the walk follows the first parent, so a branch's own commits do not look like a rollback", () => {
    const s = honest();
    s.git("checkout", "-q", "-b", "feature");
    s.write(ledgerAt([A, B, C, L({ ref: "ffffffffffff", day: "2026-12-06" })], T3), s.inc);
    s.commit("feature export");
    s.git("checkout", "-q", "main");
    s.git("merge", "-q", "--no-ff", "feature", "-m", "merge feature");
    const r = s.check();
    expect(r.errors).toEqual([]);
  });

  it("a ledger that was deleted in some commit is reported, not skipped", () => {
    const s = honest();
    fs.rmSync(path.join(s.data, "record-ledger.json"));
    s.commit("oops");
    s.write(ledgerAt([A, B, C], T3), s.inc);
    s.commit("put it back");
    expect(s.check().errors.join("\n")).toMatch(/is missing or not valid JSON/);
  });
});

// S-309 N1: R4 compares every historical step on the R4 fields only. A version that was valid when it was committed must never become a version that
// "cannot be compared" because the schema got stricter later: a commit cannot be changed, so such a deploy would stay red until history was rewritten.
describe("N1: a ledger version valid under an older rule still compares after the schema tightens", { timeout: 60_000 }, () => {
  // The pre-S-307 writer produced exactly this: "still not sure" next to the outcome "sent". The current schema refuses it (S-302 F2).
  const oldX = L({ ref: "99999999999a", day: "2026-12-02", outcome: "sent", everUnsure: true, unsureEnding: "still_unsure", tries: 2, path: ["unsure", "ok"] });
  const fixedX = { ...oldX, unsureEnding: "found_live" };
  const incFor = (x: { ref: string }) => ({ entries: [ENTRY([x.ref])] });

  it("is invalid under the CURRENT schema (so this test is really about an older rule)", () => {
    expect(validateLedger(ledgerAt([A, oldX], T1)).join()).toMatch(/still_unsure only goes with/);
  });

  it("the version committed under the old rule, then the hand-fixed one: check:record passes (it said 'is not valid, so it cannot be compared' before)", () => {
    const s = scratch();
    s.write(ledgerAt([A, oldX], T1), incFor(oldX));
    s.commit("first export, written by the older code");
    s.write(ledgerAt([A, fixedX], T2), incFor(oldX));
    s.commit("hand-fixed to the current rule");
    const r = s.check();
    expect(r.errors).toEqual([]);
    expect(r.notes.join("\
")).toMatch(/2 commits/);
  });

  it("an older version without fields the schema added later (here `goneFromApp`, `lastSeen`, a flag) still compares", () => {
    const s = scratch();
    const strip = (l: Record<string, unknown>) => Object.fromEntries(Object.entries(l).filter(([k]) => !["goneFromApp", "lastSeen", "lookedNotSeen"].includes(k)));
    s.write(ledgerAt([A, B], T1), { entries: [ENTRY([B.ref])] });
    // rewrite the first commit with the stripped lines (written by hand: the writer would refuse to write an invalid ledger)
    const old = ledgerAt([A, B], T1);
    fs.writeFileSync(path.join(s.data, "record-ledger.json"), JSON.stringify({ ...old, lines: old.lines.map(strip) }, null, 2) + "\
");
    s.commit("first export, older field list");
    s.write(ledgerAt([A, B, C], T2), { entries: [ENTRY([B.ref])] });
    s.commit("second export");
    expect(s.check().errors).toEqual([]);
  });

  it("it still catches a dishonest step between two versions that the current schema would refuse", () => {
    const s = scratch();
    s.write(ledgerAt([A, oldX], T1), incFor(oldX));
    s.commit("first export, older code");
    s.write(ledgerAt([A], T2), { entries: [] }); // the unsure post's line deleted
    s.commit("tidy");
    expect(s.check().errors.join("\
")).toMatch(/R4: post 99999999999a is in .* and gone from the ledger/);
  });

  it("a flag cleared on a line of an older, otherwise-invalid version is still caught", () => {
    const s = scratch();
    const f = L({ ref: "dddddddddddd", outcome: "sent", everUnsure: true, unsureEnding: "still_unsure", everFailed: true });
    s.write(ledgerAt([f], T1), { entries: [ENTRY([f.ref])] });
    s.commit("first export, older code");
    s.write(ledgerAt([{ ...f, unsureEnding: "found_live", everFailed: false }], T2), { entries: [ENTRY([f.ref])] });
    s.commit("cleaned up");
    expect(s.check().errors.join("\
")).toMatch(/R4: post dddddddddddd: everFailed was true and is now false/);
  });

  it("[S-311 N1-test] the attempt record cannot shrink through an in-between version that is not a whole number: tries 2, then \"many\", then 0 is refused (exit 1)", () => {
    const D = L({ ref: "dddddddddddd", day: "2026-12-02", outcome: "sent", tries: 2, path: ["ok", "ok"] });
    const s = scratch();
    s.write(ledgerAt([A, D], T1));
    s.commit("first export: tries 2");
    // the in-between commit is written by hand: the recorder would refuse to write `tries: "many"`
    const mid = ledgerAt([A, D], T2);
    fs.writeFileSync(path.join(s.data, "record-ledger.json"), JSON.stringify({ ...mid, lines: mid.lines.map((l: { ref: string }) => (l.ref === D.ref ? { ...l, tries: "many" } : l)) }, null, 2) + "\n");
    s.commit("hand edit: tries is not a number");
    s.write(ledgerAt([A, { ...D, tries: 0 }], T3));
    s.commit("tries 0 (valid on its own, on the disk)");
    expect(validateLedger(ledgerAt([A, { ...D, tries: 0 }], T3))).toEqual([]);
    const r = s.check();
    expect(r.errors.length, "check:record exits 1 when there is any error").toBeGreaterThan(0);
    expect(r.errors.join("\n")).toMatch(/R4: .* cannot be compared/);
    expect(r.errors.join("\n")).toMatch(/tries is not a whole number/);
    // S-312 A5c: a number written as TEXT is not a whole number either. JavaScript compares "9" < "10" as text,
    // so 10 -> "10" -> "9" -> 9 would shrink the attempt record from 10 to 9 without one error if "10" were read as 10.
    const t = scratch();
    const E = L({ ref: "eeeeeeeeeeee", day: "2026-12-03", outcome: "sent", tries: 10, path: Array(10).fill("ok") });
    t.write(ledgerAt([A, E], T1));
    t.commit("first export: tries 10");
    for (const [i, [v, at]] of ([["10", T2], ["9", "2026-12-20T10:00:00.000Z"]] as const).entries()) {
      const m = ledgerAt([A, E], at);
      fs.writeFileSync(path.join(t.data, "record-ledger.json"), JSON.stringify({ ...m, lines: m.lines.map((l: { ref: string }) => (l.ref === E.ref ? { ...l, tries: v } : l)) }, null, 2) + "\n");
      t.commit(`hand edit ${i + 1}: tries is the text "${v}"`);
    }
    t.write(ledgerAt([A, { ...E, tries: 9 }], T3));
    t.commit("tries 9 (a number again)");
    const rt = t.check();
    expect(rt.errors.length, "check:record exits 1 when there is any error").toBeGreaterThan(0);
    expect(rt.errors.join("\n")).toMatch(/R4: .* cannot be compared/);
    expect(rt.errors.join("\n")).toMatch(/tries is not a whole number/);
    // and the honest chain with the same shape (2, 2, 2) passes
    const ok = scratch();
    for (const [i, t] of [T1, T2, T3].entries()) { ok.write(ledgerAt([A, D], t)); ok.commit(`export ${i + 1}`); }
    expect(ok.check().errors).toEqual([]);
  });

  it("a version that has no R4 data at all (lines is not a list) is still reported: nothing can be compared with it", () => {
    const s = scratch();
    fs.writeFileSync(path.join(s.data, "record-ledger.json"), JSON.stringify({ ledgerVersion: 1, asOf: T1, unsureEvidenceFrom: null, missedEvidenceFrom: null, lines: "none" }) + "\
");
    fs.writeFileSync(path.join(s.data, "incidents.json"), JSON.stringify({ entries: [] }) + "\
");
    s.commit("garbage");
    s.write(ledgerAt([A], T2));
    s.commit("fine again");
    expect(s.check().errors.join("\
")).toMatch(/R4: .* cannot be compared/);
  });
});

describe("N2: the history requirement is safe by default", () => {
  const NOW = new Date("2026-12-25T00:00:00Z");
  /** A shallow clone of a scratch repo, with the check scripts copied in so the real command can run there. */
  function shallowSite() {
    const s = honest();
    const clone = fs.mkdtempSync(path.join(os.tmpdir(), "s309-shallow-"));
    roots.push(clone);
    const url = "file://" + fs.realpathSync.native(s.root).split(path.sep).join("/");
    execFileSync("git", ["clone", "-q", "--depth", "1", url, clone], { stdio: "ignore" });
    const site = path.join(clone, "website");
    fs.cpSync(path.join(realWebsite, "scripts", "lib"), path.join(site, "scripts", "lib"), { recursive: true });
    fs.copyFileSync(path.join(realWebsite, "scripts", "check-record.mjs"), path.join(site, "scripts", "check-record.mjs"));
    for (const f of fs.readdirSync(path.join(realWebsite, "src", "lib", "record"))) if (/\.(mjs|json)$/.test(f)) fs.copyFileSync(path.join(realWebsite, "src", "lib", "record", f), path.join(site, "src", "lib", "record", f));
    return site;
  }
  const withEnv = <T,>(env: Record<string, string | undefined>, run: () => T): T => {
    const was: Record<string, string | undefined> = {};
    for (const k of Object.keys(env)) { was[k] = process.env[k]; if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; }
    try { return run(); } finally { for (const k of Object.keys(was)) { if (was[k] === undefined) delete process.env[k]; else process.env[k] = was[k]; } }
  };
  const cli = (site: string, env: Record<string, string>) => {
    const clean = { ...process.env } as Record<string, string | undefined>;
    delete clean.CI; delete clean.RECORD_HISTORY_OPTIONAL;
    const r = spawnSync(process.execPath, [path.join(site, "scripts", "check-record.mjs")], { cwd: site, env: { ...clean, ...env } as NodeJS.ProcessEnv, encoding: "utf8" });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };

  it("with NO option, a shallow clone is an error, whether or not the CI variable is set (the old default was `Boolean(process.env.CI)`)", () => {
    const site = shallowSite();
    for (const ci of [undefined, "true", ""]) {
      const r = withEnv({ CI: ci, RECORD_HISTORY_OPTIONAL: undefined }, () => checkRecordDir(site, { now: NOW }) as { errors: string[] });
      expect(r.errors.join("\n"), `CI=${ci}`).toMatch(/R4: .*shallow/);
    }
  });
  it("with NO option, a folder outside git is an error too", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "s309-nogit-"));
    roots.push(dir);
    fs.cpSync(path.join(realWebsite, "src"), path.join(dir, "website", "src"), { recursive: true, filter: (p) => !p.includes("node_modules") });
    const inside = (() => { try { execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, stdio: "ignore" }); return true; } catch { return false; } })();
    if (inside) return;
    const r = withEnv({ CI: undefined }, () => checkRecordDir(path.join(dir, "website"), { now: NOW }) as { errors: string[] });
    expect(r.errors.join("\n")).toMatch(/R4: .*not inside a git repository/);
  });
  it("requireHistoryFromEnv: required unless a person on their own computer says otherwise; CI can never opt out", () => {
    expect(requireHistoryFromEnv({})).toBe(true);
    expect(requireHistoryFromEnv({ RECORD_HISTORY_OPTIONAL: "1" })).toBe(false);
    expect(requireHistoryFromEnv({ RECORD_HISTORY_OPTIONAL: "yes" })).toBe(true);
    expect(requireHistoryFromEnv({ RECORD_HISTORY_OPTIONAL: "1", CI: "true" })).toBe(true);
    expect(requireHistoryFromEnv({ RECORD_HISTORY_OPTIONAL: "1", CI: "1" })).toBe(true);
  });
  it("the real command check-record.mjs: a shallow clone exits 1 by default; the opt-out is a warning on a person's computer, and is ignored in CI", () => {
    const site = shallowSite();
    const plain = cli(site, {});
    expect(plain.code).toBe(1);
    expect(plain.out).toMatch(/shallow/);
    expect(plain.out).toMatch(/fetch-depth: 0/);
    const optOut = cli(site, { RECORD_HISTORY_OPTIONAL: "1" });
    expect(optOut.code).toBe(0);
    expect(optOut.out).toMatch(/warning: .*shallow/);
    expect(cli(site, { RECORD_HISTORY_OPTIONAL: "1", CI: "true" }).code).toBe(1);
  });
});

describe("F1: where the history cannot be read", () => {
  it("a shallow clone cannot be walked: with requireHistory (CI) it is an error, otherwise a warning", () => {
    const s = honest();
    const clone = fs.mkdtempSync(path.join(os.tmpdir(), "s307-shallow-"));
    roots.push(clone);
    const url = "file://" + fs.realpathSync.native(s.root).split(path.sep).join("/");
    execFileSync("git", ["clone", "-q", "--depth", "1", url, clone], { stdio: "ignore" });
    const site = path.join(clone, "website");
    const strict = checkRecordDir(site, { now: new Date("2026-12-25T00:00:00Z"), requireHistory: true }) as { errors: string[]; warnings: string[] };
    expect(strict.errors.join("\n")).toMatch(/R4: .*shallow/);
    expect(strict.errors.join("\n")).toMatch(/fetch-depth: 0/);
    const loose = checkRecordDir(site, { now: new Date("2026-12-25T00:00:00Z"), requireHistory: false }) as { errors: string[]; warnings: string[] };
    expect(loose.errors).toEqual([]);
    expect(loose.warnings.join("\n")).toMatch(/shallow/);
  });

  it("outside a git repository: an error with requireHistory, a note without", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "s307-nogit-"));
    roots.push(dir);
    fs.cpSync(path.join(realWebsite, "src"), path.join(dir, "website", "src"), { recursive: true, filter: (p) => !p.includes("node_modules") });
    const site = path.join(dir, "website");
    // a temp folder under os.tmpdir() is outside every repository; make sure of it
    const inside = (() => { try { execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, stdio: "ignore" }); return true; } catch { return false; } })();
    if (inside) return;
    const strict = checkRecordDir(site, { now: new Date("2026-12-25T00:00:00Z"), requireHistory: true }) as { errors: string[] };
    expect(strict.errors.join("\n")).toMatch(/R4: .*not inside a git repository/);
    const loose = checkRecordDir(site, { now: new Date("2026-12-25T00:00:00Z"), requireHistory: false }) as { errors: string[]; notes: string[] };
    expect(loose.errors).toEqual([]);
  });

  it("ledgerHistory lists the commits that touched the ledger, oldest first", () => {
    const s = honest();
    const h = ledgerHistory(s.data) as { available: boolean; versions: { sha: string; ledger: any }[]; problems: string[] };
    expect(h.available).toBe(true);
    expect(h.versions.map((v) => v.ledger.lines.length)).toEqual([2, 3]);
    expect(h.problems).toEqual([]);
  });
});

// S-309 N2: the three steps of the gate are pinned in the workflows by the workflow linter (root: src/repo-safety/workflows.test.ts, `lintWebsiteGate`, which reads the
// parsed YAML). Here, the part that lives in this folder: `npm run build` runs the same three commands in ONE line, with no `prebuild`/`postbuild` hook to be skipped.
describe("N2: the checks are not npm lifecycle hooks", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(realWebsite, "package.json"), "utf8")) as { scripts: Record<string, string> };
  it("`build` is check:record, next build, check:export in one command line; there are no prebuild/postbuild scripts", () => {
    expect(pkg.scripts.build).toBe("node scripts/check-record.mjs && next build && node scripts/check-export.mjs");
    expect(pkg.scripts.prebuild).toBeUndefined();
    expect(pkg.scripts.postbuild).toBeUndefined();
    expect(pkg.scripts["check:record"]).toBe("node scripts/check-record.mjs");
    expect(pkg.scripts["check:export"]).toBe("node scripts/check-export.mjs");
  });
});

describe("F1: a merge of two branches that both added lines is not a rollback", () => {
  it("the walk follows the first parent: the other branch's own commits are one step (the merge), not a step back", () => {
    const s = honest();
    const early = L({ ref: "000000000001", day: "2026-11-28" });
    const late = L({ ref: "ffffffffff01", day: "2026-12-20" });
    s.git("checkout", "-q", "-b", "feature");
    s.write(ledgerAt([early, A, B, C], T3), s.inc);
    s.commit("feature adds an early line");
    s.git("checkout", "-q", "main");
    s.write(ledgerAt([A, B, C, late], T3), s.inc);
    s.commit("main adds a late line");
    s.git("merge", "-q", "--no-edit", "feature");
    const merged = JSON.parse(fs.readFileSync(path.join(s.data, "record-ledger.json"), "utf8"));
    expect(merged.lines.length).toBe(5);
    expect(s.check().errors).toEqual([]);
  });
});

// S-313 N4: R4 used to compare only neighbouring versions, so refused -> cancelled -> sent (two commits, no written reason) passed, and the page says R4 refuses
// "a failure turned into a success without a written reason". R4 now carries "was this post ever refused / not seen / missed" along the WHOLE walk.
describe("N4: a failure cannot become a success through an in-between outcome", { timeout: 60_000 }, () => {
  const R4 = (s: { check: () => { errors: string[] } }) => s.check().errors.filter((e) => e.startsWith("R4"));
  const sentB = { ...B, outcome: "sent", path: ["ok"] };
  const reasonFor = (from: string) => ({ entries: [ENTRY([B.ref], { outcomeChanges: [{ ref: B.ref, from, to: "sent", reason: "I pressed Post it now and it went out" }] })] });

  it("H4f: refused, then cancelled in one commit, then sent in the next, with no written reason, is refused (it passed before)", () => {
    const s = honest();
    s.write(ledgerAt([A, { ...B, outcome: "cancelled" }, C], T3), s.inc);
    s.commit("cancel it");
    expect(R4(s)).toEqual([]); // the first step alone is allowed: a refused post may be cancelled
    s.write(ledgerAt([A, sentB, C], "2026-12-26T10:00:00.000Z"), s.inc);
    s.commit("send it");
    const errs = R4(s);
    expect(errs.join("\n")).toMatch(/R4: post bbbbbbbbbbbb: outcome went from not_posted_platform_said_so to sent, through cancelled, with no typed reason in an incident entry/);
    expect(errs).toHaveLength(1);
  });

  it("H4e: the in-between outcome may be one no closed list knows (zzz): still refused", () => {
    const s = honest();
    s.write(ledgerAt([A, { ...B, outcome: "zzz" }, C], T3), s.inc);
    s.commit("something odd");
    s.write(ledgerAt([A, sentB, C], "2026-12-26T10:00:00.000Z"), s.inc);
    s.commit("send it");
    expect(R4(s).join("\n")).toMatch(/R4: post bbbbbbbbbbbb: outcome went from not_posted_platform_said_so to sent, through zzz, with no typed reason/);
  });

  it("several in-between commits do not hide it, and it is reported once", () => {
    const s = honest();
    for (const [i, o] of ["cancelled", "waiting", "cancelled"].entries()) {
      s.write(ledgerAt([A, { ...B, outcome: o }, C], `2026-12-2${4 + i}T10:00:00.000Z`), s.inc);
      s.commit(`step ${i}`);
    }
    s.write(ledgerAt([A, sentB, C], "2026-12-28T10:00:00.000Z"), s.inc);
    s.commit("send it");
    const errs = R4(s);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/not_posted_platform_said_so to sent, through cancelled/);
  });

  it("the written-reason route stays: a typed row from the original failure to sent lets the chain pass", () => {
    const s = honest();
    s.write(ledgerAt([A, { ...B, outcome: "cancelled" }, C], T3), s.inc);
    s.commit("cancel it");
    s.write(ledgerAt([A, sentB, C], "2026-12-26T10:00:00.000Z"), reasonFor("not_posted_platform_said_so"));
    s.commit("send it, and say why");
    expect(R4(s)).toEqual([]);
  });

  it("a typed row for a different pair does not open the chain (from must be the failure the post had)", () => {
    const s = honest();
    s.write(ledgerAt([A, { ...B, outcome: "cancelled" }, C], T3), s.inc);
    s.commit("cancel it");
    s.write(ledgerAt([A, sentB, C], "2026-12-26T10:00:00.000Z"), reasonFor("cancelled"));
    s.commit("send it");
    expect(R4(s).join("\n")).toMatch(/through cancelled, with no typed reason/);
  });

  it("the direct one-commit step (H4g) is still reported exactly once, with the old wording", () => {
    const s = honest();
    s.write(ledgerAt([A, sentB, C], T3), s.inc);
    s.commit("it was fine");
    const errs = R4(s);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/outcome changed from not_posted_platform_said_so to sent with no typed reason/);
  });

  it("a post that never failed may go waiting -> cancelled -> sent without a reason (no false alarm)", () => {
    const s = scratch();
    const W = { ...C, outcome: "waiting", everFailed: false, tries: 0, path: [] as string[] };
    s.write(ledgerAt([A, W], T1));
    s.commit("first");
    s.write(ledgerAt([A, { ...W, outcome: "cancelled" }], T2));
    s.commit("cancelled");
    s.write(ledgerAt([A, { ...W, outcome: "sent", tries: 1, path: ["ok"] }], T3));
    s.commit("sent");
    expect(R4(s)).toEqual([]);
  });

  it("sent -> cancelled after a failure that was written up still needs its own row (the old rule, kept)", () => {
    const s = honest();
    s.write(ledgerAt([A, sentB, C], T3), reasonFor("not_posted_platform_said_so"));
    s.commit("sent, with a reason");
    s.write(ledgerAt([A, { ...sentB, outcome: "cancelled" }, C], "2026-12-26T10:00:00.000Z"), reasonFor("not_posted_platform_said_so"));
    s.commit("cancelled");
    // sent -> cancelled leaves a good outcome: that step needs its own row, as it always did
    expect(R4(s).join("\n")).toMatch(/outcome changed from sent to cancelled with no typed reason/);
  });

  it("N1 still holds: an in-between version the current schema refuses is compared on the R4 fields, and the chain is still seen", () => {
    const s = scratch();
    const oldB = { ...B, everUnsure: true, unsureEnding: "still_unsure", outcome: "not_posted_platform_said_so" };
    s.write(ledgerAt([A, oldB], T1), { entries: [ENTRY([B.ref])] });
    s.commit("first export, older code");
    s.write(ledgerAt([A, { ...oldB, outcome: "cancelled" }], T2), { entries: [ENTRY([B.ref])] });
    s.commit("cancelled");
    s.write(ledgerAt([A, { ...oldB, outcome: "sent", unsureEnding: "found_live", path: ["ok"] }], T3), { entries: [ENTRY([B.ref])] });
    s.commit("sent");
    expect(R4(s).join("\n")).toMatch(/through cancelled, with no typed reason/);
    expect(s.check().errors.join("\n")).not.toMatch(/cannot be compared/);
  });
});

// S-318 N5: R4 used to read the first-parent line only, so a failure recorded only on a merged side branch (or pushed off the first-parent line by a "foxtrot"
// merge) never reached the failure memory, and the post could go to "sent" with no written reason. The failure memory now reads every version that reached HEAD;
// the neighbour comparison still follows the first parent, so a branch's own commits are not a rollback. Real scratch repositories, real merges.
describe("N5: a failure recorded on a merged branch, or off the first-parent line, still counts", { timeout: 90_000 }, () => {
  const R4 = (s: { check: () => { errors: string[] } }) => s.check().errors.filter((e) => e.startsWith("R4"));
  const XREF = "eeeeeeeeeeee";
  const X = L({ ref: XREF, day: "2026-12-04", outcome: "not_posted_platform_said_so", everFailed: true, tries: 1, path: ["refused"] });
  const XW = { ...X, outcome: "waiting", everFailed: false, tries: 0, path: [] as string[] };
  const xAs = (outcome: string) => ({ ...X, outcome, ...(outcome === "sent" ? { path: ["ok"] } : {}) });
  const SENT_ASOF = "2026-12-26T10:00:00.000Z";
  const inc = { entries: [ENTRY([B.ref, XREF])] };
  const incWithReason = (from: string) => ({ entries: [ENTRY([B.ref, XREF], { outcomeChanges: [{ ref: XREF, from, to: "sent", reason: "I pressed Post it now and it went out" }] })] });
  const base = () => honest();
  /** one ledger commit on the current branch */
  const put = (s: ReturnType<typeof scratch>, lines: any[], message: string, asOf = T3, incidents: unknown = inc) => { s.write(ledgerAt(lines, asOf), incidents); s.commit(message); };
  const ABC = [A, B, C];

  it("P7c: refused, then cancelled on a side branch merged with --no-ff, then sent on main with no reason, is refused (it passed before)", () => {
    const s = base();
    s.git("checkout", "-q", "-b", "side");
    put(s, [...ABC, xAs("not_posted_platform_said_so")], "side: refused");
    put(s, [...ABC, xAs("cancelled")], "side: cancelled");
    s.git("checkout", "-q", "main");
    s.git("merge", "-q", "--no-ff", "side", "-m", "merge side");
    expect(R4(s)).toEqual([]); // so far nothing has been turned into a success
    put(s, [...ABC, xAs("sent")], "send it", SENT_ASOF);
    const errs = R4(s);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/R4: post eeeeeeeeeeee: outcome went from not_posted_platform_said_so to sent, through cancelled, with no typed reason in an incident entry/);
  });

  it("P7c': the written-reason route still opens it, and only for the right pair", () => {
    const s = base();
    s.git("checkout", "-q", "-b", "side");
    put(s, [...ABC, xAs("not_posted_platform_said_so")], "side: refused");
    put(s, [...ABC, xAs("cancelled")], "side: cancelled");
    s.git("checkout", "-q", "main");
    s.git("merge", "-q", "--no-ff", "side", "-m", "merge side");
    put(s, [...ABC, xAs("sent")], "send it, and say why", SENT_ASOF, incWithReason("cancelled"));
    expect(R4(s).join("\n")).toMatch(/through cancelled, with no typed reason/);
    put(s, [...ABC, xAs("sent")], "say why, rightly", SENT_ASOF, incWithReason("not_posted_platform_said_so"));
    expect(R4(s)).toEqual([]);
  });

  it("P7e (foxtrot): refused and cancelled on main, then main is fast-forwarded to a merge made on another branch, then sent: refused (it passed before)", () => {
    const s = base();
    s.git("checkout", "-q", "-b", "other");
    fs.writeFileSync(path.join(s.root, "note.txt"), "an unrelated commit\n");
    s.commit("other: a note, the ledger is untouched");
    s.git("checkout", "-q", "main");
    put(s, [...ABC, xAs("not_posted_platform_said_so")], "main: refused");
    put(s, [...ABC, xAs("cancelled")], "main: cancelled");
    s.git("checkout", "-q", "other");
    s.git("merge", "-q", "--no-edit", "main"); // the merge's FIRST parent is `other`: main's own two commits are now off the first-parent line
    s.git("checkout", "-q", "main");
    s.git("merge", "-q", "--ff-only", "other");
    const firstParent = s.git("log", "--first-parent", "--format=%s", "--", "website/src/data/record-ledger.json").trim().split("\n");
    expect(firstParent.some((m) => m.includes("main: refused"))).toBe(false); // the shape this test is about: the refusal is NOT on the first-parent line
    expect(R4(s)).toEqual([]);
    put(s, [...ABC, xAs("sent")], "send it", SENT_ASOF);
    const errs = R4(s);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/outcome went from not_posted_platform_said_so to sent, through cancelled, with no typed reason/);
  });

  it("P7f: the one-step version: refused -> sent in two commits inside a side branch, merged with --no-ff, is refused, once (it passed on main before)", () => {
    const s = base();
    s.git("checkout", "-q", "-b", "side");
    put(s, [...ABC, xAs("not_posted_platform_said_so")], "side: refused");
    put(s, [...ABC, xAs("sent")], "side: sent");
    s.git("checkout", "-q", "main");
    s.git("merge", "-q", "--no-ff", "side", "-m", "merge side");
    const errs = R4(s);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/R4: post eeeeeeeeeeee: outcome went from not_posted_platform_said_so to sent, through a merged branch, with no typed reason in an incident entry/);
    put(s, [...ABC, xAs("sent")], "a later, harmless commit", SENT_ASOF);
    expect(R4(s)).toHaveLength(1); // still one, not one per later commit
  });

  it("P7g: the honest shape: a refusal on a side branch, merged, then sent on main with a typed row, is green", () => {
    const s = base();
    s.git("checkout", "-q", "-b", "side");
    put(s, [...ABC, xAs("not_posted_platform_said_so")], "side: refused");
    s.git("checkout", "-q", "main");
    s.git("merge", "-q", "--no-ff", "side", "-m", "merge side");
    put(s, [...ABC, xAs("sent")], "send it, and say why", SENT_ASOF, incWithReason("not_posted_platform_said_so"));
    expect(R4(s)).toEqual([]);
  });

  it("P7d: refused on the side branch and sent on main right after the merge is still refused, once, with the old wording (no double report)", () => {
    const s = base();
    s.git("checkout", "-q", "-b", "side");
    put(s, [...ABC, xAs("not_posted_platform_said_so")], "side: refused");
    s.git("checkout", "-q", "main");
    s.git("merge", "-q", "--no-ff", "side", "-m", "merge side");
    put(s, [...ABC, xAs("sent")], "send it", SENT_ASOF);
    const errs = R4(s);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/outcome changed from not_posted_platform_said_so to sent with no typed reason/);
  });

  it("a side branch that never failed is no false alarm: waiting, then cancelled on the branch, merged, then sent", () => {
    const s = base();
    s.git("checkout", "-q", "-b", "side");
    put(s, [...ABC, { ...XW }], "side: waiting");
    put(s, [...ABC, { ...XW, outcome: "cancelled" }], "side: cancelled");
    s.git("checkout", "-q", "main");
    s.git("merge", "-q", "--no-ff", "side", "-m", "merge side");
    put(s, [...ABC, { ...XW, outcome: "sent", tries: 1, path: ["ok"] }], "send it", SENT_ASOF);
    expect(R4(s)).toEqual([]);
  });

  it("a failure that arrives from a merge that leaves main's file untouched is still seen: main says sent, a side branch (cut earlier) says refused", () => {
    const s = base();
    s.git("checkout", "-q", "-b", "side");
    put(s, [...ABC, xAs("not_posted_platform_said_so")], "side: refused");
    s.git("checkout", "-q", "main");
    put(s, [...ABC, { ...XW }], "main: waiting");
    put(s, [...ABC, { ...XW, outcome: "sent", tries: 1, path: ["ok"] }], "main: sent");
    try { s.git("merge", "-q", "--no-ff", "side", "-m", "merge side"); } catch { /* the two branches both added the line: resolve it in favour of main */ }
    s.write(ledgerAt([...ABC, { ...XW, outcome: "sent", tries: 1, path: ["ok"] }], T3), inc);
    s.git("add", "-A");
    s.git("commit", "-q", "-m", "merge side, main's version wins");
    const errs = R4(s);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/outcome went from not_posted_platform_said_so to sent, through a merged branch, with no typed reason/);
  });

  it("a side branch that was never merged is not part of the history (only what reached HEAD counts)", () => {
    const s = base();
    s.git("checkout", "-q", "-b", "never-merged");
    put(s, [...ABC, xAs("not_posted_platform_said_so")], "unmerged: refused");
    s.git("checkout", "-q", "main");
    put(s, [...ABC, { ...XW }], "main: waiting");
    put(s, [...ABC, { ...XW, outcome: "cancelled" }], "main: cancelled");
    put(s, [...ABC, { ...XW, outcome: "sent", tries: 1, path: ["ok"] }], "main: sent", SENT_ASOF);
    expect(R4(s)).toEqual([]);
  });

  it("ledgerHistory marks the versions that are only on a merged branch, and keeps the main-line ones as before", () => {
    const s = base();
    s.git("checkout", "-q", "-b", "side");
    put(s, [...ABC, xAs("not_posted_platform_said_so")], "side: refused");
    put(s, [...ABC, xAs("cancelled")], "side: cancelled");
    s.git("checkout", "-q", "main");
    s.git("merge", "-q", "--no-ff", "side", "-m", "merge side");
    const h = ledgerHistory(s.data) as { available: boolean; versions: { sha: string; side: boolean; ledger: any }[]; problems: string[] };
    expect(h.problems).toEqual([]);
    expect(h.versions.map((v) => [v.side, v.ledger.lines.length])).toEqual([
      [false, 2], // first export
      [false, 3], // second export
      [true, 4], // side: refused
      [true, 4], // side: cancelled
      [false, 4], // the merge: one step on the main line
    ]);
    expect(h.versions.slice(2).map((v) => v.ledger.lines.at(-1).outcome)).toEqual(["not_posted_platform_said_so", "cancelled", "cancelled"]);
  });

  it("the walk's note says how many versions came from merged branches", () => {
    const s = base();
    s.git("checkout", "-q", "-b", "side");
    put(s, [...ABC, xAs("not_posted_platform_said_so")], "side: refused");
    put(s, [...ABC, xAs("cancelled")], "side: cancelled");
    s.git("checkout", "-q", "main");
    s.git("merge", "-q", "--no-ff", "side", "-m", "merge side");
    const notes = s.check().notes.join("\n");
    expect(notes).toMatch(/R4 compared along the ledger's history: 3 commits \(and read 2 more on merged branches, for what each post went through\), then the file on disk/);
    expect(notes).not.toMatch(/4 commits/);
  });

  it("a broken ledger commit INSIDE a merged branch (fixed by the next commit there) is not a main-line problem, but one on the main line still is", () => {
    const s = base();
    s.git("checkout", "-q", "-b", "side");
    fs.writeFileSync(path.join(s.data, "record-ledger.json"), "{ this is not json");
    s.commit("side: a broken file");
    put(s, [...ABC, { ...XW }], "side: fixed");
    s.git("checkout", "-q", "main");
    s.git("merge", "-q", "--no-ff", "side", "-m", "merge side");
    const h = ledgerHistory(s.data) as { problems: string[]; versions: { side: boolean }[] };
    expect(h.problems).toEqual([]);
    expect(h.versions.filter((v) => v.side)).toHaveLength(1); // the broken one has nothing to remember, so it is skipped
    expect(R4(s)).toEqual([]);
    fs.writeFileSync(path.join(s.data, "record-ledger.json"), "{ this is not json");
    s.commit("main: a broken file");
    s.write(ledgerAt([...ABC, { ...XW }], T3), inc);
    s.commit("main: fixed");
    expect(s.check().errors.join("\n")).toMatch(/is missing or not valid JSON/);
  });

  // S-320 T1 (Skeptic S-319): five shapes that no test above pinned. Each one exists because a deliberate small change to the code (a "mutant") still passed every
  // test and made check:record wrong: a double report (P8g6), a false alarm (P8e2), a crash (P8i7), a false "rollback" (P8n3), and a lost refusal (P8l1).
  const Xo = (outcome: string, over: Record<string, unknown> = {}) => ({ ...X, outcome, ...(outcome === "sent" ? { path: ["refused", "ok"], tries: 2 } : {}), ...over });
  const DREF = L({ ref: "dddddddddddd", day: "2026-12-05" });
  const plain = { entries: [ENTRY([B.ref])] }; // the incident file of the honest base: no entry names the post that P8i7 and P8n3 add
  const WAITING_THEN_SENT = { ...XW, outcome: "sent", tries: 1, path: ["ok"] };
  /** a merge whose result is main's own files (every conflict settled in favour of main), optionally with a hand-written ledger */
  const mergeKeepingMain = (s: ReturnType<typeof scratch>, branch: string, lines?: any[]) => {
    s.git("merge", "-q", "--no-ff", "--no-commit", "-s", "ours", branch);
    if (lines) s.write(ledgerAt(lines, T3), inc);
    s.commit(`merge ${branch}, main's file wins`);
  };

  it("P8g6: main refused, a side branch brings a DIFFERENT failure (missed), the merge keeps main's file, then refused -> sent directly: one report, not two", () => {
    const s = base();
    put(s, [...ABC, Xo("not_posted_platform_said_so")], "main: refused");
    s.git("checkout", "-q", "-b", "side");
    put(s, [...ABC, Xo("missed", { everMissed: true })], "side: missed");
    s.git("checkout", "-q", "main");
    mergeKeepingMain(s, "side");
    put(s, [...ABC, Xo("sent", { everMissed: true })], "main: sent, no reason", SENT_ASOF);
    const errs = R4(s);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/R4: post eeeeeeeeeeee: outcome changed from not_posted_platform_said_so to sent with no typed reason in an incident entry/);
  });

  it("P8e1-e3: main refused, a parallel branch missed (the main line never saw it): a written row from EITHER failure clears the step, none does not", () => {
    const shape = (incidents: unknown) => {
      const s = base();
      s.git("checkout", "-q", "-b", "side"); // cut before the post exists
      s.git("checkout", "-q", "main");
      put(s, [...ABC, Xo("not_posted_platform_said_so")], "main: refused");
      put(s, [...ABC, Xo("cancelled")], "main: cancelled");
      s.git("checkout", "-q", "side");
      put(s, [...ABC, Xo("missed", { everMissed: true })], "side: missed");
      put(s, [...ABC, Xo("cancelled", { everMissed: true })], "side: cancelled");
      s.git("checkout", "-q", "main");
      mergeKeepingMain(s, "side", [...ABC, Xo("cancelled", { everMissed: true })]);
      put(s, [...ABC, Xo("sent", { everMissed: true })], "main: sent", SENT_ASOF, incidents);
      return s;
    };
    expect(R4(shape(inc))).toHaveLength(1); // no row: refused
    expect(R4(shape(incWithReason("missed")))).toEqual([]); // the row from the failure only the parallel branch had (P8e2: a false alarm if it is forgotten)
    expect(R4(shape(incWithReason("not_posted_platform_said_so")))).toEqual([]); // the row from the main line's own failure
  });

  it("P8i7: a side branch whose version is valid JSON but has no usable shape (lines an object, a null line, the file a list) and is fixed before the merge: no crash, no report", () => {
    const shapes: [string, unknown][] = [
      ["lines is an object", { ...ledgerAt(ABC, T3), lines: {} }],
      ["a line is null", { ...ledgerAt(ABC, T3), lines: [null, ...ABC] }],
      ["the file is a list", []],
    ];
    for (const [name, doc] of shapes) {
      const s = base();
      s.git("checkout", "-q", "-b", "side");
      fs.writeFileSync(path.join(s.data, "record-ledger.json"), JSON.stringify(doc) + "\n");
      s.commit(`side: ${name}`);
      put(s, ABC, "side: fixed", T3, plain);
      s.git("checkout", "-q", "main");
      s.git("merge", "-q", "--no-ff", "side", "-m", "merge side");
      put(s, [...ABC, DREF], "main: a new post", T3, plain);
      let errs: string[] = [];
      expect(() => { errs = s.check().errors; }, name).not.toThrow();
      expect(errs, name).toEqual([]);
    }
  });

  it("P8n3: the ledger file renamed away and back inside a side branch is not a rollback; the same two commits on the main line are", () => {
    const away = (s: ReturnType<typeof scratch>) => { s.git("mv", "website/src/data/record-ledger.json", "website/src/data/moved-away.json"); s.commit("the ledger renamed away"); };
    const back = (s: ReturnType<typeof scratch>, asOf: string) => { s.git("mv", "website/src/data/moved-away.json", "website/src/data/record-ledger.json"); s.write(ledgerAt(ABC, asOf), plain); s.commit("and back"); };
    const s = base();
    s.git("checkout", "-q", "-b", "side");
    away(s);
    back(s, T3);
    s.git("checkout", "-q", "main");
    s.git("merge", "-q", "--no-ff", "side", "-m", "merge side");
    put(s, [...ABC, DREF], "main: a new post", T3, plain);
    expect(s.check().errors).toEqual([]);
    const m = base(); // control: the same two commits on the main line
    away(m);
    back(m, T3);
    expect(m.check().errors.join("\n")).toMatch(/is missing or not valid JSON \(a deleted ledger is a rollback\)/);
  });

  it("P8l1: a refusal on a side branch that is reverted there still counts, though the merge changes nothing on the main line (only --full-history lists it)", () => {
    const s = base();
    put(s, [...ABC, { ...XW }], "main: waiting");
    s.git("checkout", "-q", "-b", "side");
    put(s, [...ABC, Xo("not_posted_platform_said_so")], "side: refused");
    s.git("revert", "--no-edit", "HEAD");
    s.git("checkout", "-q", "main");
    s.git("merge", "-q", "--no-ff", "side", "-m", "merge side");
    expect(R4(s)).toEqual([]); // the merge brought in the ledger as main already had it
    put(s, [...ABC, WAITING_THEN_SENT], "main: sent, no reason", SENT_ASOF);
    const errs = R4(s);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/R4: post eeeeeeeeeeee: outcome went from not_posted_platform_said_so to sent, through waiting, with no typed reason in an incident entry/);
    put(s, [...ABC, WAITING_THEN_SENT], "main: sent, and say why", SENT_ASOF, incWithReason("not_posted_platform_said_so"));
    expect(R4(s)).toEqual([]);
  });
});
