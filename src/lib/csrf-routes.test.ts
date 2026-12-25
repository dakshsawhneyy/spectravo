import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

// A route handler is imported and CALLED below (with no session), so the headers/cookies it reads must be an empty jar.
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => ({ get: () => null }) }));

// S-249 (S-199 R1): a handler called with no cookie must refuse BEFORE it touches the database. Any use of the pool or of drizzle is recorded
// here and throws, so a route that writes first and checks the session after is caught even when it swallows the error (the record stays).
// (With no cookie, getCurrentUser() answers null without a query, so a correct handler never gets here.)
const dbTouches = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/db", () => {
  const touch = (what: string): never => {
    dbTouches.push(what);
    throw new Error(`the database was used: ${what}`);
  };
  return { getPool: () => touch("getPool()"), getDb: () => touch("getDb()") };
});

// S-136 step 2: the list of every state-changing entry point in docs/security.md must be the list the code really has.
// Scans src/app for (a) the exported functions of every "use server" file, (b) every route.ts method. A new action or route that is not
// in the table fails here; so does a row for something that no longer exists, a row that is not marked "covered", and an action that
// says "yes" for a session check without really calling getCurrentUser() and refusing when it answers nobody.
//
// WHAT THIS CAN AND CANNOT SEE (S-185 F2; docs/security.md repeats it):
//   * route.ts: the scanner reads the source text for `export [async] function METHOD`, `export const METHOD =`; ANY other export shape
//     (`export default`, `export { POST }`, `export * from`, a re-export) fails "the scanner sees every export" because its body could not be read.
//     A second, independent check imports every route module and compares its real exports with what the text scan found, and CALLS every
//     non-GET handler with no cookie: it must answer 401 or 403 (a handler that answers anything else, or throws, fails) AND must not have
//     touched the database (S-249, S-199 R1: a write before the refusal fails), and no database/write call may stand in the code before the check.
//     A route file may be route.ts, route.tsx, route.js, route.jsx, route.mjs or route.cjs (S-249, S-199 R2). Next serves .ts, .tsx, .js and .jsx with its default pageExtensions; .mjs and .cjs are read too as extra cover (S-280 L1).
//   * The session check in an action or a non-GET route must be `const x = await getCurrentUser(); if (!x) ...` (comments do not count).
//   * NOT seen: whether the `if (!x)` branch really refuses (the call-with-no-cookie test only runs route handlers, not Server Actions: those are
//     covered by their own int tests), and Server Actions exported in a shape other than `export async function` (Next requires that shape in a
//     "use server" file, which is why the text scan is enough there). A handler that is wrapped (`export const POST = withAuth(...)`) is found, but
//     its body is the wrapper call: the no-cookie call is what proves it. The no-cookie call also does not see a write that bypasses `@/lib/db`
//     (a route or helper with its own `pg` client) or one deferred past the answer (`setTimeout`) (S-280 L2; docs/security.md "Not seen").

const root = path.resolve(__dirname, "../..");
/** The one GET that writes (M5): the platform redirects the browser to it; the one-time `state` is its protection (see docs/security.md). */
const CALLBACK = "api/oauth/[platform]/callback/route.ts#GET";
/**
 * S-270: the one POST route that has NO session, on purpose: an AI client sends a bearer token, never a cookie. Named EXACTLY (not a folder, not a
 * pattern), like the callback above, and its form is pinned (MCP_SHAPE below): the handler must be `export async function POST(request: Request)` whose
 * FIRST statement is `const t = await authenticateMcp(request); if (!t.ok) ...`, so nothing (not even reading the body) happens before the token is checked.
 */
