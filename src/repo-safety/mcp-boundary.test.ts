import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FORBIDDEN_FILES, FORBIDDEN_PATTERNS, MCP_BOUNDARY_RULES, MCP_ENTRY_DIRS, allSourceFiles, importsOfFile, isProviderFile, sourceFilesUnder, walkImports, type Edge } from "@/repo-safety/mcp-boundary";

// S-297 B2 (work/builder/mcp-design.md 4.3, 8.1 test 7, T4): the MCP code can never REACH the code that schedules, queues, signs in, reads a secret or runs a Server Action,
// through ANY chain of imports. This walks the full transitive runtime import graph (not just each file's own imports, which cannot work: drafts.ts, reused on purpose,
// imports human-only.ts, which imports the provider registry). The walker is a function of (root, entries, rules), so the negative controls below run it on a throwaway
// tree with deliberately bad files: the walker is proven to SEE what it must before the real tree's silence means anything.
const root = path.resolve(__dirname, "../..");
const entries = sourceFilesUnder(root, [...MCP_ENTRY_DIRS]);

// The pinned exception (design 4.3, rev2 N1): the provider modules ARE reachable, through exactly these edges, and the guarantee there is "never CALLED" (the T4 test of
// src/lib/mcp/never-calls-a-provider.int.test.ts). Today the X provider is not in this tree; when it merges, `src/providers/index.ts` gets more imports and THIS list grows by a
// reviewed edit. Any other edge into a provider module, or any new provider file in the reach, fails here until a person decides.
const PINNED_PROVIDER_FILES = [
  "src/lib/provider-http.ts",
  "src/providers/bluesky-errors.ts",
  "src/providers/bluesky.ts",
  "src/providers/capabilities.ts",
  "src/providers/index.ts",
  "src/providers/linkedin-config.ts",
  "src/providers/linkedin-errors.ts",
  "src/providers/linkedin-text.ts",
  "src/providers/linkedin.ts",
];
const PINNED_EDGES: Edge[] = [
  { from: "src/lib/alerts.ts", to: "src/lib/provider-http.ts" },
  { from: "src/lib/human-only.ts", to: "src/providers/capabilities.ts" },
  { from: "src/lib/human-only.ts", to: "src/providers/index.ts" },
];

describe("S-297 B2: the real tree (the day-one control: the pinned lists pass here)", () => {
  const real = walkImports(root, entries, MCP_BOUNDARY_RULES);

  it("the walk starts from every non-test MCP file, and reaches the files the tools reuse (the walk itself works)", () => {
    for (const must of ["src/app/api/mcp/route.ts", "src/lib/mcp/handler.ts", "src/lib/mcp/draft-write.ts", "src/lib/mcp/tools/create-drafts.ts"]) expect(entries, must).toContain(must);
    for (const reused of ["src/lib/drafts.ts", "src/lib/status-words.ts", "src/platforms/rules/index.ts", "src/lib/human-only.ts", "src/providers/index.ts"]) expect(real.reached, reused).toContain(reused);
    expect(real.reached.length).toBeGreaterThan(entries.length);
  });

  it("no forbidden file is reachable: not move-to-scheduled, the queue, the scheduler, post-view, check-by-hand, connection-resume, connections, crypto, platform-apps, auth, the worker, any Server Action module", () => {
    expect(real.forbidden, JSON.stringify(real.forbidden)).toEqual([]);
  });

  it("every dynamic import / require in the reach has a literal name, and every internal import resolves", () => {
    expect(real.nonLiteral).toEqual([]);
    expect(real.unresolved).toEqual([]);
  });

  it("the provider modules reached are EXACTLY the pinned ones, entered by EXACTLY the pinned edges", () => {
    expect(real.providersReached).toEqual(PINNED_PROVIDER_FILES);
    expect(real.edgesIntoProviders).toEqual(PINNED_EDGES);
  });

  it("each forbidden entry names something that exists today (a rename cannot silently empty the list)", () => {
    const files = allSourceFiles(root);
    for (const f of FORBIDDEN_FILES) expect(files, f).toContain(f);
    for (const pat of FORBIDDEN_PATTERNS) expect(files.filter((f) => pat.test(f)).length, String(pat)).toBeGreaterThan(0);
    // the pure schedule helpers are NOT forbidden: they are reused (status words, due-time constants)
    for (const ok of ["src/lib/schedule-policy.ts", "src/lib/schedule-time.ts", "src/lib/schedule-messages.ts"]) {
      expect(FORBIDDEN_FILES).not.toContain(ok);
      expect(FORBIDDEN_PATTERNS.some((r) => r.test(ok)), ok).toBe(false);
    }
  });

  it("the Server Action modules today are all caught by the patterns (the list of design rev2 N2, now including the MCP settings actions)", () => {
    const actions = ["src/app/actions.ts", "src/app/compose-actions.ts", "src/app/connect/actions.ts", "src/app/posts/[id]/check-actions.ts", "src/app/security-actions.ts", "src/app/settings-actions.ts", "src/app/mcp-actions.ts"];
    const files = allSourceFiles(root);
    for (const a of actions.filter((x) => files.includes(x))) expect(FORBIDDEN_FILES.includes(a) || FORBIDDEN_PATTERNS.some((r) => r.test(a)), a).toBe(true);
  });
});

