import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// S-136 step 2: the list of every state-changing entry point in docs/security.md must be the list the code really has.
// Scans src/app for (a) the exported functions of every "use server" file, (b) every route.ts method. A new action or route that is not
// in the table fails here; so does a row for something that no longer exists, a row that is not marked "covered", and an action that
// says "yes" for a session check without calling getCurrentUser().

const root = path.resolve(__dirname, "../..");
/** The one GET that writes (M5): the platform redirects the browser to it; the one-time `state` is its protection (see docs/security.md). */
const CALLBACK = "api/oauth/[platform]/callback/route.ts#GET";
const docs = readFileSync(path.join(root, "docs/security.md"), "utf8");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
const rel = (p: string) => path.relative(path.join(root, "src/app"), p).split(path.sep).join("/");
const files = walk(path.join(root, "src/app")).filter((f) => /\.(ts|tsx)$/.test(f));

type Found = { key: string; body: string };
function scan(): Found[] {
  const out: Found[] = [];
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    if (/^\s*["']use server["']/m.test(src.slice(0, 400))) {
      const re = /^export async function (\w+)\(/gm;
      const marks = [...src.matchAll(re)];
      marks.forEach((m, i) => out.push({ key: `${rel(f)}#${m[1]}`, body: src.slice(m.index!, marks[i + 1]?.index ?? src.length) }));
    }
    if (/(^|\/)route\.ts$/.test(rel(f))) {
      const marks = [...src.matchAll(/^export async function (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\(/gm)];
      marks.forEach((m, i) => out.push({ key: `${rel(f)}#${m[1]}`, body: src.slice(m.index!, marks[i + 1]?.index ?? src.length) }));
    }
  }
  return out;
}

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

  it("finds the entry points (the scan itself works: 25 Server Actions, 3 route handlers today)", () => {
    expect(found.filter((f) => f.key.includes("actions.ts#"))).toHaveLength(25);
    expect(found.filter((f) => f.key.includes("route.ts#"))).toHaveLength(3);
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
      expect(isGet ? /^not needed: read-only/.test(r.csrf) : /^covered: proxy/.test(r.csrf), r.key).toBe(true);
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

  it("an action whose row says the session is checked really calls getCurrentUser()", () => {
    for (const r of rows.filter((x) => x.kind === "Server Action")) {
      const body = found.find((f) => f.key === r.key)!.body;
      if (r.session.startsWith("yes")) expect(body, r.key).toContain("getCurrentUser()");
    }
  });

  // S-184 item 1 (S-136 F1): /api/hello was a POST route anybody who could reach the port could call (queued a job, read the log). The rule
  // that closes the class, not only that route: a route handler that is not a plain read must check the session.
  it("every route handler that is not a GET calls getCurrentUser() (a write route with no session check cannot be added unnoticed)", () => {
    for (const f of found.filter((x) => x.key.includes("route.ts#") && !x.key.endsWith("#GET"))) expect(f.body, f.key).toContain("getCurrentUser()");
  });

  it("the only route handlers that skip the session are the public health check and the OAuth callback (which is protected by its one-time state): nothing else is open", () => {
    const open = rows.filter((r) => r.key.includes("route.ts#") && !r.session.startsWith("yes")).map((r) => r.key);
    expect(open).toEqual(["api/health/route.ts#GET"]);
    for (const f of found.filter((x) => x.key.includes("route.ts#") && x.key !== "api/health/route.ts#GET" && x.key !== CALLBACK)) expect(f.body, f.key).toContain("getCurrentUser()");
  });

  it("api/hello is gone: no folder, no row in docs/security.md, and nothing in the repo posts to it", () => {
    expect(found.some((f) => f.key.startsWith("api/hello/"))).toBe(false);
    expect(rows.some((r) => r.key.startsWith("api/hello/"))).toBe(false);
    expect(files.some((f) => rel(f).startsWith("api/hello/"))).toBe(false);
    for (const script of ["scripts/smoke.sh", "scripts/check-built-app.mjs", ".github/workflows/ci.yml"]) expect(readFileSync(path.join(root, script), "utf8"), script).not.toContain("api/hello");
  });

  it("every Server Action that does NOT check the session is one of the three account actions (nothing else may skip the check)", () => {
    const withoutCheck = found.filter((f) => f.key.includes("actions.ts#") && !f.body.includes("getCurrentUser()")).map((f) => f.key.split("#")[1]);
    expect(withoutCheck.sort()).toEqual(["loginAction", "logoutAction", "setupAction"]);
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
