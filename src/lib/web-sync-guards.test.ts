// S-217 (Skeptic S-211 L1): the website imports pure modules from ../src. pages.yml rebuilds the site when those folders change; a folder the site
// reaches that is not in its `paths:` list would leave the live site with old words.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

describe("S-217 L1: pages.yml rebuilds the site when a folder it imports words from changes", () => {
  const ROOT = fileURLToPath(new URL("../..", import.meta.url));
  const SRC = path.join(ROOT, "src");

  /** The `paths:` entries of the push trigger. */
  function pagesPaths(yml: string): string[] {
    const lines = yml.split(/\r?\n/);
    const start = lines.findIndex((l) => /^\s+paths:\s*$/.test(l));
    expect(start, "pages.yml has a push `paths:` list").toBeGreaterThan(-1);
    const out: string[] = [];
    for (const l of lines.slice(start + 1)) {
      const m = /^\s+-\s+"([^"]+)"\s*$/.exec(l);
      if (!m) {
        if (/^\s*#/.test(l)) continue;
        break;
      }
      out.push(m[1]);
    }
    return out;
  }

  /** Top-level folders of src/ reached from the app files the website imports (`@/lib/...` in website/src and, from there, every import). */
  function foldersReached(): string[] {
    const entries = new Set<string>();
    const walkSite = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walkSite(p);
        else if (/\.tsx?$/.test(e.name)) {
          for (const m of readFileSync(p, "utf8").matchAll(/from\s+["']@\/([^"']+)["']/g)) {
            const file = resolveSrc(m[1]);
            if (file) entries.add(file);
          }
        }
      }
    };
    const resolveSrc = (rel: string): string | null => {
      for (const cand of [`${rel}.ts`, `${rel}.tsx`, `${rel}/index.ts`]) if (existsSync(path.join(SRC, cand))) return cand;
      return null;
    };
    walkSite(path.join(ROOT, "website", "src"));
    const seen = new Set<string>();
    const queue = [...entries];
    while (queue.length) {
      const file = queue.pop() as string;
      if (seen.has(file)) continue;
      seen.add(file);
      for (const m of readFileSync(path.join(SRC, file), "utf8").matchAll(/from\s+["']([^"']+)["']/g)) {
        const spec = m[1];
        const rel = spec.startsWith("@/") ? spec.slice(2) : spec.startsWith(".") ? path.posix.join(path.posix.dirname(file), spec) : null;
        const next = rel === null ? null : resolveSrc(rel);
        if (next) queue.push(next);
      }
    }
    return [...new Set([...seen].map((f) => f.split("/")[0]))].sort();
  }

  it("every src/ folder the website reaches is in the push `paths:` list", () => {
    const paths = pagesPaths(readFileSync(path.join(ROOT, ".github", "workflows", "pages.yml"), "utf8"));
    const folders = foldersReached();
    // the walk really found the folders the site is known to use (a walker that found nothing would pass the loop below)
    expect(folders).toEqual(expect.arrayContaining(["lib", "platforms", "providers"]));
    for (const f of folders) expect(paths, `src/${f}/** is reached by the website but does not trigger a rebuild`).toContain(`src/${f}/**`);
  });
});
