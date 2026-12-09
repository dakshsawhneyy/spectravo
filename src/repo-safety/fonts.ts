// Font checks (test 62a, S-122): the .woff2 files that gitleaks can never look inside.
//
// Why this exists: gitleaks' own built-in config (the one `useDefault = true` extends) skips every file that ends in .woff2 (also .woff, .ttf, .otf,
// .eot), whatever our .gitleaks.toml says. A secret inside such a file would never be reported. Fonts are treated the way S2 treated images:
// they are not scanned, they are LISTED and a PERSON signs. docs/font-manifest.json holds, for every font in the repository, the sha256, where it
// came from, its licence and licence file, and a sign-off (a person and a date, checked with the same isRealSignoff as the images) that was given
// for exactly this sha256. A new or changed font fails 62a until a person has signed it. A font that is also published in an npm package we
// depend on (Geist) must in addition be byte-for-byte equal to the copy in node_modules, which package-lock.json pins by integrity hash.
//
// What the structure check below does and does NOT do (S-126, after the Skeptic's S-123 F2): it makes sure the file is a well-formed WOFF2 with
// no trailing bytes, no WOFF2 metadata block, no private-data block, no bytes in the compressed stream that the table directory does not
// account for, and no table whose tag is not a registered font table tag (a payload cannot sit in a table named SECR). It does NOT read the
// CONTENT of the registered tables: free text can still sit in a `name` or `meta` table and nothing here can tell. That is what the sign-off,
// the source/licence columns and (for Geist) the byte comparison with the npm package are for. This is NOT an allow-list of the folder: a path
// is covered only if it passes ALL of these checks, and only .woff2 can be covered (there is no parser for the other font types, so those
// stay forbidden).
//
// The WOFF2 container is parsed by hand (about 80 lines) on purpose, like the image checkers: no font library, no new dependency. Node has Brotli
// built in (node:zlib), which is all that is needed to open the compressed block and count what is in it.
// Spec: https://www.w3.org/TR/WOFF2/ (header 48 bytes, table directory, one Brotli stream, optional metadata block, optional private block).

import { brotliDecompressSync } from "node:zlib";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { isRealSignoff, sha256Hex } from "./images";
import { listRepoFiles, repoRoot } from "./repo";

export const FONT_MANIFEST_PATH = "docs/font-manifest.json";

/** The only font type that has a checker here. Every other font type (.woff, .ttf, .otf, .eot) stays a blind spot and may not be committed. */
export function isCoverableFontPath(file: string): boolean {
  return /\.woff2$/i.test(file);
}

// The 63 table tags a WOFF2 directory entry can name with a 6-bit index (spec, "Table directory format").
const KNOWN_TAGS = [
  "cmap", "head", "hhea", "hmtx", "maxp", "name", "OS/2", "post", "cvt ", "fpgm", "glyf", "loca", "prep", "CFF ", "VORG", "EBDT", "EBLC",
  "gasp", "hdmx", "kern", "LTSH", "PCLT", "VDMX", "vhea", "vmtx", "BASE", "GDEF", "GPOS", "GSUB", "EBSC", "JSTF", "MATH", "CBDT", "CBLC",
  "COLR", "CPAL", "SVG ", "sbix", "acnt", "avar", "bdat", "bloc", "bsln", "cvar", "fdsc", "feat", "fmtx", "fvar", "gvar", "hsty", "just",
  "lcar", "mort", "morx", "opbd", "prop", "trak", "Zapf", "Silf", "Glat", "Gloc", "Feat", "Sill",
];

// Registered table tags that the 6-bit index cannot name, so a font spells them out (custom tag, index 63). OpenType spec "Font tables" list
// (https://learn.microsoft.com/typography/opentype/spec/otff#font-tables) plus Apple's ltag. Real variable fonts use HVAR/MVAR/STAT/meta.
// A tag that is in neither list (a hand-made 4-letter name such as SECR) is rejected; a new registered tag is a one-line change in a reviewed diff.
const REGISTERED_SPELLED_OUT_TAGS = ["CFF2", "DSIG", "HVAR", "MERG", "MVAR", "STAT", "VVAR", "meta", "ltag"];
const REGISTERED_TAGS = new Set([...KNOWN_TAGS, ...REGISTERED_SPELLED_OUT_TAGS]);

/** Is this a table tag a real font has? (Exported for the tests.) */
export function isRegisteredTableTag(tag: string): boolean {
  return REGISTERED_TAGS.has(tag);
}

const MAX_DECOMPRESSED = 64 * 1024 * 1024; // a font is a few hundred KB; this only stops a decompression bomb

const u16 = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
const u32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const ascii = (b: Uint8Array, o: number, n: number) => String.fromCharCode(...b.subarray(o, o + n));

