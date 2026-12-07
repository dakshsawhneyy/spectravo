import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TOKEN_FILE_NAMES, cleanup, isInside, m5Dir } from "../../scripts/m5-cleanup.mjs";
import { listRepoFiles, repoRoot } from "./repo";

// Test 45 (the file-path rule of the token script, built in S2a so that A0 reuses it) and the 17.1 delete step.
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "m5-cleanup-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("45 the token folder is outside the repository and untracked", () => {
  it("the default folder is in the home directory, not in the repo", () => {
    expect(m5Dir({})).toBe(path.join(homedir(), ".spectravo-m5"));
    expect(isInside(repoRoot, m5Dir({}))).toBe(false);
  });

  it("nothing under .spectravo-m5/ is tracked by git, and no token-named file is anywhere in the repo", () => {
    const files = listRepoFiles();
    expect(files.filter((f) => f.includes(".spectravo-m5/"))).toEqual([]);
    expect(files.filter((f) => TOKEN_FILE_NAMES.includes(path.basename(f)) && !f.startsWith("node_modules/") && !f.startsWith("src/providers/fixtures/"))).toEqual([]);
    if (existsSync(path.join(repoRoot, ".git"))) {
      const tracked = execFileSync("git", ["ls-files", ".spectravo-m5"], { cwd: repoRoot, encoding: "utf8" });
      expect(tracked.trim()).toBe("");
    }
  });

  it(".gitignore lists .spectravo-m5/ as a second line of defence", () => {
    expect(readFileSync(path.join(repoRoot, ".gitignore"), "utf8")).toMatch(/^\.spectravo-m5\/?$/m);
  });
});

describe("17.1 --cleanup: delete the plaintext token files, print the revoke steps", () => {
  it("deletes x.json and linkedin.json, leaves identity.json and other files, never prints their content", () => {
    const secretText = "token-content-that-must-never-be-printed";
    writeFileSync(path.join(dir, "x.json"), JSON.stringify({ access_token: secretText }));
    writeFileSync(path.join(dir, "linkedin.json"), JSON.stringify({ access_token: secretText }));
    writeFileSync(path.join(dir, "identity.json"), JSON.stringify({ id: "1234567890" }));
    const out: string[] = [];
    const r = cleanup({ dir, log: (l: string) => out.push(l) });
    expect(r.deleted.sort()).toEqual(["linkedin.json", "x.json"]);
    expect(existsSync(path.join(dir, "x.json"))).toBe(false);
    expect(existsSync(path.join(dir, "linkedin.json"))).toBe(false);
    expect(existsSync(path.join(dir, "identity.json"))).toBe(true);
    const printed = out.join("\n");
    expect(printed).not.toContain(secretText);
    expect(printed).toMatch(/Revoke the tokens at the platform/);
    expect(printed).toMatch(/Deleting the file does not cancel them/);
  });

  it("--dry-run deletes nothing", () => {
    writeFileSync(path.join(dir, "x.json"), "{}");
    const r = cleanup({ dir, dryRun: true, log: () => {} });
    expect(r.deleted).toEqual(["x.json"]);
    expect(existsSync(path.join(dir, "x.json"))).toBe(true);
  });

  it("a missing folder is fine, and the revoke steps are still printed", () => {
    const out: string[] = [];
    mkdirSync(dir, { recursive: true });
    cleanup({ dir: path.join(dir, "nope"), log: (l: string) => out.push(l) });
    expect(out.join("\n")).toMatch(/does not exist/);
    expect(out.join("\n")).toMatch(/Revoke/);
  });

  it("break-it: refuses a folder inside the repository", () => {
    expect(() => cleanup({ dir: path.join(repoRoot, ".spectravo-m5"), log: () => {} })).toThrow(/inside the repository/);
    expect(() => cleanup({ dir: repoRoot, log: () => {} })).toThrow(/inside the repository/);
  });
});
