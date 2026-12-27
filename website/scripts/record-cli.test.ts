import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runRecord } from "./lib/record-cli.mjs";
import { findRawExports, RAW_EXPORT_PATTERN, realGit, repoTop } from "./lib/record-files.mjs";
import { attempt, makeExport, post, SECRET_SENTENCE, single, uuid, variant } from "../src/lib/record/fixtures";

const websiteDir = path.resolve(import.meta.dirname, "..");
const T1 = "2026-12-20T10:00:00.000Z";
const T2 = "2026-12-24T10:00:00.000Z";
const roots: string[] = [];
const mk = (label: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `s301-${label}-`));
  roots.push(d);
  return d;
};
afterAll(() => { for (const d of roots) fs.rmSync(d, { recursive: true, force: true }); });

/** A scratch copy of the four data files (the committed empty record). */
function dataCopy(dir: string) {
  const dd = path.join(dir, "data");
  fs.mkdirSync(dd, { recursive: true });
  for (const f of ["record-ledger.json", "record-tags.json", "incidents.json", "checks.json"]) fs.copyFileSync(path.join(websiteDir, "src", "data", f), path.join(dd, f));
  return dd;
}
const writeExport = (dir: string, doc: unknown, name = "spectravo-export-2026-12-24.json") => {
  const p = path.join(dir, name);
  fs.writeFileSync(p, JSON.stringify(doc, null, 2));
  return p;
};
const readLedger = (dd: string) => fs.readFileSync(path.join(dd, "record-ledger.json"), "utf8");

type FakeGit = (args: string[], cwd: string) => { status: number | null; stdout: string; error?: string };
/** A git that says: nothing is in a repository (rev-parse 128) and the raw-export search finds `found`. */
const fakeGit = (opts: { repo?: string | null; found?: string[]; grepStatus?: number } = {}): FakeGit => (args) => {
  if (args[0] === "rev-parse") return opts.repo ? { status: 0, stdout: `${opts.repo}\n` } : { status: 128, stdout: "", error: "fatal: not a git repository" };
  if (args[0] === "grep") return (opts.found?.length ?? 0) > 0 ? { status: 0, stdout: opts.found!.join("\n") } : { status: opts.grepStatus ?? 1, stdout: "" };
  return { status: 1, stdout: "" };
};
const capture = () => { const out: string[] = []; const err: string[] = []; return { out, err, o: (s: string) => out.push(s), e: (s: string) => err.push(s), all: () => [...out, ...err].join("\n") }; };
const go = (argv: string[], git: FakeGit, cap = capture()) => ({ code: runRecord({ argv, websiteDir, out: cap.o, err: cap.e, git }), cap });

const sample = () =>
  makeExport(
    [
      post([
        variant({ id: uuid(1) }),
        variant({ id: uuid(2), attempts: [attempt(1, "failed", "rate_limited"), attempt(2, "succeeded")] }),
        variant({ id: uuid(3), platform: "linkedin", status: "failed", publishedAt: null, platformPostId: null, attempts: [attempt(1, "failed", "unprocessable")] }),
      ]),
    ],
    T2,
  );

