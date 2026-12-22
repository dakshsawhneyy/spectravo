import { describe, expect, it } from "vitest";
import { blockingAdvisories, evaluate, parseExceptions } from "../../scripts/audit-gate.mjs";
import { readRepoFile } from "./repo";

// Test 67 (the audit gate). `npm audit` itself needs the network and runs as its own CI step (npm run check:audit);
// these tests feed the gate hand-made audit answers.

const NOW = new Date("2026-12-07T12:00:00Z");
const audit = (advisories: { name: string; severity: string; ghsa: string; title?: string }[]) => ({
  auditReportVersion: 2,
  vulnerabilities: Object.fromEntries(
    advisories.map((a) => [
      a.name,
      { name: a.name, severity: a.severity, via: [{ source: 1, name: a.name, title: a.title ?? "Something bad", url: `https://github.com/advisories/${a.ghsa}`, severity: a.severity }] },
    ]),
  ),
  metadata: { vulnerabilities: {} },
});
const row = (id: string, expires: string, reason = "Not reachable: we never call the vulnerable function.") => `| ${id} | some-pkg | ${reason} | ${expires} |`;
const doc = (...rows: string[]) => `| Advisory | Package | Why | Expires |\n|---|---|---|---|\n${rows.join("\n")}\n`;

describe("67 the real exceptions file", () => {
  const text = readRepoFile("docs/security-exceptions.md");
  it("is well-formed, and no line has expired or is more than 90 days away", () => {
    const { problems } = parseExceptions(text);
    expect(problems).toEqual([]);
    expect(evaluate(audit([]), text, new Date()).failures).toEqual([]);
  });
});

describe("67 the gate (break-it)", () => {
  it("passes with no advisories", () => {
    expect(evaluate(audit([]), doc(), NOW)).toMatchObject({ ok: true, failures: [] });
  });

  it("FAILS on a high advisory and on a critical one", () => {
    const r = evaluate(audit([{ name: "left-pad", severity: "high", ghsa: "GHSA-aaaa-bbbb-cccc" }, { name: "evil", severity: "critical", ghsa: "GHSA-dddd-eeee-ffff" }]), doc(), NOW);
    expect(r.ok).toBe(false);
    expect(r.failures.join("\n")).toMatch(/HIGH GHSA-AAAA-BBBB-CCCC in left-pad/);
    expect(r.failures.join("\n")).toMatch(/CRITICAL GHSA-DDDD-EEEE-FFFF in evil/);
  });

  it("does not fail on moderate or low", () => {
    const r = evaluate(audit([{ name: "a", severity: "moderate", ghsa: "GHSA-aaaa-bbbb-cccc" }, { name: "b", severity: "low", ghsa: "GHSA-aaaa-bbbb-dddd" }]), doc(), NOW);
    expect(r.ok).toBe(true);
  });

  it("passes a high advisory that has an unexpired exception, and says so", () => {
    const r = evaluate(audit([{ name: "left-pad", severity: "high", ghsa: "GHSA-aaaa-bbbb-cccc" }]), doc(row("GHSA-aaaa-bbbb-cccc", "2027-02-01")), NOW);
    expect(r.ok).toBe(true);
    expect(r.notes.join()).toMatch(/excepted until 2027-02-01/);
  });

  it("FAILS when the exception has expired (a test fails on an expired line)", () => {
    const r = evaluate(audit([{ name: "left-pad", severity: "high", ghsa: "GHSA-aaaa-bbbb-cccc" }]), doc(row("GHSA-aaaa-bbbb-cccc", "2026-12-06")), NOW);
    expect(r.ok).toBe(false);
    expect(r.failures.join("\n")).toMatch(/EXPIRED on 2026-12-06/);
  });

  it("FAILS an expired line even when the advisory is gone (the file must be kept tidy)", () => {
    expect(evaluate(audit([]), doc(row("GHSA-aaaa-bbbb-cccc", "2026-01-01")), NOW).ok).toBe(false);
  });

  it("FAILS an exception that is more than 90 days away, one without a reason, one with a bad date", () => {
    expect(evaluate(audit([]), doc(row("GHSA-aaaa-bbbb-cccc", "2027-12-31")), NOW).failures.join()).toMatch(/more than 90 days/);
    expect(evaluate(audit([]), doc(row("GHSA-aaaa-bbbb-cccc", "2027-01-01", "ok")), NOW).failures.join()).toMatch(/real reason/);
    expect(evaluate(audit([]), doc(row("GHSA-aaaa-bbbb-cccc", "soon")), NOW).failures.join()).toMatch(/expiry must be a date/);
  });

  it("an exception for one advisory does not cover another", () => {
    const r = evaluate(audit([{ name: "x", severity: "high", ghsa: "GHSA-1111-2222-3333" }]), doc(row("GHSA-aaaa-bbbb-cccc", "2027-02-01")), NOW);
    expect(r.ok).toBe(false);
  });

  it("FAILS CLOSED when npm audit gave no usable answer", () => {
    for (const bad of [undefined, null, {}, { error: { summary: "ENOTFOUND registry.npmjs.org" } }, "oops"]) {
      expect(evaluate(bad, doc(), NOW).ok).toBe(false);
    }
  });

  it("finds an advisory that only shows up as a chain link (via a string) under the package it is about", () => {
    const chained = {
      vulnerabilities: {
        app: { name: "app", severity: "high", via: ["lib"] },
        lib: { name: "lib", severity: "high", via: [{ source: 9, name: "lib", title: "t", url: "https://github.com/advisories/GHSA-aaaa-bbbb-cccc", severity: "high" }] },
      },
    };
    expect(blockingAdvisories(chained).map((a: { id: string }) => a.id)).toEqual(["GHSA-AAAA-BBBB-CCCC"]);
  });
});
