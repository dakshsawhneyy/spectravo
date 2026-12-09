import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { brotliCompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { type FontManifest, checkWoff2, compareFontsWithManifest, fontCoverage, isCoverableFontPath } from "./fonts";
import { sha256Hex } from "./images";
import { listRepoFiles, readRepoFile, repoRoot } from "./repo";

// ---- a tiny WOFF2 builder (no font library): custom table tags with the null transform, one Brotli block ------------
const be32 = (n: number) => Buffer.from([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const be16 = (n: number) => Buffer.from([(n >> 8) & 255, n & 255]);
function base128(n: number): Buffer {
  const out = [n & 0x7f];
  for (n = Math.floor(n / 128); n > 0; n = Math.floor(n / 128)) out.unshift((n & 0x7f) | 0x80);
  return Buffer.from(out);
}
interface Woff2Options {
  trailing?: Buffer; // bytes after the file (header length stays as it was: "trailing bytes")
  metaLength?: number;
  privLength?: number;
  extraInStream?: Buffer; // bytes added to the compressed stream that no table accounts for
  fixLength?: boolean; // also raise the header length to cover the trailing bytes
}
function woff2(tables: Record<string, string> = { tab1: "hello font", tab2: "second table data" }, o: Woff2Options = {}): Buffer {
  const entries = Object.entries(tables);
  const dir = Buffer.concat(entries.map(([tag, data]) => Buffer.concat([Buffer.from([63]), Buffer.from(tag, "ascii"), base128(Buffer.byteLength(data))])));
  const raw = Buffer.concat([...entries.map(([, d]) => Buffer.from(d)), o.extraInStream ?? Buffer.alloc(0)]);
  const comp = brotliCompressSync(raw);
  const padLen = (4 - ((48 + dir.length + comp.length) % 4)) % 4;
  const body = Buffer.concat([dir, comp, Buffer.alloc(padLen)]);
  const total = 48 + body.length;
  const header = Buffer.concat([
    Buffer.from("wOF2", "ascii"), be32(0x00010000), be32(total + (o.fixLength ? (o.trailing?.length ?? 0) : 0)), be16(entries.length), be16(0),
    be32(raw.length), be32(comp.length), be16(1), be16(0),
    be32(o.metaLength ? total : 0), be32(o.metaLength ?? 0), be32(o.metaLength ?? 0), be32(o.privLength ? total : 0), be32(o.privLength ?? 0),
  ]);
  return Buffer.concat([header, body, o.trailing ?? Buffer.alloc(0)]);
}

describe("62a the WOFF2 checker accepts a clean font", () => {
  it("a font with only its declared tables, with and without padding", () => {
    expect(checkWoff2(woff2())).toEqual([]);
    expect(checkWoff2(woff2({ a123: "x" }))).toEqual([]);
    expect(checkWoff2(woff2({ a123: "xx" }))).toEqual([]);
    expect(checkWoff2(woff2({ a123: "xxx" }))).toEqual([]);
  });
});

describe("62a break-it: each way to hide something in a font is caught", () => {
  it("trailing bytes after the file (the header says the file is shorter)", () => {
    expect(checkWoff2(woff2(undefined, { trailing: Buffer.from("password=hunter2-hunter2") })).join()).toMatch(/trailing byte/);
  });
  it("trailing bytes even when the header length was raised to cover them", () => {
    expect(checkWoff2(woff2(undefined, { trailing: Buffer.from("password=hunter2-hunter2"), fixLength: true })).join()).toMatch(/after the compressed block/);
  });
  it("padding that is not zero", () => {
    // find a table length that needs padding bytes (one table: directory entry = flag + 4-byte tag + 1-byte length = 6 bytes)
    for (let n = 1; n <= 8; n++) {
      const f = Buffer.from(woff2({ a123: "x".repeat(n) }));
      const pad = f.length - (48 + 6 + f.readUInt32BE(20));
      if (pad === 0) continue;
      expect(checkWoff2(f)).toEqual([]);
      f[f.length - 1] = 0x41;
      expect(checkWoff2(f).join()).toMatch(/padding .* not zero/);
      return;
    }
    throw new Error("no table length needed padding: the test builder is wrong");
  });
  it("a WOFF2 metadata block or a private-data block", () => {
    expect(checkWoff2(woff2(undefined, { metaLength: 10 })).join()).toMatch(/metadata block/);
    expect(checkWoff2(woff2(undefined, { privLength: 10 })).join()).toMatch(/private-data block/);
  });
  it("extra bytes inside the compressed stream that no table accounts for", () => {
    expect(checkWoff2(woff2(undefined, { extraInStream: Buffer.from("-----BEGIN PRIVATE KEY-----") })).join()).toMatch(/hidden bytes/);
  });
  it("a cut-off file, a damaged stream, a collection and a file that is not a WOFF2", () => {
    const f = woff2();
    expect(checkWoff2(f.subarray(0, f.length - 8)).length).toBeGreaterThan(0);
    const bad = Buffer.from(f);
    for (let i = 60; i < bad.length - 4; i++) bad[i] ^= 0xff;
    expect(checkWoff2(bad).length).toBeGreaterThan(0);
    expect(checkWoff2(Buffer.from("plain text, not a font at all, long enough to pass the length check..............")).join()).toMatch(/not a WOFF2/);
    expect(isCoverableFontPath("a/b.woff2")).toBe(true);
    expect(isCoverableFontPath("a/b.ttf")).toBe(false);
    expect(isCoverableFontPath("a/b.woff")).toBe(false);
  });
});

describe("62a manifest comparison (break-it)", () => {
  const entry = { sha256: "aa", source: "https://example.org/font", licence: "OFL-1.1", licenceFile: "fonts/OFL.txt" };
  const manifest: FontManifest = { version: 1, note: "", fonts: { "fonts/a.woff2": entry } };
  const ofl = (p: string) => (p === "fonts/OFL.txt" ? "SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007" : undefined);
  it("accepts an exact match", () => {
    expect(compareFontsWithManifest({ "fonts/a.woff2": "aa" }, manifest, ofl)).toEqual([]);
  });
  it("fails on a new font, a changed font, a stale entry", () => {
    expect(compareFontsWithManifest({ "fonts/a.woff2": "aa", "fonts/b.woff2": "bb" }, manifest, ofl).join()).toMatch(/b\.woff2: not in docs\/font-manifest/);
    expect(compareFontsWithManifest({ "fonts/a.woff2": "zz" }, manifest, ofl).join()).toMatch(/content changed/);
    expect(compareFontsWithManifest({}, manifest, ofl).join()).toMatch(/stale/);
  });
  it("fails on a missing source, a missing licence, a missing or wrong licence file", () => {
    const one = (e: object) => compareFontsWithManifest({ "fonts/a.woff2": "aa" }, { ...manifest, fonts: { "fonts/a.woff2": { ...entry, ...e } } }, ofl).join();
    expect(one({ source: "" })).toMatch(/no source URL/);
    expect(one({ source: "trust me" })).toMatch(/no source URL/);
    expect(one({ licence: "" })).toMatch(/no licence/);
    expect(one({ licenceFile: "fonts/missing.txt" })).toMatch(/not in the repository/);
    expect(compareFontsWithManifest({ "fonts/a.woff2": "aa" }, manifest, () => "MIT licence text").join()).toMatch(/not the SIL Open Font License/);
  });
});

describe("62a canary: a modified font in a repository folder is NOT covered (real files, real checks)", () => {
  /** Copy the real fonts, licence files and the manifest into a fresh folder (no git there: the folder is walked). */
  function copyOfRepoFonts(): string {
    const dir = mkdtempSync(path.join(tmpdir(), "spectravo-fontcanary-"));
    mkdirSync(path.join(dir, "docs"), { recursive: true });
    mkdirSync(path.join(dir, "src/app/sv/fonts"), { recursive: true });
    writeFileSync(path.join(dir, "docs/font-manifest.json"), readFileSync(path.join(repoRoot, "docs/font-manifest.json")));
    for (const f of listRepoFiles().filter((x) => x.startsWith("src/app/sv/fonts/"))) writeFileSync(path.join(dir, f), readFileSync(path.join(repoRoot, f)));
    return dir;
  }
  const FONT = "src/app/sv/fonts/Geist-Variable.woff2";

  it("the untouched copy is covered", () => {
    const dir = copyOfRepoFonts();
    try {
      const { covered, problems } = fontCoverage(dir);
      expect(problems).toEqual([]);
      expect(covered.has(FONT)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("one byte changed inside the font: not covered (sha256 differs)", () => {
    const dir = copyOfRepoFonts();
    try {
      const f = path.join(dir, FONT);
      const bytes = readFileSync(f);
      bytes[bytes.length - 20] ^= 0x01;
      writeFileSync(f, bytes);
      const { covered, problems } = fontCoverage(dir);
      expect(covered.has(FONT)).toBe(false);
      expect(problems.join("\n")).toMatch(/Geist-Variable\.woff2: content changed/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("bytes appended to the font AND the manifest sha256 updated to match: still not covered (the structure check)", () => {
    const dir = copyOfRepoFonts();
    try {
      const f = path.join(dir, FONT);
      const bytes = Buffer.concat([readFileSync(f), Buffer.from("password = " + ["abcd", "efgh", "ijkl", "mnop"].join("-"))]); // fake built at run time: the literal matches our own Bluesky app-password rule in the history scan
      writeFileSync(f, bytes);
      const mf = path.join(dir, "docs/font-manifest.json");
      const manifest = JSON.parse(readFileSync(mf, "utf8")) as FontManifest;
      manifest.fonts[FONT].sha256 = sha256Hex(bytes);
      writeFileSync(mf, JSON.stringify(manifest));
      const { covered, problems } = fontCoverage(dir);
      expect(covered.has(FONT)).toBe(false);
      expect(problems.join("\n")).toMatch(/Geist-Variable\.woff2: .*trailing byte/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a new font that is not in the manifest, a deleted licence file, and a .ttf: not covered / still forbidden", () => {
    const dir = copyOfRepoFonts();
    try {
      writeFileSync(path.join(dir, "src/app/sv/fonts/New.woff2"), readFileSync(path.join(dir, FONT)));
      rmSync(path.join(dir, "src/app/sv/fonts/GEIST-OFL-LICENSE.txt"));
      const { covered, problems } = fontCoverage(dir);
      expect(covered.has("src/app/sv/fonts/New.woff2")).toBe(false);
      expect(covered.has(FONT)).toBe(false); // its licence file is gone
      expect(problems.join("\n")).toMatch(/New\.woff2: not in docs\/font-manifest/);
      expect(problems.join("\n")).toMatch(/licence file .* is not in the repository/);
      expect(isCoverableFontPath("src/app/sv/fonts/New.ttf")).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("62a the fonts in THIS repository", () => {
  const cov = fontCoverage();
  const fonts = listRepoFiles().filter(isCoverableFontPath);

  it("there are fonts to check (the test would pass vacuously on an empty list)", () => {
    expect(fonts.length).toBeGreaterThanOrEqual(3);
  });

  it("every .woff2 is in docs/font-manifest.json with its current sha256, a source URL and a licence file, and is structurally clean", () => {
    expect(cov.problems).toEqual([]);
    expect([...cov.covered].sort()).toEqual(fonts);
  });

  it("the manifest names no font that is not a .woff2 (nothing else can be covered)", () => {
    const manifest = JSON.parse(readRepoFile("docs/font-manifest.json")) as FontManifest;
    expect(Object.keys(manifest.fonts).filter((f) => !isCoverableFontPath(f))).toEqual([]);
  });
});