describe("npm run record: the offline script (scope 3.2, 3.5)", () => {
  it("merges an export outside any repository, writes the ledger, lists posts to write up, prints no text and no git line", () => {
    const dir = mk("a");
    const dd = dataCopy(dir);
    const file = writeExport(dir, sample());
    const { code, cap } = go([file, "--data-dir", dd], fakeGit());
    expect(code).toBe(0);
    const ledger = JSON.parse(readLedger(dd));
    expect(ledger.lines.length).toBe(3);
    expect(ledger.asOf).toBe(T2);
    expect(cap.all()).toMatch(/3 new/);
    expect(cap.all()).toMatch(/2 post\(s\) need an entry in src\/data\/incidents.json/);
    expect(cap.all()).toMatch(/not in a git repository/);
    // nothing of the export's words in what it printed or wrote
    for (const bad of ["PLANTED", "main text", "bsky.social", uuid(1)]) {
      expect(cap.all()).not.toContain(bad);
      expect(readLedger(dd)).not.toContain(bad);
    }
  });
  it("a second run of the same file writes nothing; --dry-run writes nothing", () => {
    const dir = mk("b");
    const dd = dataCopy(dir);
    const file = writeExport(dir, sample());
    const dry = go([file, "--data-dir", dd, "--dry-run"], fakeGit());
    expect(dry.code).toBe(0);
    expect(JSON.parse(readLedger(dd)).lines).toEqual([]);
    expect(dry.cap.all()).toMatch(/Dry run/);
    go([file, "--data-dir", dd], fakeGit());
    const first = readLedger(dd);
    const again = go([file, "--data-dir", dd], fakeGit());
    expect(again.cap.all()).toMatch(/already up to date/);
    expect(readLedger(dd)).toBe(first);
  });
  it("refuses an export inside a git working tree, and writes nothing (rule 1)", () => {
    const dir = mk("c");
    const dd = dataCopy(dir);
    const file = writeExport(dir, sample());
    const { code, cap } = go([file, "--data-dir", dd], fakeGit({ repo: dir }));
    expect(code).toBe(1);
    expect(cap.all()).toMatch(/inside a git repository/);
    expect(JSON.parse(readLedger(dd)).lines).toEqual([]);
  });
  it("refuses when git cannot say where the file is (a guess would be a hole)", () => {
    const dir = mk("d");
    const dd = dataCopy(dir);
    const file = writeExport(dir, sample());
    const git: FakeGit = () => ({ status: null, stdout: "", error: "git is not installed or not on the PATH" });
    const { code, cap } = go([file, "--data-dir", dd], git);
    expect(code).toBe(1);
    expect(cap.all()).toMatch(/refusing, to be safe/);
    expect(JSON.parse(readLedger(dd)).lines).toEqual([]);
  });
  it("refuses a missing file, a file that is not JSON, and a JSON file that is not an export, leaving the ledger untouched", () => {
    const dir = mk("e");
    const dd = dataCopy(dir);
    const before = readLedger(dd);
    expect(go([path.join(dir, "nope.json"), "--data-dir", dd], fakeGit()).code).toBe(1);
    const junk = path.join(dir, "junk.json");
    fs.writeFileSync(junk, "{ not json");
    expect(go([junk, "--data-dir", dd], fakeGit()).code).toBe(1);
    const other = writeExport(dir, { hello: "world" }, "other.json");
    const r = go([other, "--data-dir", dd], fakeGit());
    expect(r.code).toBe(1);
    expect(r.cap.all()).toMatch(/not a Spectravo export/);
    expect(readLedger(dd)).toBe(before);
  });
  it("refuses an older export after a newer one (a rollback), leaving the ledger byte for byte as it was", () => {
    const dir = mk("f");
    const dd = dataCopy(dir);
    go([writeExport(dir, single({ id: uuid(1) }, T2)), "--data-dir", dd], fakeGit());
    const before = readLedger(dd);
    const r = go([writeExport(dir, single({ id: uuid(1) }, T1), "older.json"), "--data-dir", dd], fakeGit());
    expect(r.code).toBe(1);
    expect(r.cap.all()).toMatch(/older than the ledger/);
    expect(readLedger(dd)).toBe(before);
  });
  it("refuses an export with a platform outside v1 and writes nothing from it", () => {
    const dir = mk("g");
    const dd = dataCopy(dir);
    const r = go([writeExport(dir, makeExport([post([variant({ id: uuid(1) }), variant({ id: uuid(2), platform: "threads" })])], T2)), "--data-dir", dd], fakeGit());
    expect(r.code).toBe(1);
    expect(JSON.parse(readLedger(dd)).lines).toEqual([]);
  });
  it("passes the evidence date through and never moves it", () => {
    const dir = mk("h");
    const dd = dataCopy(dir);
    const file = writeExport(dir, single({ id: uuid(1) }, T1));
    expect(go([file, "--data-dir", dd, "--missed-evidence-from", "2026-12-19"], fakeGit()).code).toBe(0);
    expect(JSON.parse(readLedger(dd)).missedEvidenceFrom).toBe("2026-12-19");
    const later = writeExport(dir, single({ id: uuid(1) }, T2), "later.json");
    expect(go([later, "--data-dir", dd, "--missed-evidence-from", "2026-12-20"], fakeGit()).code).toBe(1);
  });
  it("a usage mistake is exit 2 with the usage text", () => {
    for (const argv of [[], ["a.json", "b.json"], ["--nope"], ["--unsure-evidence-from"]]) {
      const r = go(argv, fakeGit());
      expect(r.code, argv.join(" ")).toBeGreaterThanOrEqual(1);
    }
    expect(go([], fakeGit()).code).toBe(2);
    expect(go(["--nope"], fakeGit()).cap.all()).toMatch(/usage:/);
  });
  it("when the data folder IS in a repository: the raw-export search runs, and a hit withholds the git add line (3b)", () => {
    const dir = mk("i");
    const dd = dataCopy(dir);
    const file = writeExport(dir, sample());
    const hit = go([file, "--data-dir", dd], fakeGit({ repo: null }));
    expect(hit.code).toBe(0); // (this fake says the data folder is not in a repository either: no search possible)
    const dir2 = mk("j");
    const dd2 = dataCopy(dir2);
    const file2 = writeExport(dir2, sample());
    // the export is outside every repo, the data folder inside one that holds a raw export
    const git: FakeGit = (args, cwd) => {
      if (args[0] === "rev-parse") return cwd === dd2 ? { status: 0, stdout: `${dir2}\n` } : { status: 128, stdout: "" };
      if (args[0] === "grep") return { status: 0, stdout: "dump.json\n" };
      return { status: 1, stdout: "" };
    };
    const r = go([file2, "--data-dir", dd2], git);
    expect(r.code).toBe(3);
    expect(r.cap.all()).toMatch(/NOT printing the git add line/);
    expect(r.cap.all()).toContain("dump.json");
    expect(r.cap.all()).not.toMatch(/^\s*git add /m);
  });
  it("a search that did not run (git grep failed) also withholds the line", () => {
    const dir = mk("k");
    const dd = dataCopy(dir);
    const file = writeExport(dir, sample());
    const git: FakeGit = (args, cwd) => (args[0] === "rev-parse" ? (cwd === dd ? { status: 0, stdout: `${dir}\n` } : { status: 128, stdout: "" }) : { status: 2, stdout: "", error: "boom" });
    const r = go([file, "--data-dir", dd], git);
    expect(r.code).toBe(3);
    expect(r.cap.all()).toMatch(/did not run/);
  });
});

