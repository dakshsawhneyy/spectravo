// Keeps docs/image-manifest.json (the sha256 of every image in the repository) in step with the files. Test 62e.
//
//   node scripts/image-manifest.mjs            show what differs (exit 1 if anything does)
//   node scripts/image-manifest.mjs --write    add new files and update changed ones, with sign-off "PENDING"
//
// "PENDING" is NOT a sign-off. Someone (the Skeptic, during review) has to LOOK at the picture, then replace PENDING by their
// name and the date. A script cannot see whether a screenshot shows a key, an avatar or an account name.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifestPath = path.join(root, "docs", "image-manifest.json");
const IMAGE = /\.(png|jpe?g|webp|gif|svg|ico|avif|bmp|tiff?|heic)$/i;

const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" })
  .split("\0")
  .filter((f) => f && IMAGE.test(f) && existsSync(path.join(root, f)))
  .sort();

const manifest = existsSync(manifestPath)
  ? JSON.parse(readFileSync(manifestPath, "utf8"))
  : { version: 1, note: "", images: {} };
manifest.note =
  "sha256 of every image in the repository, with who looked at it. A new or changed image fails CI (test 62e) until it is listed here. " +
  "Sign-off must be a person and a date after they LOOKED at the picture; PENDING means nobody has yet, and `npm test` fails until it is replaced. Update with: node scripts/image-manifest.mjs --write";

let changed = 0;
const next = {};
for (const f of files) {
  const sha = createHash("sha256").update(readFileSync(path.join(root, f))).digest("hex");
  const old = manifest.images[f];
  if (!old) {
    console.log(`new      ${f}`);
    next[f] = { sha256: sha, signoff: "PENDING" };
    changed++;
  } else if (old.sha256 !== sha) {
    console.log(`changed  ${f}`);
    next[f] = { sha256: sha, signoff: "PENDING" };
    changed++;
  } else {
    next[f] = old;
  }
}
for (const f of Object.keys(manifest.images)) {
  if (!(f in next)) {
    console.log(`stale    ${f} (file is gone)`);
    changed++;
  }
}

if (process.argv.includes("--write")) {
  manifest.images = next;
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`wrote ${path.relative(root, manifestPath)} (${Object.keys(next).length} images, ${changed} change(s))`);
} else if (changed > 0) {
  console.log(`${changed} difference(s). Run with --write to update the manifest, then have someone look at each new picture.`);
  process.exit(1);
} else {
  console.log(`manifest matches ${files.length} image(s)`);
}
