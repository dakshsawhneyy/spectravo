import { readdirSync } from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import { describe, expect, it } from "vitest";
import { listRepoFiles, readRepoFile, repoRoot } from "./repo";
import { lintM5BuiltChecks, lintSecretScanWorkflow, lintWorkflow } from "./workflows";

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
        with:
          persist-credentials: false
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

  it("rejects a checkout that keeps the token (S-092 N1: persist-credentials must be false)", () => {
    const keep = goodWorkflow.replace("        with:\n          persist-credentials: false\n", "");
    expect(lintWorkflow("k.yml", keep).join("\n")).toMatch(/persist-credentials: false/);
    expect(lintWorkflow("k.yml", goodWorkflow.replace("persist-credentials: false", "persist-credentials: true")).join("\n")).toMatch(/persist-credentials: false/);
    for (const f of ["ci.yml", "secret-scan.yml"]) {
      const text = readRepoFile(`.github/workflows/${f}`);
      expect(lintWorkflow(f, text.replaceAll("persist-credentials: false", "persist-credentials: true")).join("\n"), f).toMatch(/persist-credentials/);
    }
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
    expect(lintSecretScanWorkflow("x.yml", scan.replace(" --ignore-gitleaks-allow --log-opts", " --log-opts")).join("\n")).toMatch(/ignore-gitleaks-allow/);
    expect(lintSecretScanWorkflow("x.yml", scan.replace("sha256sum -c -", "true")).join("\n")).toMatch(/checksum/);
    expect(lintSecretScanWorkflow("x.yml", scan.replace("node scripts/scan-lockfile.mjs", "echo skipped")).join("\n")).toMatch(/lockfile scan/);
  });

  it("fails if the scan stops reading merge commits (S-092 R2: no -m) or stops reading every branch", () => {
    expect(scan).toContain('--log-opts="--all --full-history -m"');
    expect(lintSecretScanWorkflow("x.yml", scan.replace(' --log-opts="--all --full-history -m"', "")).join("\n")).toMatch(/no -m in --log-opts/);
    expect(lintSecretScanWorkflow("x.yml", scan.replace('--log-opts="--all --full-history -m"', '--log-opts="--all --full-history --cc"')).join("\n")).toMatch(/no -m in --log-opts/);
    expect(lintSecretScanWorkflow("x.yml", scan.replace('--log-opts="--all --full-history -m"', '--log-opts="--full-history -m"')).join("\n")).toMatch(/no --all in --log-opts/);
  });
});

describe("62g the real workflows in this repository", () => {
  const dir = path.join(repoRoot, ".github", "workflows");
  const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));

  it("finds the workflows", () => {
    expect(files).toContain("secret-scan.yml");
    expect(files).toContain("ci.yml");
  });

  for (const file of files) {
    it(`${file} passes the lint (pinned to commit SHAs, read-only token, no pull_request_target, no secrets in PR workflows)`, () => {
      expect(lintWorkflow(file, readRepoFile(`.github/workflows/${file}`))).toEqual([]);
    });
  }

  it("break-it: the CI file as it was before S2b (movable @v4 tags) is rejected", () => {
    const old = readRepoFile(".github/workflows/ci.yml").replace(/@[0-9a-f]{40} # v4\.4\.0/g, "@v4");
    const problems = lintWorkflow("ci.yml", old);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join("\n")).toMatch(/uses: actions\/checkout@v4" is not pinned/);
  });

  it("every pinned action carries its version in a comment (so Dependabot and humans can read it)", () => {
    for (const file of files) {
      const lines = readRepoFile(`.github/workflows/${file}`).split("\n").filter((l) => /^\s*-?\s*uses:\s*[\w.-]+\/[\w./-]+@[0-9a-f]{40}/.test(l));
      for (const l of lines) expect(l, `${file}: ${l.trim()}`).toMatch(/# v?\d+(\.\d+)*/);
    }
  });
});

describe("17.4 Dependabot", () => {
  const cfg = yaml.load(readRepoFile(".github/dependabot.yml")) as { version: number; updates: { "package-ecosystem": string; directory: string; schedule: { interval: string } }[] };

  it("watches GitHub Actions, npm, the Dockerfile and docker-compose, weekly", () => {
    expect(cfg.version).toBe(2);
    const ecos = cfg.updates.map((u) => u["package-ecosystem"]).sort();
    expect(ecos).toEqual(["docker", "docker-compose", "github-actions", "npm"]);
    for (const u of cfg.updates) {
      expect(u.directory).toBe("/");
      expect(u.schedule.interval).toBe("weekly");
    }
  });
});

describe("67 install from the lockfile only", () => {
  it("package-lock.json is committed and the Dockerfile and every workflow install with `npm ci` (never `npm install`)", () => {
    expect(listRepoFiles()).toContain("package-lock.json");
    const sources = [readRepoFile("Dockerfile"), ...readdirSync(path.join(repoRoot, ".github", "workflows")).map((f) => readRepoFile(`.github/workflows/${f}`))];
    for (const s of sources) {
      expect(s).not.toMatch(/^\s*(RUN|run:|-\s*run:)?\s*npm (install|i)\b/m);
    }
    expect(readRepoFile("Dockerfile")).toMatch(/RUN npm ci/);
  });
});

describe("S-135 F4: the M5 built-server gates (tests 58, 60, 64) run in CI, not only by hand", () => {
  const ci = readRepoFile(".github/workflows/ci.yml");
  const pkg = readRepoFile("package.json");

  it("the real ci.yml and package.json pass", () => {
    expect(lintM5BuiltChecks(ci, pkg)).toEqual([]);
  });

  it.each([
    ["the hosted gate with the real Docker build", "npm run check:hosted-gate -- --docker", /real Docker build/],
    ["the hosted gate canary", "npm run check:hosted-gate -- --canary", /hosted gate canary/],
    ["the built-server logging check", "npm run check:callback-logging\n", /built-server check/],
    ["the dev-server check", "npm run check:callback-logging -- --dev", /dev-server check/],
    ["the logging canary", "npm run check:callback-logging -- --canary", /logging canary/],
  ])("break-it: deleting the step for %s is reported", (_name, line, message) => {
    const mutated = ci.split("\n").map((l) => (l.trim() === `run: ${line.trim()}` ? l.replace("run: ", "run: echo removed # ") : l)).join("\n");
    expect(mutated).not.toBe(ci);
    expect(lintM5BuiltChecks(mutated, pkg).join("\n")).toMatch(message);
  });

  it("break-it: the clean build moved before the gate, or removed, is reported", () => {
    const removed = ci.replace("      - run: npm run build\n      - name: Built server", "      - run: echo no build\n      - name: Built server");
    expect(removed).not.toBe(ci);
    expect(lintM5BuiltChecks(removed, pkg).join("\n")).toMatch(/clean `npm run build`/);
  });

  it("break-it: a package.json script that points somewhere else is reported", () => {
    const bad = pkg.replace("node scripts/check-callback-logging.mjs", "node scripts/something-else.mjs");
    expect(bad).not.toBe(pkg);
    expect(lintM5BuiltChecks(ci, bad).join("\n")).toMatch(/check:callback-logging/);
  });

  it("break-it: a workflow with no such job at all is reported", () => {
    expect(lintM5BuiltChecks("name: x\non: push\njobs: {}\n", pkg).join("\n")).toMatch(/no job in ci\.yml runs/);
  });
});