/** Structural check of a WOFF2 file. An empty list means: nothing in the file except the font tables the directory declares. */
export function checkWoff2(b: Uint8Array): string[] {
  if (b.length < 48 || ascii(b, 0, 4) !== "wOF2") return ["not a WOFF2 (no wOF2 header)"];
  const problems: string[] = [];
  const flavor = u32(b, 4);
  const length = u32(b, 8);
  const numTables = u16(b, 12);
  const reserved = u16(b, 14);
  const totalCompressed = u32(b, 20);
  const metaOffset = u32(b, 28);
  const metaLength = u32(b, 32);
  const privOffset = u32(b, 40);
  const privLength = u32(b, 44);

  if (flavor === 0x74746366) problems.push("a font collection (ttcf): not supported, not expected");
  if (length !== b.length) problems.push(`the header says ${length} bytes but the file has ${b.length} (${b.length > length ? `${b.length - length} trailing byte(s): possible hidden data` : "cut off or damaged"})`);
  if (reserved !== 0) problems.push("the reserved header field is not zero");
  if (metaLength !== 0 || metaOffset !== 0) problems.push(`has a WOFF2 metadata block (${metaLength} byte(s)): free text that no scanner reads`);
  if (privLength !== 0 || privOffset !== 0) problems.push(`has a private-data block (${privLength} byte(s)): free bytes that no scanner reads`);
  if (numTables === 0) problems.push("no tables");
  if (problems.length > 0 && b.length < length) return problems; // cannot parse further

  // table directory
  let o = 48;
  let expected = 0;
  let badDirectory = false;
  const readBase128 = (): number => {
    let v = 0;
    for (let i = 0; i < 5; i++) {
      if (o >= b.length) throw new Error("cut off inside the table directory");
      const c = b[o++];
      if (i === 0 && c === 0x80) throw new Error("bad number in the table directory (leading zero)");
      if (v > 0x1fffffff) throw new Error("number too large in the table directory");
      v = v * 128 + (c & 0x7f);
      if (!(c & 0x80)) return v;
    }
    throw new Error("number too long in the table directory");
  };
  try {
    for (let i = 0; i < numTables; i++) {
      if (o >= b.length) throw new Error("cut off inside the table directory");
      const flags = b[o++];
      const tagIndex = flags & 63;
      const version = flags >> 6;
      let tag: string;
      if (tagIndex === 63) {
        if (o + 4 > b.length) throw new Error("cut off inside the table directory");
        tag = ascii(b, o, 4);
        o += 4;
      } else tag = KNOWN_TAGS[tagIndex];
      if (!isRegisteredTableTag(tag)) problems.push(`has a table named "${tag.replace(/[^\x20-\x7e]/g, "?")}", which is not a registered font table tag: a place to hide bytes that is not a font table`);
      const origLength = readBase128();
      const glyfOrLoca = tag === "glyf" || tag === "loca";
      const transformed = glyfOrLoca ? version === 0 : version !== 0;
      expected += transformed ? readBase128() : origLength;
    }
  } catch (e) {
    problems.push(`${(e as Error).message}`);
    badDirectory = true;
  }
  if (badDirectory) return problems;

  // the one compressed block, then 0-3 zero bytes of padding, then the end of the file
  const start = o;
  const end = start + totalCompressed;
  if (end > b.length) return [...problems, "the compressed block runs past the end of the file (cut off or damaged)"];
  const pad = b.length - end;
  if (pad > 3) problems.push(`${pad} byte(s) after the compressed block (a WOFF2 allows at most 3 padding bytes): possible hidden data`);
  else if (b.subarray(end).some((v) => v !== 0)) problems.push("the padding after the compressed block is not zero: possible hidden data");

  let decompressed: Buffer | undefined;
  try {
    decompressed = brotliDecompressSync(b.subarray(start, end), { maxOutputLength: MAX_DECOMPRESSED });
  } catch (e) {
    problems.push(`the compressed block does not open (${(e as Error).message.slice(0, 80)})`);
  }
  if (decompressed && decompressed.length !== expected) {
    problems.push(`the compressed block holds ${decompressed.length} byte(s) but the table directory accounts for ${expected}: ${decompressed.length > expected ? "hidden bytes" : "missing data"}`);
  }
  return problems;
}

// ---- manifest -----------------------------------------------------------------------------------------------------
export interface FontManifestEntry {
  sha256: string;
  /** Where this exact file comes from (a URL a person can open) and how that was checked. */
  source: string;
  /** SPDX id, e.g. "OFL-1.1". */
  licence: string;
  /** Repo path of the licence text that has to travel with the font (the OFL asks for it). */
  licenceFile: string;
  /** Who looked at this font and the licence file, and when (a person and a date, e.g. "Skeptic S-126 2026-12-10"). "PENDING" until someone has. Checked with isRealSignoff, as for images. */
  signoff: string;
  /** The sha256 the sign-off was given for. If it differs from `sha256` the font changed after the person signed: red until signed again. */
  signedSha256: string;
  /** Optional: a path under node_modules/ holding the same font from an npm package the lockfile pins (Geist). When present the bytes must be identical. */
  sameBytesAs?: string;
}
export interface FontManifest {
  version: 1;
  note: string;
  fonts: Record<string, FontManifestEntry>;
}