// ---- the negative controls: the walker on a throwaway tree --------------------------------------------------------------------------------------------
function makeTree(extra: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), "mcp-boundary-"));
  const base: Record<string, string> = {};
  for (const f of FORBIDDEN_FILES) base[f] = "export const x = 1;\n";
  base["src/worker/jobs/publish.ts"] = "export const w = 1;\n";
  base["src/app/foo/actions.ts"] = '"use server";\nexport const a = 1;\n';
  base["src/app/foo/bar-actions.ts"] = '"use server";\nexport const a = 1;\n';
  base["src/providers/index.ts"] = "export const reg = {};\n";
  base["src/lib/provider-http.ts"] = "export const pf = 1;\n";
  base["src/lib/helper.ts"] = "export const h = 1;\n";
  Object.assign(base, extra);
  for (const [rel, src] of Object.entries(base)) {
    const full = path.join(dir, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, src);
  }
  return dir;
}
const walkTree = (extra: Record<string, string>) => {
  const dir = makeTree(extra);
  return walkImports(dir, sourceFilesUnder(dir, ["src/lib/mcp"]), MCP_BOUNDARY_RULES);
};
const forbiddenOf = (extra: Record<string, string>) => walkTree(extra).forbidden.map((f) => f.file);
const ENTRY = "src/lib/mcp/entry.ts";

