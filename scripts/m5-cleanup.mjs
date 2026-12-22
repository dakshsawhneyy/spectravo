// Deletes the plaintext token files of the live checks (A0/B0) and tells you how to revoke the tokens at the platform.
// Design 17.1 ("Real account ids from live checks") and test 45. The A0/B0 token script (later slice) runs this as `--cleanup`.
//
//   node scripts/m5-cleanup.mjs            delete ~/.spectravo-m5/<platform>.json (x, linkedin) and print the revoke steps
//   node scripts/m5-cleanup.mjs --dry-run  only list what would be deleted
//   SPECTRAVO_M5_DIR=/some/folder          use another folder (it must be OUTSIDE the repository)
//
// Rules this script keeps:
//   * the token folder is never inside the repository (a token file must not be able to become a commit);
//   * a token file is never read or printed: it is overwritten with zeros, flushed, then deleted;
//   * identity.json (your own test-account ids, used by the recorder guard) is NOT a token and is left alone;
//   * deleting the file does NOT cancel the token. The token stays valid at the platform until you revoke it: do that too.

import { closeSync, existsSync, fsyncSync, openSync, readdirSync, statSync, unlinkSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const TOKEN_FILE_NAMES = ["x.json", "linkedin.json"];

/** @param {Record<string, string | undefined>} [env] */
export function m5Dir(env = process.env) {
  return path.resolve(env.SPECTRAVO_M5_DIR || path.join(homedir(), ".spectravo-m5"));
}

/** True if `child` is the same as, or inside, `parent`. */
export function isInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export const REVOKE_STEPS = [
  "Revoke the tokens at the platform too. Deleting the file does not cancel them.",
  "  X:        x.com, Settings, \"Security and account access\", \"Apps and sessions\", \"Connected apps\": remove your app.",
  "            (and in the developer console, regenerate the app's Client Secret if it was ever pasted anywhere)",
  "  LinkedIn: linkedin.com, Settings, \"Data privacy\", \"Permitted services\" (the page is also reachable as",
  "            https://www.linkedin.com/psettings/permitted-services): remove your app.",
  "  (Menu names change from time to time. If you cannot find one, search the platform's settings for \"connected apps\".)",
];

/** Overwrite with zeros, flush, delete. Never reads the content. */
function shred(file) {
  const size = statSync(file).size;
  const fd = openSync(file, "r+");
  try {
    const chunk = Buffer.alloc(Math.min(size, 64 * 1024));
    let left = size;
    let pos = 0;
    while (left > 0) {
      const n = Math.min(left, chunk.length);
      writeSync(fd, chunk, 0, n, pos);
      pos += n;
      left -= n;
    }
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  unlinkSync(file);
}

/** Returns { dir, deleted: string[], kept: string[] }. Throws if the folder is inside the repository. */
export function cleanup({ dir = m5Dir(), dryRun = false, log = console.log } = {}) {
  if (isInside(repoRoot, dir)) {
    throw new Error(`refusing to run: ${dir} is inside the repository. The token folder must be outside it (default: ~/.spectravo-m5).`);
  }
  const deleted = [];
  const kept = [];
  if (!existsSync(dir)) {
    log(`nothing to delete: ${dir} does not exist`);
  } else {
    for (const name of readdirSync(dir)) {
      const file = path.join(dir, name);
      if (TOKEN_FILE_NAMES.includes(name)) {
        if (!dryRun) shred(file);
        deleted.push(name);
        log(`${dryRun ? "would delete" : "deleted"}  ${name}`);
      } else {
        kept.push(name);
      }
    }
    if (kept.length) log(`left alone: ${kept.join(", ")}`);
  }
  for (const line of REVOKE_STEPS) log(line);
  return { dir, deleted, kept };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    cleanup({ dryRun: process.argv.includes("--dry-run") });
  } catch (e) {
    console.error(`ERROR: ${e.message}`);
    process.exit(1);
  }
}
