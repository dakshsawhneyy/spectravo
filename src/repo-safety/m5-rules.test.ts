import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { appKeysReaderViolations, hostedImportViolations, modeRuleViolations, shippedSource, ssrfViolations, type SourceFile } from "./m5-rules";
import { repoRoot } from "./repo";

const H = ["hos", "ted"].join(""); // the other mode's name, built here so this file does not hold the literal
const f = (path: string, text: string): SourceFile => ({ path, text });
const real = shippedSource();

describe("the real source passes the three M5 rules", () => {
  it("sees the shipped source, tests and repo-safety excluded (so the checks below are not vacuous)", () => {
    expect(real.length).toBeGreaterThan(80);
    expect(real.some((s) => s.path.endsWith(".test.ts"))).toBe(false);
    expect(real.some((s) => s.path.startsWith("src/repo-safety/"))).toBe(false);
    expect(real.map((s) => s.path)).toEqual(expect.arrayContaining(["src/lib/deployment-mode.ts", "src/lib/platform-apps.ts", "src/lib/oauth/callback.ts"]));
  });

  it("test 57: SPECTRAVO_MODE is read in exactly one file, and the word for the other mode appears only there", () => {
    expect(modeRuleViolations(real)).toEqual([]);
    const code = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    const readers = real.filter((s) => /SPECTRAVO_MODE/.test(code(s.text))).map((s) => s.path);
    expect(readers).toEqual(["src/lib/deployment-mode.ts"]);
    expect(real.find((s) => s.path === "src/lib/deployment-mode.ts")!.text).toMatch(/env\.SPECTRAVO_MODE/);
  });

  it("test 59: the user's app keys are read and written only in src/lib/platform-apps.ts", () => {
    expect(appKeysReaderViolations(real)).toEqual([]);
    const touching = real.filter((s) => /\bplatform_apps\b|\bclient_secret_enc\b/.test(s.text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, ""))).map((s) => s.path);
    expect(touching.sort()).toEqual(["src/db/schema.ts", "src/lib/platform-apps.ts"]);
  });

  it("test 66: every providerFetch in the X / LinkedIn provider code and in src/lib/oauth is built from the fixed host table", () => {
    expect(ssrfViolations(real)).toEqual([]);
  });
});

describe("test 57 canary: the rule catches each way of breaking it", () => {
  it.each([
    ["a second file reading the variable", f("src/lib/feature.ts", "export const m = process.env.SPECTRAVO_MODE;")],
    ["a second file naming it in another way", f("src/app/page.tsx", "const k = 'SPECTRAVO_' + 'MODE'; const v = env['SPECTRAVO_MODE'];")],
    ["the other mode's literal in a feature file", f("src/lib/feature.ts", `if (x === "${H}") run();`)],
    ["the literal with single quotes", f("src/lib/feature.ts", `const m = '${H}';`)],
    ["the literal as a template", f("src/lib/feature.ts", `const m = \`${H}\`;`)],
    ["a feature asking deploymentMode()", f("src/lib/feature.ts", "import { deploymentMode } from '@/lib/deployment-mode'; if (deploymentMode() === 'selfhost') {}")],
    ["a feature branching on policy.mode", f("src/lib/feature.ts", "if (modePolicy().mode === 'selfhost') {}")],
    ["a feature comparing .mode", f("src/lib/feature.ts", "if (policy.mode !== 'selfhost') {}")],
  ])("catches %s", (_n, file) => {
    expect(modeRuleViolations([file]).length).toBeGreaterThan(0);
  });

  it("allows the literal under src/hosted/** and the mode file itself, and ignores comments", () => {
    expect(modeRuleViolations([f("src/hosted/entry.ts", `export const m = "${H}";`)])).toEqual([]);
    expect(modeRuleViolations([f("src/lib/deployment-mode.ts", `const x = "${H}"; env.SPECTRAVO_MODE`)])).toEqual([]);
    expect(modeRuleViolations([f("src/lib/feature.ts", `// SPECTRAVO_MODE is read in deployment-mode.ts, "${H}" is not here\n/* '${H}' */ export const a = 1;`)])).toEqual([]);
    // the word inside a longer string is not the literal ("a self-hosted install")
    expect(modeRuleViolations([f("src/lib/feature.ts", `export const a = "a self-${H} install";`)])).toEqual([]);
  });
});

describe("test 59 canary: the app-keys reader rule", () => {
  it.each([
    ["a SELECT on platform_apps", f("src/lib/other.ts", "pool.query('select * from platform_apps where workspace_id = $1')")],
    ["decrypting client_secret_enc", f("src/worker/jobs/publish.ts", "decrypt(row.client_secret_enc, 1, ctx)")],
    ["the drizzle table", f("src/lib/other.ts", "import { platformApps } from '@/db/schema'")],
    ["the camel-case column", f("src/app/x.ts", "row.clientSecretEnc")],
    ["an UPDATE", f("src/lib/other.ts", "update platform_apps set client_id = 'x'")],
  ])("catches %s", (_n, file) => {
    expect(appKeysReaderViolations([file]).length).toBe(1);
  });

  it("allows the one reader, the schema, and mentions in comments", () => {
    expect(appKeysReaderViolations([f("src/lib/platform-apps.ts", "select client_secret_enc from platform_apps"), f("src/db/schema.ts", "export const platformApps = 1")])).toEqual([]);
    expect(appKeysReaderViolations([f("src/lib/other.ts", "// goes through getAppCredentials, never platform_apps\nexport const a = 1;")])).toEqual([]);
  });
});