describe("the raw-export search with the real git (scope 3.5 rules 2, 3a, 3b; the S-251 gitgrep.log cases)", () => {
  let repo: string;
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const rawExport = (minified: boolean) => JSON.stringify({ format: ["spectravo", "export"].join("-"), version: 1, posts: [] }, null, minified ? 0 : 2);
  beforeAll(() => {
    repo = mk("repo");
    git("init", "-q");
    fs.mkdirSync(path.join(repo, "website", "src", "data"), { recursive: true });
    for (const f of ["record-ledger.json", "record-tags.json", "incidents.json", "checks.json"]) fs.copyFileSync(path.join(websiteDir, "src", "data", f), path.join(repo, "website", "src", "data", f));
    fs.writeFileSync(path.join(repo, "README.md"), "hello\n");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
  });
  it("finds nothing in a clean tree and prints the git add line for the data files only", () => {
    expect(findRawExports(repo, realGit)).toEqual([]);
    const outside = mk("outside");
    const file = writeExport(outside, single({ id: uuid(1) }, T2));
    const dd = path.join(repo, "website", "src", "data");
    const prev = process.env.GIT_CEILING_DIRECTORIES;
    process.env.GIT_CEILING_DIRECTORIES = path.dirname(outside);
    try {
      const r = go([file, "--data-dir", dd], realGit);
      expect(r.cap.all()).toMatch(/git add website\/src\/data\/record-ledger.json website\/src\/data\/record-tags.json website\/src\/data\/incidents.json website\/src\/data\/checks.json/);
      expect(r.cap.all()).not.toMatch(/^s*git add -A/m);
      expect(r.code).toBe(0);
    } finally {
      if (prev === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
      else process.env.GIT_CEILING_DIRECTORIES = prev;
      fs.copyFileSync(path.join(websiteDir, "src", "data", "record-ledger.json"), path.join(dd, "record-ledger.json"));
    }
  });
  it("an export left at the repository ROOT (not in website/), pretty or minified, under any name, is found when untracked; a plain git grep before git add sees nothing", () => {
    fs.writeFileSync(path.join(repo, "notes.txt"), rawExport(false));
    fs.writeFileSync(path.join(repo, "dump.bin"), rawExport(true));
    expect(findRawExports(repo, realGit).sort()).toEqual(["dump.bin", "notes.txt"]);
    expect(findRawExports(repo, realGit, { untracked: false })).toEqual([]); // what CI would see BEFORE the files are added
    // the same search run from inside website/ cannot see a file at the root (so it is only a second line of defence)
    expect(findRawExports(path.join(repo, "website"), realGit, { pathspec: "." })).toEqual([]);
    const outside = mk("outside2");
    const file = writeExport(outside, single({ id: uuid(1) }, T2));
    const dd = path.join(repo, "website", "src", "data");
    const prev = process.env.GIT_CEILING_DIRECTORIES;
    process.env.GIT_CEILING_DIRECTORIES = path.dirname(outside);
    try {
      const r = go([file, "--data-dir", dd], realGit);
      expect(r.code).toBe(3);
      expect(r.cap.all()).toContain("dump.bin");
      expect(r.cap.all()).not.toMatch(/^\s*git add /m);
    } finally {
      if (prev === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
      else process.env.GIT_CEILING_DIRECTORIES = prev;
    }
    // after git add -A the whole-tree search (CI) finds both, and the checker's own text is not a match
    git("add", "-A");
    expect(findRawExports(repo, realGit, { untracked: false }).sort()).toEqual(["dump.bin", "notes.txt"]);
    // the checker's own file is not a match (the bracket in the pattern), and the real repository holds no raw export
    const here = repoTop(websiteDir, realGit);
    if (here) expect(findRawExports(here, realGit, { untracked: false })).toEqual([]);
    expect(RAW_EXPORT_PATTERN).toContain("expor[t]");
    fs.rmSync(path.join(repo, "notes.txt"));
    fs.rmSync(path.join(repo, "dump.bin"));
    git("rm", "-q", "--cached", "notes.txt", "dump.bin");
  });
  it("an export INSIDE the repository is refused by the real rev-parse", () => {
    fs.writeFileSync(path.join(repo, "website", "spectravo-export-2026-12-24.json"), JSON.stringify(sample()));
    const dd = path.join(repo, "website", "src", "data");
    const r = go([path.join(repo, "website", "spectravo-export-2026-12-24.json"), "--data-dir", dd], realGit);
    expect(r.code).toBe(1);
    expect(r.cap.all()).toMatch(/inside a git repository/);
    fs.rmSync(path.join(repo, "website", "spectravo-export-2026-12-24.json"));
  });
  it("repoTop answers null outside every repository and refuses when git cannot answer", () => {
    const outside = mk("outside3");
    const prev = process.env.GIT_CEILING_DIRECTORIES;
    process.env.GIT_CEILING_DIRECTORIES = path.dirname(outside);
    try {
      expect(repoTop(outside, realGit)).toBeNull();
    } finally {
      if (prev === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
      else process.env.GIT_CEILING_DIRECTORIES = prev;
    }
    expect(() => repoTop(outside, () => ({ status: null, stdout: "", error: "no git" }))).toThrow(/refusing/);
    expect(SECRET_SENTENCE.length).toBeGreaterThan(0);
  });
});

describe("S-307 F5 (W5): the script refuses to write when a rule other than R7 fails", () => {
  it("an attempt code the record does not know (R13) is refused and nothing is written; only R7 (a post to write up) is handed back as a to-do", () => {
    const dir = mk("r13");
    const dd = dataCopy(dir);
    const before = readLedger(dd);
    const odd = single({ id: uuid(1), status: "failed", publishedAt: null, platformPostId: null, attempts: [attempt(1, "failed", "a_code_nobody_listed")] }, T2);
    const { code, cap } = go([writeExport(dir, odd), "--data-dir", dd], fakeGit());
    expect(code).toBe(1);
    expect(cap.all()).toMatch(/Refused, nothing was written/);
    expect(cap.all()).toMatch(/R13/);
    expect(readLedger(dd)).toBe(before);
    // while a plain refused post only needs an entry (R7) and the ledger IS written
    const ok = single({ id: uuid(2), status: "failed", publishedAt: null, platformPostId: null, attempts: [attempt(1, "failed", "rate_limited")] }, T2);
    const dir2 = mk("r7");
    const dd2 = dataCopy(dir2);
    const r = go([writeExport(dir2, ok), "--data-dir", dd2], fakeGit());
    expect(r.code).toBe(0);
    expect(JSON.parse(readLedger(dd2)).lines.length).toBe(1);
  });
});
