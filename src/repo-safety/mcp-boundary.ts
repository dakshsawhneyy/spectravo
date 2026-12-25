// The import walker behind src/repo-safety/mcp-boundary.test.ts (S-297 B2; work/builder/mcp-design.md 4.3).
// Question it answers: starting from the MCP code, which files can be reached by ANY chain of runtime imports? If a file that schedules, queues, signs in, reads a
// secret or runs a Server Action is among them, an AI client's code could in principle call it, so the test fails. It is a FUNCTION of (root, entries, rules): the test
// runs it on the real tree and on a throwaway tree with deliberately bad files (negative controls), so the walker itself is proven to see what it must.
//
// What counts as an edge: `import x from "m"`, `import "m"`, `export ... from "m"` and `export * from "m"` (barrels), `import("m")` and `require("m")` with a string literal,
// `import x = require("m")`. NOT an edge: `import type ...`, `export type ... from`, and an import or export whose every specifier is marked `type` (erased at build time).
// A dynamic `import(expr)` / `require(expr)` that is not a string literal cannot be analysed: it is REPORTED, and the test fails on it.
// `@/x` is `src/x` (tsconfig `paths`). Packages (anything that is not relative and not `@/`) are leaves: `npm run check:audit` covers them.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

export type BoundaryRules = {
  /** Exact repo-relative paths (forward slashes) that must not be reachable. */
  forbiddenFiles: readonly string[];
  /** Patterns on repo-relative paths that must not be reachable (Server Action modules, the worker). */
  forbiddenPatterns: readonly RegExp[];
  /** The provider modules: reachable by named exception only (`isProvider`), and only through the pinned edges. */
  isProvider: (file: string) => boolean;
};

export type Edge = { from: string; to: string };
export type WalkResult = {
  /** Every internal file reached, repo-relative, sorted (entries included). */
  reached: string[];
  /** Forbidden files that were reached, each with the chain that reached it. */
  forbidden: Array<{ file: string; chain: string[] }>;
  /** `import(expr)` / `require(expr)` that is not a literal: `file:line`. */
  nonLiteral: string[];
  /** An internal specifier that resolved to no file. */
  unresolved: Array<{ from: string; spec: string }>;
  /** Edges from a file outside the provider set INTO it, sorted. */
  edgesIntoProviders: Edge[];
  /** The provider files that were reached, sorted. */
  providersReached: string[];
};

const EXT = [".ts", ".tsx"];
const norm = (p: string) => p.split(path.sep).join("/");

function resolveInternal(root: string, fromRel: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.join(root, "src", spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(root, path.dirname(fromRel), spec);
  else return null; // a package (or a node: builtin)
  const tries = [base, ...EXT.map((e) => base + e), ...EXT.map((e) => path.join(base, "index" + e))];
  for (const t of tries) if (existsSync(t) && statSync(t).isFile() && /\.(ts|tsx)$/.test(t)) return norm(path.relative(root, t));
  return "";
}

/** The runtime imports of one file (see the header for what counts). */
export function importsOfFile(src: string, fileName = "x.ts"): { specs: string[]; nonLiteral: number[] } {
  const sf = ts.createSourceFile(fileName, src, ts.ScriptTarget.Latest, true, fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const specs: string[] = [];
  const nonLiteral: number[] = [];
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const allTypeSpecifiers = (named: ts.NamedImportBindings | ts.NamedExportBindings | undefined): boolean =>
    !!named && (ts.isNamedImports(named) || ts.isNamedExports(named)) && named.elements.length > 0 && named.elements.every((e) => e.isTypeOnly);
  const visit = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const c = n.importClause;
      const typeOnly = !!c && (c.isTypeOnly || (!c.name && allTypeSpecifiers(c.namedBindings)));
      if (!typeOnly) specs.push(n.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(n) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
      if (!n.isTypeOnly && !allTypeSpecifiers(n.exportClause)) specs.push(n.moduleSpecifier.text);
    } else if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference) && ts.isStringLiteral(n.moduleReference.expression)) {
      if (!n.isTypeOnly) specs.push(n.moduleReference.expression.text);
    } else if (ts.isCallExpression(n) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === "require"))) {
      const a = n.arguments[0];
      if (a && (ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a))) specs.push(a.text);
      else nonLiteral.push(lineOf(n));
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return { specs, nonLiteral };
}

