// Font checks (test 62a, S-122): the .woff2 files that gitleaks can never look inside.
//
// Why this exists: gitleaks' own built-in config (the one `useDefault = true` extends) skips every file that ends in .woff2 (also .woff, .ttf, .otf,
// .eot), whatever our .gitleaks.toml says. A secret inside such a file would never be reported. Fonts are treated the way S2 treated images:
// they are not scanned, they are LISTED. docs/font-manifest.json holds, for every font in the repository, the sha256, where it came from, its
// licence and the licence file; a new or changed font fails 62a until the manifest says so, and the structural check below makes sure that
// the file holds nothing but font tables (no trailing bytes, no WOFF2 metadata block, no private-data block, no hidden bytes inside the
// compressed stream). This is NOT an allow-list of the folder: a path is covered only if it passes ALL of these checks, and only .woff2 can be
// covered (there is no parser for the other font types, so those stay forbidden).
//
// The WOFF2 container is parsed by hand (about 80 lines) on purpose, like the image checkers: no font library, no new dependency. Node has Brotli
// built in (node:zlib), which is all that is needed to open the compressed block and count what is in it.
// Spec: https://www.w3.org/TR/WOFF2/ (header 48 bytes, table directory, one Brotli stream, optional metadata block, optional private block).

import { brotliDecompressSync } from "node:zlib";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { sha256Hex } from "./images";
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
}
export interface FontManifest {
  version: 1;
  note: string;
  fonts: Record<string, FontManifestEntry>;
}

/** Compare the fonts found in the repo (path -> sha256) with the manifest. `fileExists` tells whether a repo path exists. Returns plain-words problems. */
export function compareFontsWithManifest(found: Record<string, string>, manifest: FontManifest, readText: (file: string) => string | undefined): string[] {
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
  const all = compareFontsWithManifest(found, manifest, readText);
  const structural = files.flatMap((f) => checkWoff2(bytes[f]).map((p) => `${f}: ${p}`));
  const bad = new Set([...all, ...structural].map((p) => p.split(":")[0]));
  return { covered: new Set(files.filter((f) => !bad.has(f))), problems: [...all, ...structural] };
}
