import { readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readRepoFile, repoRoot } from "./repo";
import { lintSecretScanWorkflow, lintWorkflow } from "./workflows";

const SHA = "11d5960a326750d5838078e36cf38b85af677262";

const goodWorkflow = `
name: ok
on:
  push:
  pull_request:
permissions:
  contents: read
jobs:
  a:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@${SHA} # v4.4.0
      - run: echo hello
`;

describe("62g workflow lint: the rules themselves (break-it)", () => {
  it("accepts a clean workflow", () => {
    expect(lintWorkflow("good.yml", goodWorkflow)).toEqual([]);
  });

  it("rejects pull_request_target", () => {
    const bad = goodWorkflow.replace("pull_request:", "pull_request_target:");
    expect(lintWorkflow("bad.yml", bad).join("\n")).toMatch(/pull_request_target/);
  });

  it("rejects secrets.* in a pull-request workflow", () => {
    const bad = goodWorkflow + "      - run: echo ${{ secrets.SOMETHING }}\n";
    expect(lintWorkflow("bad.yml", bad).join("\n")).toMatch(/secrets\.\*/);
  });

  it("rejects a movable tag, a branch name and a short SHA", () => {
    for (const ref of ["v4", "main", "11d5960"]) {
      const bad = goodWorkflow.replace(SHA, ref);
      expect(lintWorkflow("bad.yml", bad).join("\n"), ref).toMatch(/not pinned/);
    }
  });

  it("accepts a local action and a digest-pinned docker image, rejects an unpinned docker image", () => {
    const local = goodWorkflow + "      - uses: ./.github/actions/x\n";
    expect(lintWorkflow("l.yml", local)).toEqual([]);
    const digest = goodWorkflow + `      - uses: docker://alpine@sha256:${"a".repeat(64)}\n`;
    expect(lintWorkflow("d.yml", digest)).toEqual([]);
    const tag = goodWorkflow + "      - uses: docker://alpine:3\n";
    expect(lintWorkflow("t.yml", tag).join("\n")).toMatch(/not pinned/);
  });

  it("requires top-level permissions and rejects write", () => {
    expect(lintWorkflow("n.yml", goodWorkflow.replace("permissions:\n  contents: read\n", "")).join("\n")).toMatch(/no top-level/);
    expect(lintWorkflow("w.yml", goodWorkflow.replace("contents: read", "contents: write")).join("\n")).toMatch(/write/);
  });

  it("rejects untrusted text inside a run: script", () => {
    const bad = goodWorkflow + '      - run: echo "${{ github.event.pull_request.title }}"\n';
    expect(lintWorkflow("i.yml", bad).join("\n")).toMatch(/untrusted/);
    const bad2 = goodWorkflow + '      - run: git checkout ${{ github.head_ref }}\n';
    expect(lintWorkflow("i2.yml", bad2).join("\n")).toMatch(/untrusted/);
  });

  it("reports a YAML syntax error as a problem, not a crash", () => {
    expect(lintWorkflow("broken.yml", "on: [unclosed\n").join("\n")).toMatch(/does not parse/);
  });
});

describe("62a the secret-scan workflow rules (break-it)", () => {
  const scan = readRepoFile(".github/workflows/secret-scan.yml");

  it("the real workflow passes", () => {
    expect(lintSecretScanWorkflow("secret-scan.yml", scan)).toEqual([]);
  });

  it("fails if push gets a branch filter", () => {
    const bad = scan.replace("  push:\n", "  push:\n    branches: [main]\n");
    expect(lintSecretScanWorkflow("x.yml", bad).join("\n")).toMatch(/"branches" filter/);
  });

  it("fails on a shallow checkout, a missing canary, a missing schedule, a scan that honours allow-comments", () => {
    expect(lintSecretScanWorkflow("x.yml", scan.replace("fetch-depth: 0\n", "fetch-depth: 1\n")).join("\n")).toMatch(/fetch-depth: 0/);
    expect(lintSecretScanWorkflow("x.yml", scan.replace("node scripts/secret-scan-canary.mjs", "echo skipped")).join("\n")).toMatch(/canary/);
    expect(lintSecretScanWorkflow("x.yml", scan.replace(/ {2}schedule:\n.*\n/, "")).join("\n")).toMatch(/weekly schedule/);
    expect(lintSecretScanWorkflow("x.yml", scan.replace("--ignore-gitleaks-allow -v", "-v")).join("\n")).toMatch(/ignore-gitleaks-allow/);
    expect(lintSecretScanWorkflow("x.yml", scan.replace("sha256sum -c -", "true")).join("\n")).toMatch(/checksum/);
  });
});

describe("62g the real workflows in this repository", () => {
  const dir = path.join(repoRoot, ".github", "workflows");
  const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));

  it("finds the workflows", () => {
    expect(files).toContain("secret-scan.yml");
  });

  // S2a covers the new workflow; S2b pins the actions of ci.yml and widens this to every file.
  for (const file of files.filter((f) => f === "secret-scan.yml")) {
    it(`${file} passes the lint`, () => {
      expect(lintWorkflow(file, readRepoFile(`.github/workflows/${file}`))).toEqual([]);
    });
  }
});
