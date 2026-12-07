import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { listRepoFiles, readRepoFile, repoRoot } from "./repo";

/** Test 77a: every script that starts the Next.js server must bind to 127.0.0.1 only. Returns plain-words problems. */
export function lintPackageScripts(pkg: { scripts?: Record<string, string> }): string[] {
  const problems: string[] = [];
  const scripts = pkg.scripts ?? {};
  if (scripts.dev !== "next dev -H 127.0.0.1") problems.push(`"dev" must be exactly "next dev -H 127.0.0.1" (it is "${scripts.dev}")`);
  if (scripts.start !== "next start -H 127.0.0.1") problems.push(`"start" must be exactly "next start -H 127.0.0.1" (it is "${scripts.start}")`);
  for (const [name, cmd] of Object.entries(scripts)) {
    const startsServer = /\bnext\s+(dev|start)\b|\bnext-server\b|\.next\/standalone\/server\.js/.test(cmd);
    if (startsServer && !/(^|\s)(-H|--hostname)[ =]127\.0\.0\.1(\s|$)/.test(cmd)) {
      problems.push(`script "${name}" starts the Next.js server without -H 127.0.0.1 (the default is every network interface)`);
    }
  }
  return problems;
}

describe("77 (a) the scripts that start the server bind to 127.0.0.1", () => {
  const pkg = JSON.parse(readRepoFile("package.json")) as { scripts: Record<string, string> };

  it("the real package.json passes", () => {
    expect(lintPackageScripts(pkg)).toEqual([]);
  });

  it("break-it: the old scripts, an extra script, and a wildcard host all fail", () => {
    expect(lintPackageScripts({ scripts: { dev: "next dev", start: "next start -H 127.0.0.1" } }).join("\n")).toMatch(/"dev" must be exactly/);
    expect(lintPackageScripts({ scripts: { dev: "next dev -H 127.0.0.1", start: "next start" } }).join("\n")).toMatch(/"start" must be exactly/);
    const extra = lintPackageScripts({ scripts: { ...pkg.scripts, preview: "next start -p 4000" } });
    expect(extra.join("\n")).toMatch(/script "preview" starts the Next.js server without -H/);
    expect(lintPackageScripts({ scripts: { ...pkg.scripts, start: "next start -H 0.0.0.0" } }).join("\n")).toMatch(/"start" must be exactly/);
    expect(lintPackageScripts({ scripts: { ...pkg.scripts, lan: "next dev -H 0.0.0.0" } }).join("\n")).toMatch(/script "lan"/);
  });
});

describe("77 (c) the Docker path is unchanged: it listens on all interfaces INSIDE the container only", () => {
  const dockerfile = readRepoFile("Dockerfile");

  it("the image still sets HOSTNAME=0.0.0.0, runs `node server.js` and runs as the non-root `node` user", () => {
    expect(dockerfile).toMatch(/HOSTNAME=0\.0\.0\.0/);
    expect(dockerfile).toMatch(/^CMD \["node", "server\.js"\]$/m);
    expect(dockerfile).toMatch(/^USER node$/m);
  });
  // The compose side (web ports start with 127.0.0.1:, the database has no ports) is test 62h, in compose.test.ts.
});

describe("62f / 65 no NEXT_PUBLIC_ variable anywhere in the source (the allowlist is empty in M5)", () => {
  const ALLOWLIST: string[] = [];
  it("src, next.config.ts, Dockerfile, docker-compose.yml and .env.example never mention one", () => {
    const files = listRepoFiles().filter(
      (f) => (f.startsWith("src/") && /\.(ts|tsx|mts|js|mjs|json)$/.test(f) && !f.startsWith("src/repo-safety/")) || ["next.config.ts", "Dockerfile", "docker-compose.yml", ".env.example"].includes(f),
    );
    const hits: string[] = [];
    for (const f of files) {
      const text = readFileSync(path.join(repoRoot, f), "utf8");
      for (const m of text.matchAll(/NEXT_PUBLIC_[A-Z0-9_]+/g)) if (!ALLOWLIST.includes(m[0])) hits.push(`${f}: ${m[0]}`);
    }
    expect(hits).toEqual([]);
  });
});
