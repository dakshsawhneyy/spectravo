import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { importSpecifiers, listFiles } from "@/test-support/source-scan";

// S-299 (design tests 8 and 17): THE ANALYTICS PAGE CANNOT CALL A PLATFORM OR SPEND. The import graph from the page, its components and every non-test file of
// src/lib/analytics reaches nothing under src/providers/, not provider-http, not the worker, not the queue. (The reader meets the tick only in
// src/worker/jobs/analytics.ts, which is NOT in this graph.) A second test runs the same walker on made-up sources, so a walker that stopped finding things fails.

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SRC = path.join(ROOT, "src");

/**
 * The shared page frame is a LEAF of this walk. Every signed-in page wears it, and its Sign out form imports src/app/actions.ts, whose Server Actions (connect,
 * disconnect, publish now) DO reach the providers. Those run only when a person submits such a form, never while a page renders, and they are not analytics code.
 * (The design said the walk from src/app/analytics/** reaches no provider at all; that cannot hold for any page with this frame, found while writing this test.)
 */
const LEAVES = new Set(["src/components/sv/sv-shell.tsx"]);

/** What the page and the analytics library may never reach. */
const FORBIDDEN = [/^src\/providers\//, /^src\/lib\/provider-http\.ts$/, /^src\/worker\//, /^src\/lib\/queue\.ts$/, /^src\/lib\/oauth\/(?!hosts\.ts$)/];

function resolveSpec(spec: string, from: string, exists: (f: string) => boolean): string | null {
  const base = spec.startsWith("@/") ? `src/${spec.slice(2)}` : spec.startsWith(".") ? path.posix.normalize(path.posix.join(path.posix.dirname(from), spec)) : null;
  if (base === null) return null; // a package
  for (const cand of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`, base]) if (/\.tsx?$/.test(cand) && exists(cand)) return cand;
  return /\.(css|webp|png|svg)$/.test(base) ? null : `UNRESOLVED:${spec}`;
}

export function reach(read: (f: string) => string, exists: (f: string) => boolean, entries: string[]): { files: string[]; bad: string[] } {
  const seen = new Set<string>();
  const bad: string[] = [];
  const queue = [...entries];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    if (FORBIDDEN.some((re) => re.test(file))) bad.push(`${file} is reached`);
    if (LEAVES.has(file)) continue;
    const src = read(file);
    if (/\bprovider(Fetch|-http)\b/.test(src.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, ""))) bad.push(`${file} names the provider fetch`);
    for (const spec of importSpecifiers(src)) {
      const r = resolveSpec(spec, file, exists);
      if (r === null) continue;
      if (r.startsWith("UNRESOLVED:")) bad.push(`${file}: ${r}`);
      else queue.push(r);
    }
  }
  return { files: [...seen].sort(), bad };
}

const real = (f: string) => readFileSync(path.join(ROOT, f), "utf8");
const realExists = (f: string) => existsSync(path.join(ROOT, f));

describe("the Analytics page reaches no platform (design tests 8 and 17)", () => {
  const libFiles = listFiles(ROOT, path.join(SRC, "lib", "analytics"), /\.tsx?$/).filter((f) => !/\.test\.tsx?$/.test(f));
  const pageFiles = [...listFiles(ROOT, path.join(SRC, "app", "analytics"), /\.tsx?$/), ...listFiles(ROOT, path.join(SRC, "components", "analytics"), /\.tsx?$/)].filter((f) => !/\.test\.tsx?$/.test(f));

  it("finds the files it is meant to walk", () => {
    expect(pageFiles).toEqual(expect.arrayContaining(["src/app/analytics/page.tsx", "src/components/analytics/tiles.tsx", "src/components/analytics/account-card.tsx", "src/components/analytics/linkedin-card.tsx"]));
    expect(libFiles).toEqual(expect.arrayContaining(["src/lib/analytics/load.ts", "src/lib/analytics/totals.ts", "src/lib/analytics/lines.ts", "src/lib/analytics/run.ts", "src/lib/analytics/ledger.ts"]));
  });

  it("the page, its components and every file of src/lib/analytics: nothing under src/providers, no provider-http, no worker, no queue, no oauth token code (the shared frame is a leaf)", () => {
    const r = reach(real, realExists, [...pageFiles, ...libFiles]);
    expect(r.bad).toEqual([]);
    expect(r.files).toContain("src/components/sv/sv-shell.tsx");
    expect(r.files.length).toBeGreaterThan(15);
    expect(r.files).toContain("src/lib/analytics/read-plan.ts"); // the walk really went through the library
  });

  it("the page does not write: no insert, update or delete in the page or in load.ts", () => {
    for (const f of ["src/app/analytics/page.tsx", "src/lib/analytics/load.ts", ...pageFiles]) {
      const code = real(f).replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
      expect(code, f).not.toMatch(/\b(insert\s+into|update\s+\w+\s+set|delete\s+from)\b/i);
    }
  });

  describe("negative control: the walker really catches a reach (made-up sources)", () => {
    const files: Record<string, string> = {
      "src/app/analytics/page.tsx": `import { x } from "@/lib/analytics/load";`,
      "src/lib/analytics/load.ts": `import { y } from "./helper";`,
      "src/lib/analytics/helper.ts": `import { readBlueskyPosts } from "@/providers/atproto-metrics";`,
      "src/providers/atproto-metrics.ts": `export const readBlueskyPosts = 1;`,
    };
    const read = (f: string) => files[f] ?? "";
    const exists = (f: string) => f in files;
    it("a page that reaches a provider through a helper is reported", () => {
      expect(reach(read, exists, ["src/app/analytics/page.tsx"]).bad).toEqual(["src/providers/atproto-metrics.ts is reached"]);
    });
    it("a dynamic import, a re-export and a name of the provider fetch are reported too", () => {
      const f2: Record<string, string> = {
        "a.ts": `export * from "./b";`,
        "b.ts": `const p = import("@/lib/provider-http");`,
        "src/lib/provider-http.ts": `export const providerFetch = 1;`,
        "c.ts": `// nothing here\nconst z = providerFetch;`,
      };
      const r = reach((f) => f2[f] ?? "", (f) => f in f2, ["a.ts", "c.ts"]);
      expect(r.bad.some((b) => b.includes("provider-http.ts is reached"))).toBe(true);
      expect(r.bad.some((b) => b.includes("c.ts names the provider fetch"))).toBe(true);
    });
    it("the leaf rule is only for the shared frame: any OTHER file that reaches a provider through the same chain is reported", () => {
      const f3: Record<string, string> = {
        "src/app/analytics/page.tsx": `import { SvShell } from "@/components/sv/sv-shell"; import { z } from "@/components/sv/other";`,
        "src/components/sv/sv-shell.tsx": `import { a } from "@/app/actions";`,
        "src/components/sv/other.tsx": `import { a } from "@/app/actions";`,
        "src/app/actions.ts": `import { p } from "@/providers/bluesky";`,
        "src/providers/bluesky.ts": ``,
      };
      const r = reach((f) => f3[f] ?? "", (f) => f in f3, ["src/app/analytics/page.tsx"]);
      expect(r.bad).toEqual(["src/providers/bluesky.ts is reached"]);
      expect(r.files).toContain("src/components/sv/other.tsx");
    });
    it("an import that points at nothing is a failure, not a silent pass", () => {
      expect(reach(() => `import "./gone";`, () => false, ["src/app/analytics/page.tsx"]).bad).toEqual(["src/app/analytics/page.tsx: UNRESOLVED:./gone"]);
    });
  });
});
