import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// S-270 (design 8.1 test 9 and the SHALLOW part of 4.3). The MCP code is a small island: it may touch the database pool, its own files, node, `pg` types, the
// official SDK, zod and a short list of pure modules of the app, and nothing else. This reads the DIRECT imports of every non-test file under src/lib/mcp and of
// the route. The FULL transitive import graph (design 4.3, B2) is walked by src/repo-safety/mcp-boundary.test.ts (S-297, the slice that added the tools).
// What this guarantees: no session, no cookie, no env read (named exceptions, below), no print, and no import outside the allow-list below.
const root = path.resolve(__dirname, "../..");
const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(path.join(dir, n)).isDirectory() ? walk(path.join(dir, n)) : [path.join(dir, n)]));
const isTest = (f: string) => /\.test\.ts$/.test(f);
const files = [...walk(path.join(root, "src/lib/mcp")).filter((f) => f.endsWith(".ts") && !isTest(f)), path.join(root, "src/app/api/mcp/route.ts")];
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:'"`\w])\/\/.*$/gm, "$1");

/** Every module name a source text imports (static, `export ... from`, dynamic with a literal, require). A dynamic import of anything else is reported as `<non-literal>`. */
export function importsOf(src: string): string[] {
  const code = strip(src);
  const out: string[] = [];
  for (const m of code.matchAll(/\b(?:import|export)\b[^;'"`]*?\bfrom\s*["']([^"']+)["']/g)) out.push(m[1]);
  for (const m of code.matchAll(/\bimport\s*["']([^"']+)["']/g)) out.push(m[1]);
  for (const m of code.matchAll(/\b(?:import|require)\s*\(\s*(["'])([^"']+)\1\s*\)/g)) out.push(m[2]);
  for (const m of code.matchAll(/\b(?:import|require)\s*\(\s*(?!["'])/g)) out.push(`<non-literal>${m.index}`);
  return out;
}
// `@/lib/host-allow` (S-289 F1): the pure Host allow-list, which the route runs itself because /api/mcp is outside the proxy's matcher. It imports nothing.
// S-297 (M2) added: zod (the tools' input shapes), the schema's word lists, the platform rules, and the app's PURE or read-only modules the tools reuse:
// `drafts` (the composer's own validator and tab-row helpers, 1.3; it reaches the provider modules, which mcp-boundary.test.ts pins and says are never CALLED), the
// time and policy constants, and status-words (the pure half of the app's state words). Nothing that schedules, queues, signs in or holds a secret.
const ALLOWED = [
  /^node:/,
  /^pg$/,
  /^zod$/,
  /^@modelcontextprotocol\/server$/,
  /^@\/lib\/db$/,
  /^@\/db\/schema$/,
  /^@\/lib\/host-allow$/,
  /^@\/platforms\/rules$/,
  /^@\/lib\/(?:drafts|schedule-time|schedule-policy|retry-policy|missed-cause|status-words)$/,
  /^@\/lib\/mcp\/[\w/-]+$/,
  /^\.\/[\w-]+$/,
];
export const disallowed = (src: string) => importsOf(src).filter((i) => !ALLOWED.some((a) => a.test(i)));

describe("S-270 the MCP code is an island (direct imports, no print, no session, no env)", () => {
  it("finds the files (the scan itself works)", () => {
    const names = files.map((f) => path.relative(root, f).split(path.sep).join("/"));
    for (const must of ["src/lib/mcp/tokens.ts", "src/lib/mcp/authenticate.ts", "src/lib/mcp/handler.ts", "src/lib/mcp/run-call.ts", "src/lib/mcp/limits.ts", "src/lib/mcp/audit.ts", "src/lib/mcp/draft-write.ts", "src/lib/mcp/tools/index.ts", "src/lib/mcp/tools/create-drafts.ts", "src/app/api/mcp/route.ts"]) expect(names, must).toContain(must);
  });

  it("every direct import is on the allow-list: node, pg, the official server SDK, the database pool, other files of src/lib/mcp", () => {
    for (const f of files) expect(disallowed(readFileSync(f, "utf8")), path.relative(root, f)).toEqual([]);
  });

  it("no console call anywhere (the SDK's own logger is switched off in handler.ts)", () => {
    for (const f of files) expect(strip(readFileSync(f, "utf8")), path.relative(root, f)).not.toMatch(/\bconsole\s*\./);
  });

  it("no session, no cookie, no environment read, no next/headers: the token is the only credential and the caps are code constants", () => {
    for (const f of files) {
      const code = strip(readFileSync(f, "utf8"));
      const rel = path.relative(root, f);
      expect(code, rel).not.toMatch(/getCurrentUser|\bcookies\s*\(|next\/headers|next\/navigation/);
      // the named exceptions: authenticate.ts hands the environment to the Host allow-list, in exactly these two calls (S-289 F1); handler.ts hands it to the
      // link builder, in exactly this one call (S-297: APP_BASE_URL decides where open_url points). Nowhere else.
      const without = code.replace(/isAllowedHost\(request\.headers, process\.env\)/g, "").replace(/hostRefusedText\(process\.env\)/g, "").replace(/appBaseUrl\(process\.env\)/g, "");
      expect(without, `${rel}: no environment read except the named calls`).not.toMatch(/process\.env/);
      if (!["authenticate.ts", "handler.ts"].includes(path.basename(f))) expect(code, rel).not.toMatch(/process\.env/);
      if (path.basename(f) === "authenticate.ts") expect(code, rel).not.toMatch(/appBaseUrl\(process\.env\)/);
      if (path.basename(f) === "handler.ts") expect(code, rel).not.toMatch(/isAllowedHost\(|hostRefusedText\(/);
    }
  });

  it("the SDK's diagnostics are discarded, and its error callback does nothing (handler.ts)", () => {
    const code = strip(readFileSync(path.join(root, "src/lib/mcp/handler.ts"), "utf8"));
    expect(code).toMatch(/createMcpHandler\([^)]*\)[^;]*logger: \{\}[^;]*onerror: \(\) => \{\}/);
    expect(code).toMatch(/new McpServer\([^;]*logger: \{\}/);
  });

  describe("the scanner's own fixtures (a bad import must be seen)", () => {
    it("sees every import shape", () => {
      expect(importsOf('import a from "x";\nimport { b } from "y";\nexport * from "z";\nexport { c } from "w";\nimport "side";\nconst d = await import("lit");\nconst e = require("req");')).toEqual(["x", "y", "z", "w", "side", "lit", "req"]);
      expect(importsOf("const m = await import(name);")[0]).toMatch(/^<non-literal>/);
      expect(importsOf('// import x from "commented"\n/* import y from "blocked" */')).toEqual([]);
    });
    it("S-289: the exception for the environment is only those two calls (any other use of process.env in the island is found)", () => {
      const allowed = (src: string) => src.replace(/isAllowedHost\(request\.headers, process\.env\)/g, "").replace(/hostRefusedText\(process\.env\)/g, "").replace(/appBaseUrl\(process\.env\)/g, "");
      expect(allowed("if (!isAllowedHost(request.headers, process.env)) return x; new Response(hostRefusedText(process.env)); const b = appBaseUrl(process.env);")).not.toMatch(/process\.env/);
      for (const bad of ["const k = process.env.ENCRYPTION_KEY;", "const e = process.env;", "isAllowedHost(request.headers, process.env.X)", "hostRefusedText({ ...process.env })", "appBaseUrl({ ...process.env })", "appBaseUrl(process.env.APP_BASE_URL)"]) expect(allowed(bad), bad).toMatch(/process\.env/);
    });
    it("refuses the modules that would reach a session, a scheduler, a queue, a Server Action or a provider; accepts the island", () => {
      for (const bad of ["@/lib/auth", "@/lib/move-to-scheduled", "@/lib/queue", "@/lib/schedule", "@/lib/post-view", "@/lib/status", "@/lib/alerts", "@/lib/human-only", "@/lib/connections", "@/lib/crypto", "@/lib/platform-apps", "@/app/actions", "@/app/mcp-actions", "@/worker/index", "@/providers", "next/headers", "../lib/auth", "@/lib/mcp/../auth"]) {
        expect(disallowed(`import x from "${bad}";`), bad).toEqual([bad]);
      }
      for (const ok of ["node:crypto", "pg", "zod", "@modelcontextprotocol/server", "@/lib/db", "@/db/schema", "@/lib/host-allow", "@/platforms/rules", "@/lib/drafts", "@/lib/status-words", "@/lib/mcp/tokens", "@/lib/mcp/tools/index", "./limits"]) expect(disallowed(`import x from "${ok}";`), ok).toEqual([]);
      expect(disallowed("const m = await import(name);")).toHaveLength(1);
    });
  });
});

// S-297 (design 2.6, R5): a platform's own words for why a post failed (`publish_attempts.error_message`) never reach an AI client: no MCP file selects the column, and the one
// place the status words take it is given `null`. A behaviour test (cannot-publish / tools.int) sees only what is RETURNED; this sees what is SELECTED.
describe("S-297: publish_attempts.error_message is never selected by MCP code", () => {
  it("no non-test MCP file mentions the column, and the only errorMessage in the status-word input is the literal null", () => {
    const offenders: string[] = [];
    for (const f of files) {
      const code = strip(readFileSync(f, "utf8"));
      if (/error_message/i.test(code)) offenders.push(`${path.relative(root, f)}: error_message`);
      for (const m of code.matchAll(/errorMessage\s*:\s*([^,}\s]+)/g)) if (m[1] !== "null") offenders.push(`${path.relative(root, f)}: errorMessage: ${m[1]}`);
    }
    expect(offenders).toEqual([]);
  });
});