const MCP = "api/mcp/route.ts#POST";
const docs = readFileSync(path.join(root, "docs/security.md"), "utf8");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
const rel = (p: string) => path.relative(path.join(root, "src/app"), p).split(path.sep).join("/");
/** Every source extension Next can serve a route or an action from (S-249, S-199 R2: it serves route.js as well as route.ts). */
const SRC_EXT = "ts|tsx|js|jsx|mjs|cjs";
const ROUTE_FILE = new RegExp(`(^|/)route\\.(${SRC_EXT})$`);
/** A table key of a route handler, whatever the extension of its file: `api/x/route.ts#POST`, `api/x/route.js#POST`. */
const isRouteKey = (key: string) => new RegExp(`(^|/)route\\.(${SRC_EXT})#`).test(key);
const files = walk(path.join(root, "src/app")).filter((f) => new RegExp(`\\.(${SRC_EXT})$`).test(f));

type Found = { key: string; body: string };
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
/** Exports a route.ts may have besides its methods (Next's route segment config): they are not entry points. */
const ROUTE_CONFIG = new Set(["dynamic", "runtime", "revalidate", "fetchCache", "maxDuration", "preferredRegion", "dynamicParams"]);

type Mark = { name: string; index: number };
/**
 * The top-level exports of a source file that the scanner can READ: `export [async] function NAME`, `export const|let|var NAME`. `export type` and
 * `export interface` are skipped (no runtime value). Every other `export ...` line (default, `{ ... }`, `* from`, class, enum) is returned in
 * `unseen`: the scanner cannot tell where its body is, so a test fails on it instead of letting it pass unnoticed (S-185 F2).
 */
function exportMarks(src: string): { marks: Mark[]; unseen: string[] } {
  const marks: Mark[] = [];
  const unseen: string[] = [];
  for (const m of src.matchAll(/^export\b(.*)$/gm)) {
    const rest = m[1].trim();
    if (/^(type|interface)\b/.test(rest)) continue;
    const named = /^(?:async\s+)?function\s*\*?\s*(\w+)/.exec(rest) ?? /^(?:const|let|var)\s+(\w+)/.exec(rest);
    if (named) marks.push({ name: named[1], index: m.index! });
    else unseen.push(`export ${rest.slice(0, 60)}`);
  }
  return { marks, unseen };
}
const bodies = (src: string, marks: Mark[]) => marks.map((mk, i) => ({ name: mk.name, body: src.slice(mk.index, marks[i + 1]?.index ?? src.length) }));

/** Shapes the text scan could not read, and exports a route.ts may not have: each one is a failure to fix (or to teach the scanner). */
const unseenShapes: string[] = [];

function scan(): Found[] {
  const out: Found[] = [];
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    if (/^\s*["']use server["']/m.test(src.slice(0, 400))) {
      const { marks, unseen } = exportMarks(src);
      unseen.forEach((u) => unseenShapes.push(`${rel(f)}: ${u}`));
      for (const b of bodies(src, marks)) out.push({ key: `${rel(f)}#${b.name}`, body: b.body });
    }
    if (ROUTE_FILE.test(rel(f))) {
      const { marks, unseen } = exportMarks(src);
      unseen.forEach((u) => unseenShapes.push(`${rel(f)}: ${u}`));
      for (const b of bodies(src, marks)) {
        if (METHODS.includes(b.name)) out.push({ key: `${rel(f)}#${b.name}`, body: b.body });
        else if (!ROUTE_CONFIG.has(b.name)) unseenShapes.push(`${rel(f)}: export ${b.name} (a route.ts exports only methods and route config)`);
      }
    }
  }
  return out;
}