/** Compare the fonts found in the repo (path -> sha256) with the manifest. `readText` reads a repo text file, `readBytes` any file under the repo root (undefined if absent). Returns plain-words problems. */
export function compareFontsWithManifest(
  found: Record<string, string>,
  manifest: FontManifest,
  readText: (file: string) => string | undefined,
  readBytes: (file: string) => Uint8Array | undefined = () => undefined,
): string[] {
  const problems: string[] = [];
  for (const [file, sha] of Object.entries(found)) {
    const entry = manifest.fonts[file];
    if (!entry) {
      problems.push(`${file}: not in ${FONT_MANIFEST_PATH} (new font: add it with its sha256, where it comes from and its licence file)`);
      continue;
    }
    if (entry.sha256 !== sha) problems.push(`${file}: content changed (sha256 differs from the manifest): check where the new file comes from, then update the manifest`);
    if (!/^https?:\/\/\S+/.test(entry.source ?? "")) problems.push(`${file}: the manifest has no source URL`);
    if (!entry.licence || entry.licence.trim() === "") problems.push(`${file}: the manifest names no licence`);
    const text = entry.licenceFile ? readText(entry.licenceFile) : undefined;
    if (text === undefined) problems.push(`${file}: licence file "${entry.licenceFile ?? ""}" is not in the repository`);
    else if (entry.licence === "OFL-1.1" && !/SIL OPEN FONT LICENSE Version 1\.1/i.test(text)) problems.push(`${file}: "${entry.licenceFile}" is not the SIL Open Font License 1.1 text`);
    if (typeof entry.signoff !== "string" || entry.signoff.trim() === "") problems.push(`${file}: no sign-off text in the manifest`);
    else if (!isRealSignoff(entry.signoff)) problems.push(`${file}: sign-off is "${entry.signoff.trim().slice(0, 40)}", not a person and a date (YYYY-MM-DD): nobody has checked this font and its licence yet`);
    else if (entry.signedSha256 !== entry.sha256) problems.push(`${file}: the sign-off was given for a different file (signedSha256 differs from sha256): the font changed after the person signed, sign it again`);
    if (entry.sameBytesAs !== undefined) {
      if (!/^node_modules\/[^\s]+$/.test(entry.sameBytesAs) || entry.sameBytesAs.includes("..")) problems.push(`${file}: sameBytesAs must be a path under node_modules/ (the pinned npm package), not "${entry.sameBytesAs}"`);
      else {
        const ref = readBytes(entry.sameBytesAs);
        if (ref === undefined) problems.push(`${file}: the npm copy "${entry.sameBytesAs}" is missing (run npm ci): cannot compare the bytes`);
        else if (sha256Hex(ref) !== sha) problems.push(`${file}: NOT the same bytes as the npm package copy "${entry.sameBytesAs}": the manifest says it is the package's font, so the file was changed or replaced`);
      }
    }
  }
  for (const file of Object.keys(manifest.fonts)) {
    if (!(file in found)) problems.push(`${file}: listed in the manifest but not in the repository (remove the stale entry)`);
  }
  return problems;
}

export interface FontCoverage {
  /** Fonts that pass every check: listed, same sha256, source, licence file present, structure clean. Only these may sit where gitleaks cannot look. */
  covered: Set<string>;
  /** Plain-words problems for every font that is not covered (and for manifest entries that point at nothing). */
  problems: string[];
}

/** Everything about the fonts of a repository folder in one call: which are covered, and why the others are not. `root` defaults to this repository. */
export function fontCoverage(root: string = repoRoot): FontCoverage {
  const files = listRepoFiles(root).filter(isCoverableFontPath);
  const manifestFile = path.join(root, FONT_MANIFEST_PATH);
  const manifest: FontManifest = existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, "utf8")) : { version: 1, note: "", fonts: {} };
  const bytes: Record<string, Buffer> = {};
  const found: Record<string, string> = {};
  for (const f of files) {
    bytes[f] = readFileSync(path.join(root, f));
    found[f] = sha256Hex(bytes[f]);
  }
  const readText = (f: string) => (existsSync(path.join(root, f)) ? readFileSync(path.join(root, f), "utf8") : undefined);
  const all = compareFontsWithManifest(found, manifest, readText, (f) => (existsSync(path.join(root, f)) ? readFileSync(path.join(root, f)) : undefined));
  const structural = files.flatMap((f) => checkWoff2(bytes[f]).map((p) => `${f}: ${p}`));
  const bad = new Set([...all, ...structural].map((p) => p.split(":")[0]));
  return { covered: new Set(files.filter((f) => !bad.has(f))), problems: [...all, ...structural] };
}