describe("S-297 B2: negative controls (the walker sees each bad shape; an allowed shape passes)", () => {
  it("a clean entry that imports a harmless helper and the provider-free rules passes", () => {
    const r = walkTree({ [ENTRY]: 'import { h } from "@/lib/helper";\nexport const e = h;\n' });
    expect(r.forbidden).toEqual([]);
    expect(r.reached).toEqual(["src/lib/helper.ts", ENTRY]);
  });
  it("a direct import of move-to-scheduled fails; so does a chain of two helpers that ends there", () => {
    expect(forbiddenOf({ [ENTRY]: 'import { x } from "@/lib/move-to-scheduled";\nexport const e = x;\n' })).toEqual(["src/lib/move-to-scheduled.ts"]);
    const chain = walkTree({
      [ENTRY]: 'import "@/lib/one";\n',
      "src/lib/one.ts": 'import "@/lib/two";\n',
      "src/lib/two.ts": 'import "@/lib/queue";\n',
    });
    expect(chain.forbidden).toEqual([{ file: "src/lib/queue.ts", chain: [ENTRY, "src/lib/one.ts", "src/lib/two.ts", "src/lib/queue.ts"] }]);
  });
  it("post-view (which imports move-to-scheduled) fails in TWO hops: the Skeptic's example", () => {
    const r = walkTree({ [ENTRY]: 'import "@/lib/post-view";\n', "src/lib/post-view.ts": 'import { FROZEN_SQL } from "@/lib/move-to-scheduled";\nexport const p = FROZEN_SQL;\n' });
    expect(r.forbidden.map((f) => f.file).sort()).toEqual(["src/lib/move-to-scheduled.ts", "src/lib/post-view.ts"]);
  });
  it("every other door: queue, schedule, connections, crypto, auth, platform-apps, check-by-hand, connection-resume, the worker, a Server Action module (actions.ts and *-actions.ts), a check-actions module", () => {
    for (const target of ["src/lib/queue", "src/lib/schedule", "src/lib/connections", "src/lib/crypto", "src/lib/auth", "src/lib/platform-apps", "src/lib/check-by-hand", "src/lib/connection-resume", "src/worker/jobs/publish", "src/app/foo/actions", "src/app/foo/bar-actions", "src/app/posts/[id]/check-actions"]) {
      expect(forbiddenOf({ [ENTRY]: `import "@/${target.replace(/^src\//, "")}";\n` }), target).toEqual([`${target}.ts`]);
    }
  });
  it("relative paths, index files and .tsx files are followed", () => {
    expect(forbiddenOf({ [ENTRY]: 'import "../queue";\n' })).toEqual(["src/lib/queue.ts"]);
    expect(forbiddenOf({ [ENTRY]: 'import "./deep";\n', "src/lib/mcp/deep/index.ts": 'import "@/lib/view";\n', "src/lib/view.tsx": 'import "@/lib/schedule";\n' })).toEqual(["src/lib/schedule.ts"]);
  });
  it("type-only imports and exports are erased and pass; a value specifier next to type ones is an edge and fails", () => {
    const pass = (src: string) => expect(forbiddenOf({ [ENTRY]: src }), src).toEqual([]);
    const fail = (src: string) => expect(forbiddenOf({ [ENTRY]: src }), src).toEqual(["src/lib/move-to-scheduled.ts"]);
    pass('import type { X } from "@/lib/move-to-scheduled";\n');
    pass('import { type A, type B } from "@/lib/move-to-scheduled";\n');
    pass('export type { X } from "@/lib/move-to-scheduled";\n');
    pass('import type * as M from "@/lib/move-to-scheduled";\n');
    fail('import { type A, b } from "@/lib/move-to-scheduled";\n');
    fail('import d, { type A } from "@/lib/move-to-scheduled";\n');
    fail('import "@/lib/move-to-scheduled";\n');
    fail('export * from "@/lib/move-to-scheduled";\n');
    fail('export { b } from "@/lib/move-to-scheduled";\n');
    fail('export * as m from "@/lib/move-to-scheduled";\n');
    fail('import m = require("@/lib/move-to-scheduled");\n');
  });
  it("a dynamic import or require with a literal name is an edge; one with an expression is REPORTED (it cannot be analysed)", () => {
    expect(forbiddenOf({ [ENTRY]: 'export const f = () => import("@/lib/queue");\n' })).toEqual(["src/lib/queue.ts"]);
    expect(forbiddenOf({ [ENTRY]: 'const q = require("@/lib/queue");\nexport { q };\n' })).toEqual(["src/lib/queue.ts"]);
    expect(forbiddenOf({ [ENTRY]: "export const f = async () => { const x = await import(`@/lib/queue`); return x; };\n" })).toEqual(["src/lib/queue.ts"]);
    const r = walkTree({ [ENTRY]: 'export const f = (n: string) => import(n);\nexport const g = (n: string) => require("@/lib/" + n);\n' });
    expect(r.nonLiteral).toEqual([`${ENTRY}:1`, `${ENTRY}:2`]);
  });
  it("an import of a file that does not exist is REPORTED, not skipped", () => {
    const r = walkTree({ [ENTRY]: 'import "@/lib/does-not-exist";\n' });
    expect(r.unresolved).toEqual([{ from: ENTRY, spec: "@/lib/does-not-exist" }]);
  });
  it("an edge into a provider module is listed (so the pinned list notices a new one); a provider reached by a pinned-style edge is listed too", () => {
    const r = walkTree({ [ENTRY]: 'import "@/providers/index";\nimport "@/lib/provider-http";\n' });
    expect(r.edgesIntoProviders).toEqual([
      { from: ENTRY, to: "src/lib/provider-http.ts" },
      { from: ENTRY, to: "src/providers/index.ts" },
    ]);
    expect(r.providersReached).toEqual(["src/lib/provider-http.ts", "src/providers/index.ts"]);
    // and an edge that is NOT into the provider set is not listed
    expect(walkTree({ [ENTRY]: 'import "@/lib/helper";\n' }).edgesIntoProviders).toEqual([]);
  });
  it("the pinned lists would FAIL on that tree (the comparison the real-tree test makes is a real comparison)", () => {
    const r = walkTree({ [ENTRY]: 'import "@/providers/index";\n' });
    expect(r.edgesIntoProviders).not.toEqual(PINNED_EDGES);
    expect(r.providersReached).not.toEqual(PINNED_PROVIDER_FILES);
  });
  it("importsOfFile: packages are leaves (reported as specs, not followed), comments and strings do not count", () => {
    const { specs } = importsOfFile('// import "@/lib/queue"\nconst s = \'import("@/lib/queue")\';\nimport pg from "pg";\n/* require("@/lib/queue") */\n');
    expect(specs).toEqual(["pg"]);
    expect(isProviderFile("src/providers/bluesky.ts") && isProviderFile("src/lib/provider-http.ts") && !isProviderFile("src/lib/providers-note.ts")).toBe(true);
  });
});
