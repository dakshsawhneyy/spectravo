// Test 65 helper: the raw-HTML ban, as a function so the tests can run it on real files AND on a canary folder.
//
// Hostile strings (a platform username, a pasted Client ID) are rendered ESCAPED. React escapes by default; the React prop below is the one
// switch that turns that off, and nothing needs it. The ban is a plain text search over every source file under src/ (not src/repo-safety/,
// whose tests have to spell the word to test the ban). There is NO exemption for any file: a guard test that asserts the prop is absent has
// to build the word at run time (see BANNED_PROP) instead of writing it, so the scan has nothing to ignore and nothing that can be abused.
// (A text search cannot see a prop name assembled at run time in app code; a code review and the fact that nothing needs it are the other
// two controls. The word is split here only so that this helper itself holds no literal.)
import { readFileSync } from "node:fs";
import path from "node:path";
import { listRepoFiles, repoRoot } from "./repo";

/** The banned React prop, built at run time so that no file (this one included) has to contain the literal word. */
export const BANNED_PROP = ["dangerously", "SetInner", "HTML"].join("");

/** The source-file extensions the ban reads: ts js tsx jsx, and the module-flavoured mts cts mjs cjs (S-126 N1: these were missed before). */
const SOURCE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/;

/** The files the ban looks at: every source file under src/ except src/repo-safety/. */
export function sourceFilesToScan(root: string = repoRoot): string[] {
  return listRepoFiles(root).filter((f) => f.startsWith("src/") && SOURCE_FILE.test(f) && !f.startsWith("src/repo-safety/"));
}

/** Source files (repo-relative paths) that contain the banned word anywhere: code, string, comment, test or not. */
export function filesUsingBannedProp(root: string = repoRoot): string[] {
  return sourceFilesToScan(root).filter((f) => readFileSync(path.join(root, f), "utf8").includes(BANNED_PROP));
}