export function walkImports(root: string, entries: readonly string[], rules: BoundaryRules): WalkResult {
  const parent = new Map<string, string | null>();
  const queue: string[] = [];
  const nonLiteral: string[] = [];
  const unresolved: Array<{ from: string; spec: string }> = [];
  const edges: Edge[] = [];
  for (const e of entries) {
    parent.set(e, null);
    queue.push(e);
  }
  while (queue.length) {
    const file = queue.shift()!;
    const { specs, nonLiteral: nl } = importsOfFile(readFileSync(path.join(root, file), "utf8"), file);
    for (const l of nl) nonLiteral.push(`${file}:${l}`);
    for (const spec of specs) {
      const to = resolveInternal(root, file, spec);
      if (to === null) continue;
      if (to === "") {
        unresolved.push({ from: file, spec });
        continue;
      }
      edges.push({ from: file, to });
      if (!parent.has(to)) {
        parent.set(to, file);
        queue.push(to);
      }
    }
  }
  const chainOf = (f: string): string[] => {
    const c: string[] = [];
    for (let x: string | null | undefined = f; x; x = parent.get(x)) c.unshift(x);
    return c;
  };
  const reached = [...parent.keys()].sort();
  const forbidden = reached.filter((f) => rules.forbiddenFiles.includes(f) || rules.forbiddenPatterns.some((r) => r.test(f))).map((file) => ({ file, chain: chainOf(file) }));
  const providers = reached.filter(rules.isProvider);
  const into = new Map<string, Edge>();
  for (const e of edges) if (!rules.isProvider(e.from) && rules.isProvider(e.to)) into.set(`${e.from} -> ${e.to}`, e);
  return {
    reached,
    forbidden,
    nonLiteral: nonLiteral.sort(),
    unresolved,
    edgesIntoProviders: [...into.values()].sort((a, b) => (a.from + a.to).localeCompare(b.from + b.to)),
    providersReached: providers,
  };
}

/** Every non-test .ts/.tsx file under the given repo-relative directories. */
export function sourceFilesUnder(root: string, dirs: readonly string[]): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(path.join(root, d))) {
      const rel = `${d}/${n}`;
      if (statSync(path.join(root, rel)).isDirectory()) walk(rel);
      else if (/\.(ts|tsx)$/.test(n) && !/\.test\.(ts|tsx)$/.test(n)) out.push(rel);
    }
  };
  for (const d of dirs) if (existsSync(path.join(root, d))) walk(d);
  return out.sort();
}

/** Every non-test file of the tree (for "each forbidden entry matches a file today"). */
export function allSourceFiles(root: string): string[] {
  return sourceFilesUnder(root, ["src"]);
}

// ---- the rules (design 4.3, rev2 N1/N2) ---------------------------------------------------------------------------------------------------------------

/**
 * Forbidden anywhere in the graph. EXACT paths on purpose (a rename must make the self-check fail, not empty the list): `schedule-policy.ts`, `schedule-time.ts` and
 * `schedule-messages.ts` are pure and reused, and must not match. The first group is the doors to `scheduled` (design 4.3: `moveToScheduled` and every other writer of
 * `status = 'scheduled'` that a reader of the code found: `check-by-hand.ts`, `connection-resume.ts`, the worker's `settle.ts`), the second the secrets, the third the session.
 */
export const FORBIDDEN_FILES: readonly string[] = [
  "src/lib/move-to-scheduled.ts",
  "src/lib/queue.ts",
  "src/lib/schedule.ts",
  "src/lib/post-view.ts",
  "src/lib/check-by-hand.ts",
  "src/lib/connection-resume.ts",
  "src/lib/connections.ts",
  "src/lib/crypto.ts",
  "src/lib/platform-apps.ts",
  "src/lib/auth.ts",
  "src/app/posts/[id]/check-actions.ts",
];
/** The worker, and every Server Action module (a "use server" file is reachable from a browser with the owner's session and must never be reachable from MCP code). */
export const FORBIDDEN_PATTERNS: readonly RegExp[] = [/^src\/worker\//, /^src\/app\/(?:.+\/)?actions\.ts$/, /^src\/app\/(?:.+\/)?[^/]+-actions\.ts$/];
/** The provider modules: reachable by NAMED exception (the helpers drafts.ts and status/alerts reuse import them), and never CALLED (mcp-boundary.test.ts, T4). */
export const isProviderFile = (f: string): boolean => f.startsWith("src/providers/") || f === "src/lib/provider-http.ts";
export const MCP_BOUNDARY_RULES: BoundaryRules = { forbiddenFiles: FORBIDDEN_FILES, forbiddenPatterns: FORBIDDEN_PATTERNS, isProvider: isProviderFile };
/** Where the MCP code lives: every non-test file under these is an entry of the walk. */
export const MCP_ENTRY_DIRS = ["src/lib/mcp", "src/app/api/mcp"] as const;