/** Comments do not count as a check: a `// TODO: getCurrentUser() later` or a block comment that names the call is not code. */
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:'"`\w])\/\/.*$/gm, "$1");
/** The pinned shape of the MCP route (S-270, design 3.3), applied to the comment-stripped body. The scanner's body STARTS at the `export` keyword. */
const MCP_SHAPE = /^\s*export\s+async\s+function\s+POST\s*\(\s*request\s*:\s*Request\s*\)\s*(?::\s*Promise<Response>\s*)?\{\s*(?:const|let)\s+(\w+)\s*=\s*await\s+authenticateMcp\(\s*request\s*\)\s*;?\s*if\s*\(\s*!\s*\1\.ok\s*\)/;
const authsFirst = (body: string) => MCP_SHAPE.test(stripComments(body));
/**
 * The shapes a real check has here, comments removed: the answer is bound AND refused on. (A) `const x = await getCurrentUser(); if (!x) ...` or
 * (B) `const x = await getCurrentUser(); const s = x ? await context(x) : null; if (!s) ...` (security-actions.ts). `void getCurrentUser()`, a bound
 * name that is never refused on, or a comment are not checks.
 */
const checksSession = (body: string) => {
  const code = stripComments(body);
  const a = /(?:const|let)\s+(\w+)\s*=\s*await\s+getCurrentUser\(\)\s*;?\s*if\s*\(\s*!\s*\1\s*\)/.test(code);
  const b = /(?:const|let)\s+(\w+)\s*=\s*await\s+getCurrentUser\(\)\s*;?\s*(?:const|let)\s+(\w+)\s*=\s*\1\s*\?[^;]*:\s*null\s*;?\s*if\s*\(\s*!\s*\2\s*\)/.test(code);
  return a || b;
};

/**
 * S-249 (S-199 R1): the first thing a handler may do is the session check. What stands in the code BEFORE `await getCurrentUser()` must not use the
 * database, send a job, call out, or write a file: returns the first such word it finds, or null. (A `getCurrentUser()` the code does not
 * even have is reported as "no session check" so the answer is never a silent null.) Comments are removed first.
 */
const SIDE_EFFECT = /\b(getPool|getDb|boss|fetch|writeFile|writeFileSync|appendFile|unlink|spawn|execFile)\b|\.(query|connect|insert|update|delete|send|execute)\(|insert\s+into|delete\s+from|update\s+\w+\s+set/;
const sideEffectBeforeCheck = (body: string): string | null => {
  const code = stripComments(body);
  const at = code.search(/await\s+getCurrentUser\(\)/);
  if (at < 0) return "no session check";
  return SIDE_EFFECT.exec(code.slice(0, at))?.[0] ?? null;
};

/**
 * S-295 N1 (S-249, S-199 R1; the MCP merge had cut it down to the first half): what EVERY real non-GET route handler must do, as a list of problems (empty = fine).
 * (1) it checks the session (`checksSession`); (2) nothing stands before that check that uses the database, a job queue or the network (`sideEffectBeforeCheck`).
 * The one named MCP route is left out: it has no session, and its bearer-token shape is pinned by `authsFirst` (nothing at all may come before the token).
 */
const routeSessionProblems = (list: Found[]): string[] =>
  list
    .filter((x) => isRouteKey(x.key) && !x.key.endsWith("#GET") && x.key !== MCP)
    .flatMap((f) => {
      const out: string[] = [];
      if (!checksSession(f.body)) out.push(`${f.key}: no session check`);
      const before = sideEffectBeforeCheck(f.body);
      if (before !== null && before !== "no session check") out.push(`${f.key}: nothing may use the database, a job queue or the network before the session check (found: ${before})`);
      return out;
    });

type Row = { key: string; kind: string; session: string; csrf: string };
function table(): Row[] {
  const section = docs.slice(docs.indexOf("## CSRF: every route"));
  return section
    .split("\n")
    .filter((l) => /^\| `[^`]+#\w+`/.test(l))
    .map((l) => {
      const c = l.split("|").slice(1, -1).map((s) => s.trim());
      return { key: c[0].replace(/`/g, ""), kind: c[1], session: c[3], csrf: c[4] };
    });
}

describe("S-136 CSRF route inventory", () => {
  const found = scan();
  const rows = table();

  it("finds the entry points (the scan itself works: 32 Server Actions, 4 route handlers today)", () => {
    expect(found.filter((f) => f.key.includes("actions.ts#"))).toHaveLength(32);
    expect(found.filter((f) => isRouteKey(f.key))).toHaveLength(4);
  });

  it("every action and route handler in the code is listed in docs/security.md", () => {
    const listed = new Set(rows.map((r) => r.key));
    expect(found.map((f) => f.key).filter((k) => !listed.has(k))).toEqual([]);
  });

  it("every row of the table is something that exists", () => {
    const real = new Set(found.map((f) => f.key));
    expect(rows.map((r) => r.key).filter((k) => !real.has(k))).toEqual([]);
  });

  it("every row says how CSRF is handled: covered, or 'not needed: read-only' for a GET (the OAuth callback is the one named GET that writes: 'not needed: one-time state')", () => {
    for (const r of rows) {
      const isGet = r.key.endsWith("#GET");
      if (r.key === CALLBACK) {
        expect(/^not needed: one-time `state`/.test(r.csrf), r.key).toBe(true);
        continue;
      }
      // S-289 F1: the MCP route is outside the proxy (its body would otherwise be buffered before the route runs); its row says the ROUTE covers it, and
      // csrf.test.ts pins the matcher exception and the route's own first step (the Host check).
      const want = r.key === MCP ? /^covered: the route itself/ : /^covered: proxy/;
      expect(isGet ? /^not needed: read-only/.test(r.csrf) : want.test(r.csrf), r.key).toBe(true);
    }
    // ...and the exception is used by that GET only, and that GET really does consume a state before it does anything (so the row is not a lie)
    expect(rows.filter((r) => r.csrf.startsWith("not needed: one-time")).map((r) => r.key)).toEqual([CALLBACK]);
    const src = readFileSync(path.join(root, "src/lib/oauth/callback.ts"), "utf8");
    expect(src).toMatch(/consumeState\(getPool\(\), \{ state: input\.state, workspaceId, userId, platform/);
  });

  it("a GET handler really only reads (no insert/update/delete/enqueue in its body); the callback is the named exception and its writing is in callback.ts, behind the state", () => {
    for (const f of found.filter((x) => x.key.endsWith("#GET") && x.key !== CALLBACK)) {
      expect(/\.(insert|update|delete)\(|\bboss\.send\(|insert into|delete from|update \w+ set/i.test(f.body), f.key).toBe(false);
    }
    expect(found.some((f) => f.key === CALLBACK)).toBe(true);
  });

  it("an action whose row says the session is checked really checks it: `const x = await getCurrentUser(); if (!x) ...`, in code, not in a comment", () => {
    for (const r of rows.filter((x) => x.kind === "Server Action")) {
      const body = found.find((f) => f.key === r.key)!.body;
      if (r.session.startsWith("yes")) expect(checksSession(body), r.key).toBe(true);
    }
  });

  // S-184 item 1 (S-136 F1): /api/hello was a POST route anybody who could reach the port could call (queued a job, read the log). The rule
  // that closes the class, not only that route: a route handler that is not a plain read must check the session.
  it("every route handler that is not a GET checks the session (a write route with no session check is found, in every export shape the scanner can read) - except the one named MCP route, which must check its bearer token FIRST", () => {
    // S-295 N1: BOTH halves of S-249 for every non-GET route but the MCP one: the session is checked, and nothing uses the database, a job queue or the network before it
    expect(routeSessionProblems(found)).toEqual([]);
    const mcp = found.find((f) => f.key === MCP);
    expect(mcp, "the MCP route exists").toBeDefined();
    expect(authsFirst(mcp!.body), "api/mcp/route.ts#POST starts with `const t = await authenticateMcp(request); if (!t.ok) ...`").toBe(true);
    expect(checksSession(mcp!.body), "...and it never touches the session: the token is the only credential there").toBe(false);
    expect(stripComments(mcp!.body)).not.toMatch(/getCurrentUser|cookies\(|\.cookies\b/);
  });

  it("the only route handlers that skip the session are the public health check, the OAuth callback (one-time state) and the MCP route (bearer token): nothing else is open", () => {
    const open = rows.filter((r) => isRouteKey(r.key) && !r.session.startsWith("yes")).map((r) => r.key);
    expect(open.sort()).toEqual(["api/health/route.ts#GET", MCP]);
    for (const f of found.filter((x) => isRouteKey(x.key) && x.key !== "api/health/route.ts#GET" && x.key !== CALLBACK && x.key !== MCP)) expect(checksSession(f.body), f.key).toBe(true);
    // the exception is for that exact handler: no other file or method may carry the bearer shape in place of a session check
    expect(found.filter((f) => f.key !== MCP && authsFirst(f.body)).map((f) => f.key)).toEqual([]);
  });

  // S-270 (design 3.3, S-226 N5): the pinned shape, with the shapes that must NOT pass. A handler that reads the body, or does anything else, before the
  // token is checked, or that binds the answer and never refuses on it, is not the pinned form.
  describe("the pinned shape of the MCP route (fixtures)", () => {
    const head = "export async function POST(request: Request) {\n";
    const good = `${head}  const t = await authenticateMcp(request);\n  if (!t.ok) return refuse(t);\n  return serve(request, t.token);\n}`;
    it("passes the real form, with comments between the parts, `let`, and a Promise<Response> return type", () => {
      expect(authsFirst(good)).toBe(true);
      expect(authsFirst(good.replace("const t", "let t"))).toBe(true);
      expect(authsFirst(good.replace("Request) {", "Request): Promise<Response> {"))).toBe(true);
      expect(authsFirst(`${head}  // first the token\n  const t = await authenticateMcp(request); /* only then the body */\n  if (!t.ok) return refuse(t);\n}`)).toBe(true);
      expect(authsFirst(good.replace(/\bt\b/g, "who"))).toBe(true);
    });
    it("fails every shape that does anything before the token is checked, or does not refuse on the answer", () => {
      const bad: [string, string][] = [
        ["reads the body first", `${head}  const body = await request.json();\n  const t = await authenticateMcp(request);\n  if (!t.ok) return refuse(t);\n}`],
        ["reads the text first", `${head}  await request.text();\n  const t = await authenticateMcp(request);\n  if (!t.ok) return refuse(t);\n}`],
        ["touches request.body first", `${head}  const b = request.body;\n  const t = await authenticateMcp(request);\n  if (!t.ok) return refuse(t);\n}`],
        ["clones and reads first", `${head}  const j = await request.clone().json();\n  const t = await authenticateMcp(request);\n  if (!t.ok) return refuse(t);\n}`],
        ["binds but never refuses", `${head}  const t = await authenticateMcp(request);\n  return serve(request, t);\n}`],
        ["refuses on another name", `${head}  const t = await authenticateMcp(request);\n  if (!other.ok) return refuse(t);\n}`],
        ["a statement between the bind and the refusal", `${head}  const t = await authenticateMcp(request);\n  log(t);\n  if (!t.ok) return refuse(t);\n}`],
        ["the SDK's usual wrapper", "export const POST = createMcpHandler(() => server);"],
        ["the pattern only in a comment", `${head}  // const t = await authenticateMcp(request); if (!t.ok) return refuse(t);\n  return serve(request);\n}`],
        ["a second parameter", "export async function POST(request: Request, ctx: unknown) {\n  const t = await authenticateMcp(request);\n  if (!t.ok) return refuse(t);\n}"],
        ["the session first", `${head}  const u = await getCurrentUser();\n  const t = await authenticateMcp(request);\n  if (!t.ok) return refuse(t);\n}`],
      ];
      for (const [name, body] of bad) expect(authsFirst(body), name).toBe(false);
    });
  });

  it("api/hello is gone: no folder, no row in docs/security.md, and nothing in the repo posts to it", () => {
    expect(found.some((f) => f.key.startsWith("api/hello/"))).toBe(false);
    expect(rows.some((r) => r.key.startsWith("api/hello/"))).toBe(false);
    expect(files.some((f) => rel(f).startsWith("api/hello/"))).toBe(false);
    for (const script of ["scripts/smoke.sh", "scripts/check-built-app.mjs", ".github/workflows/ci.yml"]) expect(readFileSync(path.join(root, script), "utf8"), script).not.toContain("api/hello");
  });

  it("every Server Action that does NOT check the session is one of the three account actions (nothing else may skip the check)", () => {
    const withoutCheck = found.filter((f) => f.key.includes("actions.ts#") && !checksSession(f.body)).map((f) => f.key.split("#")[1]);
    expect(withoutCheck.sort()).toEqual(["loginAction", "logoutAction", "setupAction"]);
  });

  // S-185 F2: the part of the class the text scan alone could not see.
  it("the scanner sees every export: no `export default`, `export { X }`, `export * from` or other shape it cannot read in an action file or a route.ts, and a route.ts exports only methods and route config", () => {
    expect(unseenShapes).toEqual([]);
  });

  const modules = import.meta.glob("../app/**/route.{ts,tsx,js,jsx,mjs,cjs}") as Record<string, () => Promise<Record<string, unknown>>>;
  const routeRel = (k: string) => k.replace("../app/", "");

  it("what each route module REALLY exports (it is imported) is exactly what the text scan found: nothing is hidden from the table", async () => {
    expect(Object.keys(modules).length).toBe(files.filter((f) => ROUTE_FILE.test(rel(f))).length);
    for (const [k, load] of Object.entries(modules)) {
      const real = Object.keys(await load()).filter((n) => METHODS.includes(n)).sort();
      const text = found.filter((f) => f.key.startsWith(`${routeRel(k)}#`)).map((f) => f.key.split("#")[1]).sort();
      expect(text, `${routeRel(k)}: methods the text scan found vs methods the module exports`).toEqual(real);
    }
  });

  it("every route handler that is not a GET, called with no cookie at all, answers 401 or 403 (does not run, does not throw, does not answer 200) and has not touched the database", async () => {
    for (const [k, load] of Object.entries(modules)) {
      const mod = await load();
      for (const m of METHODS.filter((x) => x !== "GET" && x !== "HEAD" && typeof mod[x] === "function")) {
        let status: number | string;
        dbTouches.length = 0;
        try {
          const res = (await (mod[m] as (r: Request, c: unknown) => Promise<Response>)(new Request(`http://localhost:3000/${routeRel(k)}`, { method: m, headers: { host: "localhost:3000" } }), { params: Promise.resolve({ platform: "x" }) })) as Response;
          status = res.status;
        } catch (e) {
          status = `threw: ${(e as Error).message.slice(0, 80)}`;
        }
        // S-199 R1: "0 rows written" is what the Skeptic's fix suggestion asked for. With no cookie a correct handler never reaches the database at all.
        expect(dbTouches, `${routeRel(k)}#${m} with no cookie used the database BEFORE it refused (a write ahead of the session check)`).toEqual([]);
        expect([401, 403], `${routeRel(k)}#${m} with no cookie answered ${status}`).toContain(status);
      }
    }
  });

  // The helpers themselves: each way the Skeptic (S-185 K1c, K1d, K2b, K2c) and others could add a route that the old scan did not see.
  describe("the scanner's own helpers (fixtures: a route nobody can see by the old regex must be seen, a fake check must not pass)", () => {
    it("S-249 R2: a route file is route.ts, .tsx, .js or .jsx (what Next serves) or .mjs or .cjs (read as extra cover, Next does not serve them), and nothing else", () => {
      for (const ok of ["api/ping/route.js", "route.ts", "api/a/b/route.tsx", "api/x/route.jsx", "api/x/route.mjs", "api/x/route.cjs"]) expect(ROUTE_FILE.test(ok), ok).toBe(true);
      for (const no of ["api/ping/reroute.js", "api/ping/route.json", "api/ping/route.test.ts", "api/ping/route.d.ts", "api/ping/routes.js"]) expect(ROUTE_FILE.test(no), no).toBe(false);
      expect(isRouteKey("api/ping/route.js#POST")).toBe(true);
      expect(isRouteKey("api/export/route.ts#GET")).toBe(true);
      expect(isRouteKey("settings/actions.ts#saveAction")).toBe(false);
    });

    it("S-249 R1: a database or write call BEFORE the session check is found; one after it, or in a comment, is not", () => {
      const checkThenWrite = "export async function POST() {\n  const user = await getCurrentUser();\n  if (!user) return new Response('no', { status: 401 });\n  await getPool().query('insert into hello_log (message) values ($1)', ['x']);\n  return new Response('ok');\n}";
      expect(sideEffectBeforeCheck(checkThenWrite)).toBeNull();
      const writeThenCheck = "export async function POST() {\n  await getPool().query('insert into hello_log (message) values ($1)', ['x']);\n  const user = await getCurrentUser();\n  if (!user) return new Response('no', { status: 401 });\n  return new Response('ok');\n}";
      expect(sideEffectBeforeCheck(writeThenCheck)).toBe("getPool");
      expect(sideEffectBeforeCheck("export async function POST() {\n  await boss.send('job', {});\n  const user = await getCurrentUser();\n  if (!user) return refuse();\n}")).toBe("boss");
      expect(sideEffectBeforeCheck("export async function POST(req: Request) {\n  await db.insert(t).values({});\n  const user = await getCurrentUser();\n  if (!user) return refuse();\n}")).toBe(".insert(");
      expect(sideEffectBeforeCheck("export async function POST() {\n  // getPool().query('insert into x') comes later, after the check\n  const user = await getCurrentUser();\n  if (!user) return refuse();\n}")).toBeNull();
      expect(sideEffectBeforeCheck("export async function POST() {\n  await write();\n}")).toBe("no session check");
    });

    // S-295 N1 (Skeptic S-290, mutant Y1): the S-249 rule "nothing before the session check" was applied to every real route in a loop that the MCP merge
    // reduced to the first half (checksSession only), so a new POST route that called out before its check was green. The rule now lives in ONE helper
    // that the real routes go through, and these fixtures run THAT helper, so dropping the second half fails here even while no real route breaks it.
    it("S-295 N1: routeSessionProblems finds a non-GET route that uses the network, the database or a job queue before its session check, and one with no check; it leaves the GETs and the one named MCP route alone", () => {
      const refuse = "  const user = await getCurrentUser();\n  if (!user) return new Response('no', { status: 401 });\n";
      const post = (before: string, after = "") => ({ key: "api/zz/route.ts#POST", body: `export async function POST(request: Request) {\n${before}${refuse}${after}  return new Response('ok');\n}` });
      // clean: the check is first; what comes after it may do anything
      expect(routeSessionProblems([post("")])).toEqual([]);
      expect(routeSessionProblems([post("", "  await getPool().query('select 1');\n  await fetch('http://x');\n")])).toEqual([]);
      // the Skeptic's Y1: a call-out, then the check
      expect(routeSessionProblems([post("  await fetch('http://127.0.0.1:9/notify');\n")])).toEqual([expect.stringContaining("api/zz/route.ts#POST: nothing may use the database, a job queue or the network before the session check (found: fetch)")]);
      expect(routeSessionProblems([post("  await getPool().query('insert into hello_log (message) values ($1)', ['x']);\n")])).toEqual([expect.stringContaining("found: getPool")]);
      expect(routeSessionProblems([post("  await boss.send('job', {});\n")])).toEqual([expect.stringContaining("found: boss")]);
      // no session check at all
      expect(routeSessionProblems([{ key: "api/zz/route.ts#DELETE", body: "export async function DELETE() {\n  return new Response('ok');\n}" }])).toEqual([expect.stringContaining("api/zz/route.ts#DELETE: no session check")]);
      // every other HTTP method and every file name is held to it too; a Server Action key is not a route (its own rule is the action test)
      for (const m of ["PUT", "PATCH", "DELETE", "OPTIONS"]) expect(routeSessionProblems([{ key: `api/zz/route.js#${m}`, body: post("  await fetch('http://x');\n").body }]), m).toHaveLength(1);
      expect(routeSessionProblems([{ key: "settings/actions.ts#saveAction", body: post("  await fetch('http://x');\n").body }])).toEqual([]);
      // a GET is the read rule's business, and the one named MCP route has the bearer shape's rule (authsFirst), not a session
      expect(routeSessionProblems([{ key: "api/zz/route.ts#GET", body: "export async function GET() {\n  await fetch('http://x');\n}" }])).toEqual([]);
      expect(routeSessionProblems([{ key: MCP, body: "export async function POST(request: Request) {\n  await fetch('http://x');\n}" }])).toEqual([]);
      // ...but ANOTHER route that merely sits next to it is not excused, and neither is a list with a clean and a bad route together
      expect(routeSessionProblems([post(""), { key: "api/mcp/other/route.ts#POST", body: post("  await fetch('http://x');\n").body }])).toHaveLength(1);
    });

    const seen = (src: string) => {
      const { marks, unseen } = exportMarks(src);
      return { names: marks.map((m) => m.name), unseen };
    };
    it("sees every readable export shape and reports every unreadable one", () => {
      expect(seen("export async function POST(r: Request) {}")).toEqual({ names: ["POST"], unseen: [] });
      expect(seen("export function POST() {}").names).toEqual(["POST"]); // K1d: not async
      expect(seen("export const POST = async () => {};").names).toEqual(["POST"]); // K1c: arrow function
      expect(seen("export const POST = withAuth(async () => {});").names).toEqual(["POST"]);
      expect(seen("export const dynamic = 'force-dynamic';\nexport async function GET() {}").names).toEqual(["dynamic", "GET"]);
      expect(seen("export type Row = {};\nexport interface X {}").names).toEqual([]);
      for (const bad of ["export default async function () {}", "export { POST } from './impl';", "export { POST };", "export * from './impl';", "export class X {}"]) {
        expect(seen(bad).unseen, bad).toHaveLength(1);
      }
    });

    it("a real check is `const x = await getCurrentUser(); if (!x) ...`; a result thrown away, a comment, or no refusal is not", () => {
      const real = "export async function POST() {\n  const user = await getCurrentUser();\n  if (!user) return new Response('no', { status: 401 });\n  await write();\n}";
      expect(checksSession(real)).toBe(true);
      expect(checksSession(real.replace("const user", "let me").replace("!user", "!me"))).toBe(true);
      expect(checksSession("export async function POST() {\n  void getCurrentUser();\n  await write();\n}")).toBe(false); // K2b: answer ignored
      expect(checksSession("export async function POST() {\n  await getCurrentUser();\n  await write();\n}")).toBe(false);
      expect(checksSession("export async function POST() {\n  // TODO: getCurrentUser() later\n  await write();\n}")).toBe(false); // K2c: only a comment
      expect(checksSession("export async function POST() {\n  /* const user = await getCurrentUser(); if (!user) return; */\n  await write();\n}")).toBe(false);
      expect(checksSession("export async function POST() {\n  const user = await getCurrentUser();\n  await write(user);\n}")).toBe(false); // bound but never refused on
      expect(checksSession("export async function POST() {\n  const user = await getCurrentUser();\n  if (!other) return;\n}")).toBe(false); // refuses on something else
      const viaContext = "export async function POST() {\n  const user = await getCurrentUser();\n  const s = user ? await context(user) : null;\n  if (!s) return say('signed_out');\n}";
      expect(checksSession(viaContext)).toBe(true); // shape B, as security-actions.ts has it
      expect(checksSession(viaContext.replace("if (!s) return say('signed_out');", "await write(s);"))).toBe(false);
    });
  });

  it("no page or layout changes data while it is drawn (no write call in any page.tsx / layout.tsx / load.ts)", () => {
    const pages = files.filter((f) => /(page|layout)\.tsx$|load\.ts$/.test(f));
    expect(pages.length).toBeGreaterThanOrEqual(4);
    for (const p of pages) {
      const src = readFileSync(p, "utf8");
      expect(/insert into|delete from|update \w+ set|\.insert\(|\.update\(|\.delete\(/i.test(src), rel(p)).toBe(false);
    }
  });
});