describe("test 66 canary: the SSRF rule", () => {
  const bad = (path: string, call: string) => ssrfViolations([f(path, `import { providerFetch } from "@/lib/provider-http";\nexport async function a(id: string, url: string, input: { link: string }) { return ${call}; }`)]);

  it.each([
    ["a variable", "providerFetch(url)"],
    ["a template of user input", "providerFetch(`https://api.x.com/2/users/${id}`)"],
    ["a user-supplied link", "providerFetch(input.link, { method: 'GET' })"],
    ["a concatenation", "providerFetch('https://api.x.com' + id)"],
    ["a hard-coded host (it must come from the table)", "providerFetch('https://api.x.com/2/tweets', { method: 'POST' })"],
    ["a nested call that hides a comma", "providerFetch(pick(a, b), { method: 'POST' })"],
  ])("catches %s in the X provider", (_n, call) => {
    expect(bad("src/providers/x.ts", call).length).toBe(1);
  });

  it.each(["src/providers/x-refresh.ts", "src/providers/linkedin.ts", "src/providers/linkedin-errors.ts", "src/lib/oauth/anything.ts", "src/lib/oauth/deep/er.ts"])("covers %s", (p) => {
    expect(bad(p, "providerFetch(url)").length).toBe(1);
  });

  it("does not look at Bluesky, the alerts code or tests (they have their own hosts)", () => {
    expect(bad("src/providers/bluesky.ts", "providerFetch(url)")).toEqual([]);
    expect(bad("src/lib/alerts.ts", "providerFetch(url)")).toEqual([]);
    expect(bad("src/providers/x.test.ts", "providerFetch(url)")).toEqual([]);
  });

  it.each([
    ["platformUrl", "providerFetch(platformUrl('x', 'api', '/2/tweets'), { method: 'POST' })"],
    ["a template that starts from platformUrl", "providerFetch(`${platformUrl('x', 'api')}/2/users/${id}/tweets`)"],
    ["the host table", "providerFetch(PLATFORM_HOSTS.x.token, { method: 'POST' })"],
    ["a multi-line call", "providerFetch(\n  platformUrl('linkedin', 'api', '/rest/posts'),\n  { method: 'POST', headers: { a: 'b' } },\n)"],
  ])("accepts %s", (_n, call) => {
    expect(bad("src/providers/x.ts", call)).toEqual([]);
  });
});

describe("test 60: the paid-mode folder cannot reach a self-host build", () => {
  it("the real source imports nothing from it (the folder does not exist in this build)", () => {
    expect(hostedImportViolations(real)).toEqual([]);
  });

  it("the build configuration keeps it out: .dockerignore lists it and tsconfig.json excludes it", () => {
    const ignore = readFileSync(path.join(repoRoot, ".dockerignore"), "utf8").split(/\r?\n/).map((l) => l.trim());
    expect(ignore).toContain("src/hosted");
    const ts = JSON.parse(readFileSync(path.join(repoRoot, "tsconfig.json"), "utf8")) as { exclude?: string[] };
    expect(ts.exclude).toContain("src/hosted");
  });

  it.each([
    ["an alias import", `import { x } from "@/hosted/plans";`],
    ["a relative import", `import x from "../hosted/plans";`],
    ["a path import", `import x from "src/hosted/plans";`],
    ["a dynamic import", `const m = await import("@/hosted/plans");`],
    ["require", `const m = require("../../hosted/x");`],
    ["a re-export", `export * from "@/hosted/plans";`],
    ["a side-effect import", `import "@/hosted/boot";`],
  ])("catches %s from a feature file", (_n, text) => {
    expect(hostedImportViolations([f("src/lib/feature.ts", text)]).length).toBe(1);
  });

  it("allows imports inside the folder itself, other words, and comments", () => {
    expect(hostedImportViolations([f("src/hosted/a.ts", `import { x } from "@/hosted/b";`)])).toEqual([]);
    expect(hostedImportViolations([f("src/lib/feature.ts", `import { x } from "@/lib/self-hosted-notes";\n// import y from "@/hosted/z";`)])).toEqual([]);
  });
});

