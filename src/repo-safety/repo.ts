// Small helpers shared by the repo-safety tests (section 17 of the M5 design). Nothing here is used by the app.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The repository root (this file is src/repo-safety/repo.ts). */
export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export function readRepoFile(relativePath: string): string {
  return readFileSync(path.join(repoRoot, relativePath), "utf8");
}

const SKIP_DIRS = new Set(["node_modules", ".git", ".next", "dist", "coverage", ".worktrees"]);

function walk(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name), out);
    } else if (entry.isFile()) {
      out.push(path.join(dir, entry.name));
    }
  }
}

/**
 * Every file that is (or would be) part of the repository, as repo-relative paths with forward slashes.
 * Uses `git ls-files` (tracked + untracked, minus ignored) so the answer is "what can be published";
 * falls back to walking the folder when git is not available (for example inside a bare container).
 */
export function listRepoFiles(root: string = repoRoot): string[] {
  if (existsSync(path.join(root, ".git"))) {
    try {
      const out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      });
      return out
        .split("\0")
        .filter(Boolean)
        .filter((f) => existsSync(path.join(root, f)))
        .sort();
    } catch {
      /* fall through to the walk */
    }
  }
  const files: string[] = [];
  walk(root, files);
  return files.map((f) => path.relative(root, f).split(path.sep).join("/")).sort();
}

export function fileSize(relativePath: string, root: string = repoRoot): number {
  return statSync(path.join(root, relativePath)).size;
}
