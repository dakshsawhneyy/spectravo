// S-249 (S-205 N1): nothing the repository ships may say the login has no rate limiting.
// It has: failed sign-ins are counted in buckets and refused when a bucket is full (src/lib/login-limit.ts, docs/security.md "Login rate limiting").
// S-204 F7 removed the false sentence from the README; the same sentence lived on in the compose file's comment, in the text a person sees on
// the Connect page for a public address, in the Connect docs, and in two code comments / a lint message. This test reads every shipped
// text file (not test files, which quote the sentence to forbid it) and fails on the old wording, so it cannot grow back.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { listRepoFiles, repoRoot } from "./repo";
import { lintCompose } from "./compose";
import { connectMessage } from "@/lib/oauth/messages";

/** Wordings that say the login is not rate limited (or is unprotected), whatever the surrounding sentence. */
const FALSE_WORDING: [string, RegExp][] = [
  ["'no rate limiting' (as in 'no rate limiting yet')", /\bno rate[ -]?limit/i],
  ["'rate limiting yet' / 'rate limiting ... planned'", /rate[ -]?limiting yet|rate[ -]?limiting \(planned/i],
  ["'not rate limited'", /\bnot rate[ -]?limited/i],
  ["'an unprotected login'", /unprotected login/i],
];

/** Files that ship or document the product: not the tests, not the generated or third-party folders, not the website package. */
function shippedTextFiles(): string[] {
  return listRepoFiles().filter(
    (f) =>
      !f.startsWith("website/") &&
      !f.startsWith("drizzle/") &&
      f !== "package-lock.json" &&
      !/\.test\.tsx?$/.test(f) &&
      (/\.(ts|tsx|md|yml|yaml|sh|mjs)$/.test(f) || f === "Dockerfile"),
  );
}

describe("S-249 (S-205 N1): no shipped text says the login has no rate limiting", () => {
  it("the scan really sees the places that carried the sentence (so an empty file list cannot pass)", () => {
    const files = shippedTextFiles();
    for (const f of ["docker-compose.yml", "README.md", "docs/connect-linkedin.md", "docs/security.md", "src/lib/oauth/messages.ts", "src/lib/oauth/origin.ts", "src/repo-safety/compose.ts"]) {
      expect(files, f).toContain(f);
    }
  });

  it("no shipped file (compose comment, docs, app text, code comments) uses the false wording", () => {
    const hits: string[] = [];
    for (const f of shippedTextFiles()) {
      const lines = readFileSync(path.join(repoRoot, f), "utf8").split("\n");
      lines.forEach((line, i) => {
        for (const [label, re] of FALSE_WORDING) if (re.test(line)) hits.push(`${f}:${i + 1} says ${label}: ${line.trim().slice(0, 140)}`);
      });
    }
    expect(hits).toEqual([]);
  });

  it("the text a person sees on Connect for a public address says what the login really has: failed sign-ins are rate limited, no password reset", () => {
    const text = connectMessage("non_loopback", "LinkedIn");
    expect(text).toMatch(/failed sign-ins are rate limited/);
    expect(text).toMatch(/no password reset/);
    expect(text).toContain("SSH tunnel");
    expect(text).toContain("Connect is blocked");
    for (const [label, re] of FALSE_WORDING) expect(text, label).not.toMatch(re);
  });

  it("the compose lint message for a port that is not 127.0.0.1 does not repeat the old sentence", () => {
    const compose = readFileSync(path.join(repoRoot, "docker-compose.yml"), "utf8");
    const problems = lintCompose(compose.replace('"127.0.0.1:${SPECTRAVO_PORT:-3000}:3000"', '"0.0.0.0:3000:3000"'));
    const mine = problems.filter((p) => p.includes("must start with 127.0.0.1:"));
    expect(mine).toHaveLength(1);
    for (const [label, re] of FALSE_WORDING) expect(mine[0], label).not.toMatch(re);
    expect(mine[0]).toMatch(/basic/); // it still says why: the login is basic, keep it on your own machine
  });

  it("the guard itself can see the old sentence (it is not a regex that matches nothing)", () => {
    for (const old of [
      "# 127.0.0.1 only: the login is basic (no rate limiting yet), so keep it on your own machine.",
      "its login has no rate limiting yet (planned for M8).",
      "Spectravo login has no rate limiting yet (M8)",
      'I accept an unprotected login',
      "the sign-in is not rate limited",
    ]) {
      expect(FALSE_WORDING.some(([, re]) => re.test(old)), old).toBe(true);
    }
    // ... and it lets the true wording through
    for (const ok of ["failed sign-ins are rate limited (see docs/security.md)", "## Login rate limiting", "Login rate limiting (S-136)"]) {
      expect(FALSE_WORDING.some(([, re]) => re.test(ok)), ok).toBe(false);
    }
  });
});