// S-283 (analytics design 2.1a, test 25): rule 66 also covers the analytics reader for Bluesky's public host, which must use readUrl() / READ_HOSTS.
describe("test 66 canary: the SSRF rule covers the analytics reader (atproto-metrics.ts)", () => {
  const src = (path: string, call: string) =>
    ssrfViolations([f(path, `import { providerFetch } from "@/lib/provider-http";\nexport async function a(id: string, url: string) { return ${call}; }`)]);
  const P = "src/providers/atproto-metrics.ts";

  it.each([
    ["a literal address", "providerFetch('https://public.api.bsky.app/xrpc/app.bsky.feed.getPosts')"],
    ["a variable", "providerFetch(url, { method: 'GET' })"],
    ["a template of stored values", "providerFetch(`https://public.api.bsky.app/xrpc/x?actor=${id}`)"],
    ["the PDS address", "providerFetch(process.env.BLUESKY_SERVICE_URL + '/xrpc/x')"],
  ])("catches %s", (_n, call) => {
    expect(src(P, call).length).toBe(1);
  });

  it.each([
    ["readUrl", "providerFetch(readUrl('bluesky', '/xrpc/app.bsky.actor.getProfile', new URLSearchParams({ actor: id })), { method: 'GET' })"],
    ["a multi-line readUrl", "providerFetch(\n  readUrl('bluesky', '/xrpc/app.bsky.feed.getPosts', params),\n  { method: 'GET' },\n)"],
    ["the read host table", "providerFetch(READ_HOSTS.bluesky.appview)"],
  ])("accepts %s", (_n, call) => {
    expect(src(P, call)).toEqual([]);
  });

  it("[S-284 L4] covers every file named atproto-metrics*.ts (a second reader file cannot dodge it), not the Bluesky PUBLISHING provider (its own host rules) and not tests", () => {
    expect(src("src/providers/bluesky.ts", "providerFetch(url)")).toEqual([]);
    expect(src("src/providers/atproto-metrics.test.ts", "providerFetch(url)")).toEqual([]);
    expect(src("src/providers/atproto-metrics-extra.ts", "providerFetch(url)").length).toBe(1);
    expect(src("src/providers/atproto-metrics-v2.ts", "providerFetch(storedAddress)").length).toBe(1);
    expect(src("src/providers/atproto-metrics-v2.ts", "providerFetch(readUrl('bluesky', '/xrpc/x', params))")).toEqual([]);
  });
});

// [S-284 L4] The planner and the ledger never call a platform (the eslint comment in eslint.config.mjs): src/lib/analytics/** may not import
// provider-http or name providerFetch at all. The readers live in src/providers/atproto-metrics*.ts and are HANDED to the worker.
describe("[S-284 L4] test 66 canary: src/lib/analytics never calls a platform", () => {
  const a = (path: string, text: string) => ssrfViolations([f(path, text)]);
  it.each([
    ["an import of provider-http", `import { providerFetch } from "@/lib/provider-http";\nexport const x = 1;`],
    ["a call with a stored address", `import { providerFetch } from "@/lib/provider-http";\nexport const x = (storedAddress: string) => providerFetch(storedAddress, { method: "GET" });`],
    ["a call built from readUrl (allowed in the reader, not here)", `export const x = (u: string) => providerFetch(readUrl("bluesky", u, new URLSearchParams()));`],
    ["a relative import", `import { providerFetch } from "../provider-http";`],
    ["a dynamic import", `const m = await import("@/lib/provider-http");`],
  ])("catches %s in src/lib/analytics/", (_n, text) => {
    expect(a("src/lib/analytics/zz-probe.ts", text).length).toBeGreaterThan(0);
    expect(a("src/lib/analytics/deep/zz-probe.ts", text).length).toBeGreaterThan(0);
  });
  it("ignores comments, tests, and the same code outside the folder (the other rules apply there)", () => {
    expect(a("src/lib/analytics/read-plan.ts", `// never imports @/lib/provider-http, never calls providerFetch(\nexport const x = 1;`)).toEqual([]);
    expect(a("src/lib/analytics/read-plan.test.ts", `import { providerFetch } from "@/lib/provider-http";`)).toEqual([]);
    expect(a("src/lib/alerts.ts", `import { providerFetch } from "@/lib/provider-http";\nexport const x = (u: string) => providerFetch(u);`)).toEqual([]);
  });
  it("the real analytics folder is scanned (not vacuous) and holds none", () => {
    const own = real.filter((s) => s.path.startsWith("src/lib/analytics/"));
    expect(own.map((s) => s.path)).toEqual(expect.arrayContaining(["src/lib/analytics/read-plan.ts", "src/lib/analytics/read-state.ts", "src/lib/analytics/config.ts"]));
    expect(ssrfViolations(own)).toEqual([]);
  });
});

describe("test 66: the analytics reader is really under the rule", () => {
  it("atproto-metrics.ts is in the scanned source and every providerFetch in it is built from readUrl()", () => {
    const file = real.find((s) => s.path === "src/providers/atproto-metrics.ts");
    expect(file, "the reader file must be scanned or the rule is vacuous for it").toBeDefined();
    expect(file!.text).toMatch(/providerFetch\(\s*readUrl\(/);
    expect(ssrfViolations([file!])).toEqual([]);
  });
});
