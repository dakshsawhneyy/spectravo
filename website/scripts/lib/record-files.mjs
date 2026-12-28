// Shared helpers of the report card's scripts: load the four data files, read the ledger as it is in git HEAD, and the privacy search that looks for a
// raw export anywhere in the repository (scope 3.5, rules 3a/3b/3c). Node's own modules only.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * The search for a raw export. The pattern has a bracket (`expor[t]`) so this very file does not match it, and `[[:space:]]*` so a minified copy
 * (the same text with no spaces at all) is also found (executed in S-251, gitgrep.log).
 */
export const RAW_EXPORT_PATTERN = '"format"[[:space:]]*:[[:space:]]*"spectravo-expor[t]"';

/** @typedef {(args: string[], cwd: string) => { status: number|null, stdout: string, error?: string }} GitRunner */
/** @type {GitRunner} */
export function realGit(args, cwd) {
  try {
    const stdout = execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
    return { status: 0, stdout };
  } catch (e) {
    if (e && typeof e === "object" && "code" in e && e.code === "ENOENT") return { status: null, stdout: "", error: "git is not installed or not on the PATH" };
    return { status: typeof e?.status === "number" ? e.status : null, stdout: String(e?.stdout ?? ""), error: String(e?.stderr ?? "").trim().split("\n")[0] };
  }
}

/** The top folder of the git working tree that holds `dir`, or null when it is not inside one. A git that cannot answer is an error, never "not in a repo". */
export function repoTop(dir, git = realGit) {
  const r = git(["rev-parse", "--show-toplevel"], dir);
  if (r.status === 0) return r.stdout.trim();
  if (r.status === 128) return null; // "not a git repository": the answer we want for a folder outside every repo
  throw new Error(`cannot tell whether ${dir} is inside a git repository (${r.error ?? "git failed"}): refusing, to be safe`);
}

/**
 * Files in the whole working tree (tracked, or untracked and not ignored) that look like a raw export. `root` is the repository's top folder.
 * Exit 1 of git grep means "found nothing"; any other failure is an error (a search that did not run proves nothing).
 * @returns {string[]}
 */
export function findRawExports(root, git = realGit, { untracked = true, pathspec = ":/" } = {}) {
  const args = ["grep", "-l", ...(untracked ? ["--untracked"] : []), "-E", RAW_EXPORT_PATTERN, "--", pathspec];
  const r = git(args, root);
  if (r.status === 0) return r.stdout.split("\n").map((s) => s.trim()).filter(Boolean);
  if (r.status === 1) return [];
  throw new Error(`the search for a raw export did not run (${r.error ?? "git grep failed"}): refusing, to be safe`);
}

/** The four data files and the banned list, read from `websiteDir`. */
export function loadRecordFiles(websiteDir, dataDir = path.join(websiteDir, "src", "data")) {
  const read = (...p) => JSON.parse(fs.readFileSync(path.join(...p), "utf8"));
  return {
    ledger: read(dataDir, "record-ledger.json"),
    incidents: read(dataDir, "incidents.json"),
    tags: read(dataDir, "record-tags.json"),
    checks: read(dataDir, "checks.json"),
    banned: read(websiteDir, "src", "lib", "record", "banned.json"),
  };
}

/**
 * Every version of the ledger that reached HEAD, in an order where a commit always comes after the commits it was built on (S-302 F1, S-318 N5).
 * - The mainline (first-parent) versions (`side: false`) are what R4 compares step by step: each with the one before it, and the newest with the file on disk, so a
 *   hand edit that was COMMITTED is still compared with the commit before it (the old check compared the file with git HEAD, which after a commit is the edit itself).
 *   First-parent on purpose: a merged branch counts as one step, so its own commits are not a "rollback".
 * - The other versions (`side: true`) are commits that changed the ledger but are not on the first-parent line: a merged side branch's own commits, or main's own
 *   commits that a "foxtrot" merge (main merged INTO another branch, then main fast-forwarded to it) pushed off the first-parent line. They are never compared as
 *   neighbours; they only feed R4's memory of what each post has gone through, because a failure recorded there is still a failure that reached main (S-315 N5).
 *   A side commit that cannot be read is skipped: it is not a main-line step, and it has nothing to remember.
 * @returns {{ available: boolean, reason?: string, shallow: boolean, versions: { sha: string, side: boolean, ledger: any }[], problems: string[] }}
 */
export function ledgerHistory(dataDir, git = realGit) {
  const none = (reason) => ({ available: false, reason, shallow: false, versions: [], problems: [] });
  let top;
  try {
    top = repoTop(dataDir, git);
  } catch (e) {
    return none(e.message);
  }
  if (!top) return none("not inside a git repository");
  const shallow = git(["rev-parse", "--is-shallow-repository"], dataDir).stdout.trim() === "true";
  const log = git(["log", "--first-parent", "--reverse", "--format=%H", "--", "record-ledger.json"], dataDir);
  if (log.status !== 0) {
    // a repository with no commit yet has no history: that is the empty case, not an error
    if (/does not have any commits yet/.test(log.error ?? "")) return { available: true, shallow, versions: [], problems: [] };
    return none(`git could not list the ledger's history (${log.error ?? "git failed"})`);
  }
  const lines = (out) => out.split("\n").map((s) => s.trim()).filter(Boolean);
  const mainline = lines(log.stdout);
  // every commit that changed the file, on any branch that reached HEAD (--full-history keeps both sides of a merge), and one order of all commits in which a
  // commit comes after its ancestors (--topo-order), so a side version lands between the mainline versions it sits between
  const everything = git(["log", "--full-history", "--format=%H", "--", "record-ledger.json"], dataDir);
  const order = git(["rev-list", "--topo-order", "--reverse", "HEAD"], dataDir);
  if (everything.status !== 0 || order.status !== 0) return none(`git could not list every commit that reached HEAD (${(everything.status !== 0 ? everything.error : order.error) ?? "git failed"})`);
  const onMainline = new Set(mainline);
  const wanted = new Set([...mainline, ...lines(everything.stdout)]);
  const sequence = lines(order.stdout).filter((sha) => wanted.has(sha));
  if (sequence.length !== wanted.size) return none("git listed a ledger commit that is not in the history it listed (the history changed while it was being read)");
  const versions = [];
  const problems = [];
  const bad = (sha) => problems.push(`commit ${sha.slice(0, 7)}: the ledger file is missing or not valid JSON (a deleted ledger is a rollback)`);
  for (const sha of sequence) {
    const side = !onMainline.has(sha);
    const r = git(["show", `${sha}:./record-ledger.json`], dataDir);
    if (r.status !== 0) {
      if (!side) bad(sha);
      continue;
    }
    try {
      versions.push({ sha, side, ledger: JSON.parse(r.stdout) });
    } catch {
      if (!side) bad(sha);
    }
  }
  return { available: true, shallow, versions, problems };
}

/** The ledger as git HEAD has it, or null (not a repository, a new file, a shallow clone). */
export function ledgerAtHead(dataDir, git = realGit) {
  const r = git(["show", "HEAD:./record-ledger.json"], dataDir);
  if (r.status !== 0) return null;
  try {
    return JSON.parse(r.stdout);
  } catch {
    return null;
  }
}
