// Reads a file of the repository the way the docs tests need it (tests only; never imported by a page).
//   - If this checkout already contains the commit the docs were written against (the commit named in DOCS_WRITTEN_AGAINST), the WORKING TREE is the truth: when the app's
//     words change later, a test fails and names the page to update.
//   - If it does not (this branch was cut before that commit), the file is read AT that commit with `git show`, so a lookup still works; but
//     s293-fixes.test.ts then FAILS on purpose (S-288 N1): the facts would be checked against a tree that never ships, so merge main first.
//   - If the commit is not in the clone at all (a shallow CI clone), the working tree is used.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DOCS_WRITTEN_AGAINST } from "./app-facts";

export const ROOT = path.resolve(__dirname, "..", "..", "..", "..");
const git = (...args: string[]) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
const ok = (...args: string[]) => {
  try {
    git(...args);
    return true;
  } catch {
    return false;
  }
};

const commitThere = ok("cat-file", "-e", `${DOCS_WRITTEN_AGAINST.commit}^{commit}`);
const commitIsBelowHead = commitThere && ok("merge-base", "--is-ancestor", DOCS_WRITTEN_AGAINST.commit, "HEAD");
/** true = files are read at the commit; false = from the working tree */
export const readFromCommit = commitThere && !commitIsBelowHead;

const cache = new Map<string, string | null>();
/** The file's text, or null if it does not exist (at the commit, or in the working tree). */
export function readRepoFile(file: string): string | null {
  if (cache.has(file)) return cache.get(file) ?? null;
  let body: string | null = null;
  if (readFromCommit) {
    try {
      body = git("show", `${DOCS_WRITTEN_AGAINST.commit}:${file}`);
    } catch {
      body = null;
    }
  } else {
    const p = path.join(ROOT, file);
    body = fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null;
  }
  cache.set(file, body);
  return body;
}
