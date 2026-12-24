// Report card privacy, scope 3.5 rules 2 and 3a (S-301): the JSON export of the app holds every post text, every platform text, drafts and account names.
// A public repository must never get one by accident. Two layers live in the repository root (the offline script's own refusals live in website/):
//   rule 2   .gitignore lists `spectravo-export-*`, which stops `git add -A` for the default file name (and only that);
//   rule 3a  ci.yml fails the build when ANY tracked file looks like an export: it runs on every pull request and every push to main.
// The search pattern has a bracket (`expor[t]`) so the file that holds it does not match itself, and `[[:space:]]*` so a minified copy is also found.
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import yaml from "js-yaml";
import { afterAll, describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");
const read = (...p: string[]) => readFileSync(path.join(root, ...p), "utf8");
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const WORD = ["spectravo", "export"].join("-"); // joined at run time: no tracked file holds the literal the search looks for

type Step = { name?: string; run?: string };
function ciStep(): Step {
  const wf = yaml.load(read(".github", "workflows", "ci.yml")) as { jobs: Record<string, { steps: Step[] }> };
  const step = wf.jobs.checks.steps.find((s) => s.name === "No raw Spectravo export in the repository");
  if (!step) throw new Error("ci.yml has no step named 'No raw Spectravo export in the repository' in the checks job");
  return step;
}
/** The pattern exactly as the CI step spells it. */
function ciPattern(): string {
  const m = /git grep -l -E '([^']+)' -- ':\/'/.exec(ciStep().run ?? "");
  if (!m) throw new Error("the CI step does not run `git grep -l -E '<pattern>' -- ':/'`");
  return m[1];
}

const scratch: string[] = [];
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true });
});

describe("rule 2: .gitignore stops the default file name", () => {
  it("the root and the website folder list spectravo-export-*", () => {
    expect(read(".gitignore")).toMatch(/^spectravo-export-\*$/m);
    expect(read("website", ".gitignore")).toMatch(/^spectravo-export-\*$/m);
  });
  it("git really ignores the download names the app gives (JSON and CSV) and does not ignore the source file that spells the word", () => {
    for (const f of [`${WORD}-2026-12-24.json`, `${WORD}-attempts-2026-12-24.csv`, `website/${WORD}-2026-12-24.json`]) {
      expect(() => git(root, "check-ignore", "-q", f), f).not.toThrow();
    }
    expect(() => git(root, "check-ignore", "-q", "src/lib/export.ts")).toThrow();
  });
});

describe("rule 3a: the CI step searches the whole tree for a raw export", () => {
  it("is in the checks job, which runs on every pull request and on push to main", () => {
    expect(ciStep().run).toContain("exit 1");
    const wf = yaml.load(read(".github", "workflows", "ci.yml")) as { on: Record<string, unknown> };
    expect(Object.keys(wf.on)).toEqual(expect.arrayContaining(["push", "pull_request"]));
  });
  it("uses the same pattern as the offline script, with the bracket and the space-tolerant colon", () => {
    const fromScript = /RAW_EXPORT_PATTERN = '([^']+)'/.exec(read("website", "scripts", "lib", "record-files.mjs"))?.[1];
    expect(ciPattern()).toBe(fromScript);
    expect(ciPattern()).toContain("expor[t]");
    expect(ciPattern()).toContain("[[:space:]]*:[[:space:]]*");
  });
  it("finds a pretty export and a minified one under any name, and not the file that holds the pattern (executed on a scratch repository)", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "s301-ci-"));
    scratch.push(dir);
    git(dir, "init", "-q");
    const body = (minified: boolean) => JSON.stringify({ format: WORD, version: 1, posts: [] }, null, minified ? 0 : 2);
    writeFileSync(path.join(dir, "notes.txt"), body(false));
    mkdirSync(path.join(dir, "deep", "er"), { recursive: true });
    writeFileSync(path.join(dir, "deep", "er", "dump.bin"), body(true));
    writeFileSync(path.join(dir, "ci.yml"), read(".github", "workflows", "ci.yml"));
    writeFileSync(path.join(dir, "export.ts"), `export const EXPORT_FORMAT = "${WORD}";\n`); // the word alone, not after "format":, is fine
    git(dir, "add", "-A");
    const found = git(dir, "grep", "-l", "-E", ciPattern(), "--", ":/").split("\n").filter(Boolean).sort();
    expect(found).toEqual(["deep/er/dump.bin", "notes.txt"]);
  });
  it("finds nothing in this repository (a tracked export would fail CI)", () => {
    let out = "";
    try {
      out = git(root, "grep", "-l", "-E", ciPattern(), "--", ":/");
    } catch (e) {
      // git grep exits 1 when nothing matches: that is the answer we want
      expect((e as { status?: number }).status).toBe(1);
    }
    expect(out).toBe("");
  });
});
