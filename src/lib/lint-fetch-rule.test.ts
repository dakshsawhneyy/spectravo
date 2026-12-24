import { describe, expect, it } from "vitest";
import { ESLint } from "eslint";

// N1 (M1 fix review): the 12 s timeout in providerFetch is only worth anything if it
// cannot be skipped. This test lints sample code under the real ESLint config and
// checks that a bare fetch in provider code is an ERROR.
const eslint = new ESLint({ cwd: process.cwd() });

async function problems(code: string, filePath: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages.filter((m) => m.severity === 2).map((m) => `${m.ruleId}: ${m.message}`);
}

const P = "src/providers/example.ts";

describe("lint rule: no bare fetch in provider code", () => {
  it.each([
    ["bare fetch", "export const f = () => fetch('https://x.test');"],
    ["fetch passed around", "export const f = fetch;"],
    ["globalThis.fetch", "export const f = () => globalThis.fetch('https://x.test');"],
    ["global.fetch", "export const f = () => global.fetch('https://x.test');"],
    ["window.fetch", "export const f = () => window.fetch('https://x.test');"],
    ["globalThis['fetch']", "export const f = () => globalThis['fetch']('https://x.test');"],
    ["destructured fetch", "export const { fetch: f } = globalThis;"],
    ["undici import", "import { request } from 'undici'; export const f = request;"],
    ["node-fetch import", "import nf from 'node-fetch'; export const f = nf;"],
    ["node:https import", "import https from 'node:https'; export const f = https;"],
    ["axios import", "import axios from 'axios'; export const f = axios;"],
  ])("rejects %s", async (_name, code) => {
    const errs = await problems(code, P);
    expect(errs.join("\n")).toMatch(/providerFetch/);
  }, 60_000);

  it("also covers the worker folder", async () => {
    const errs = await problems("export const f = () => fetch('https://x.test');", "src/worker/jobs/example.ts");
    expect(errs.join("\n")).toMatch(/providerFetch/);
  }, 60_000);

  // S-283 (analytics design test 25, S-234 N5): the analytics logic folder is inside the same fence.
  it("also covers src/lib/analytics (the planner and the ledger never call a platform)", async () => {
    for (const code of ["export const f = () => fetch('https://x.test');", "import { request } from 'undici'; export const f = request;", "export const f = () => globalThis.fetch('https://x.test');"]) {
      const errs = await problems(code, "src/lib/analytics/example.ts");
      expect(errs.join("\n"), code).toMatch(/providerFetch/);
    }
    expect(await problems("export const f = () => 1;", "src/lib/analytics/example.ts")).toEqual([]);
  }, 60_000);

  it("allows providerFetch", async () => {
    const errs = await problems(
      "import { providerFetch } from '@/lib/provider-http';\nexport const f = () => providerFetch('https://x.test');",
      P,
    );
    expect(errs).toEqual([]);
  }, 60_000);

  it("does not touch code outside the provider paths (providerFetch itself must call fetch)", async () => {
    const errs = await problems("export const f = () => fetch('https://x.test');", "src/lib/provider-http.ts");
    expect(errs).toEqual([]);
  }, 60_000);

  it("the real provider code is clean", async () => {
    const results = await eslint.lintFiles(["src/providers/**/*.ts", "src/worker/**/*.ts"]);
    const errs = results.flatMap((r) => r.messages.filter((m) => m.severity === 2).map((m) => `${r.filePath}: ${m.message}`));
    expect(errs).toEqual([]);
  }, 120_000);
});
