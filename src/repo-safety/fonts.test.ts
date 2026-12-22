import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { brotliCompressSync, brotliDecompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { type FontManifest, checkWoff2, compareFontsWithManifest, fontCoverage, isCoverableFontPath, isRegisteredTableTag } from "./fonts";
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
function woff2(tables: Record<string, string> = { HVAR: "hello font", MVAR: "second table data" }, o: Woff2Options = {}): Buffer {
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
    expect(checkWoff2(woff2({ STAT: "x" }))).toEqual([]);
    expect(checkWoff2(woff2({ STAT: "xx" }))).toEqual([]);
    expect(checkWoff2(woff2({ STAT: "xxx" }))).toEqual([]);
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
      const f = Buffer.from(woff2({ STAT: "x".repeat(n) }));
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
  const entry = { sha256: "aa", source: "https://example.org/font", licence: "OFL-1.1", licenceFile: "fonts/OFL.txt", signoff: "Skeptic S-126 2026-12-10", signedSha256: "aa" };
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
  it("sign-off: the same rule as images (a person and a date); PENDING, a placeholder, no date, a missing field all fail", () => {
    const one = (e: object) => compareFontsWithManifest({ "fonts/a.woff2": "aa" }, { ...manifest, fonts: { "fonts/a.woff2": { ...entry, ...e } } }, ofl).join();
    expect(one({ signoff: "PENDING" })).toMatch(/not a person and a date/);
    expect(one({ signoff: "ok" })).toMatch(/not a person and a date/);
    expect(one({ signoff: "Skeptic" })).toMatch(/not a person and a date/);
    expect(one({ signoff: "" })).toMatch(/no sign-off text/);
    expect(one({ signoff: undefined })).toMatch(/no sign-off text/);
    expect(one({ signoff: "Daksh 2026-12-10" })).toBe("");
  });
  it("sign-off is bound to the bytes: a font that changed after it was signed is red again (signedSha256 must equal sha256)", () => {
    const one = (found: string, e: object) => compareFontsWithManifest({ "fonts/a.woff2": found }, { ...manifest, fonts: { "fonts/a.woff2": { ...entry, ...e } } }, ofl).join();
    expect(one("bb", { sha256: "bb" })).toMatch(/sign-off was given for a different file/); // someone updated sha256 and left the old sign-off
    expect(one("bb", { sha256: "bb", signedSha256: "bb" })).toBe(""); // a person signed the new bytes (they edit both fields)
    expect(one("aa", { signedSha256: undefined })).toMatch(/sign-off was given for a different file/);
  });
  it("sameBytesAs: the file must equal the npm package copy; a missing copy, a different copy and a path outside node_modules fail", () => {
    const withRef = (ref: string, bytes: Uint8Array | undefined) =>
      compareFontsWithManifest({ "fonts/a.woff2": sha256Hex(Buffer.from("font-bytes")) }, { ...manifest, fonts: { "fonts/a.woff2": { ...entry, sha256: sha256Hex(Buffer.from("font-bytes")), signedSha256: sha256Hex(Buffer.from("font-bytes")), sameBytesAs: ref } } }, ofl, () => bytes).join();
    expect(withRef("node_modules/geist/x.woff2", Buffer.from("font-bytes"))).toBe("");
    expect(withRef("node_modules/geist/x.woff2", Buffer.from("font-bytes + hidden table"))).toMatch(/NOT the same bytes as the npm package/);
    expect(withRef("node_modules/geist/x.woff2", undefined)).toMatch(/missing \(run npm ci\)/);
    expect(withRef("src/app/sv/fonts/other.woff2", Buffer.from("font-bytes"))).toMatch(/must be a path under node_modules/);
    expect(withRef("node_modules/../src/x.woff2", Buffer.from("font-bytes"))).toMatch(/must be a path under node_modules/);
  });
});

describe("62a table tags: only registered font tables are accepted (a hand-made tag is a hiding place)", () => {
  it("the registered tags real variable fonts use are accepted, a hand-made one is not", () => {
    for (const tag of ["HVAR", "MVAR", "STAT", "meta", "GDEF", "glyf", "OS/2", "cmap"]) expect(isRegisteredTableTag(tag), tag).toBe(true);
    for (const tag of ["SECR", "tab1", "Evil", "pass", "\u0000\u0000\u0000\u0000"]) expect(isRegisteredTableTag(tag), tag).toBe(false);
  });
  it("a font with an extra table named SECR holding bytes is reported, with the tag in the message", () => {
    const f = woff2({ HVAR: "ok", SECR: "fake token goes here" });
    expect(checkWoff2(f).join()).toMatch(/table named "SECR", which is not a registered font table tag/);
    expect(checkWoff2(woff2({ HVAR: "ok", meta: "registered" }))).toEqual([]);
  });
});

describe("62a canary: a modified font in a repository folder is NOT covered (real files, real checks)", () => {
  /** Add one extra table (custom tag, null transform) to a real WOFF2: valid file, header fixed up, the directory and the Brotli block both account for it. */
  function withExtraTable(font: Buffer, tag: string, text: string): Buffer {
    const numTables = font.readUInt16BE(12);
    let o = 48;
    const readB128 = () => {
      let v = 0;
      for (;;) {
        const c = font[o++];
        v = v * 128 + (c & 0x7f);
        if (!(c & 0x80)) return v;
      }
    };
    for (let i = 0; i < numTables; i++) {
      const flags = font[o++];
      if ((flags & 63) === 63) o += 4; // spelled-out tag
      readB128(); // origLength
      const glyfOrLoca = (flags & 63) === 10 || (flags & 63) === 11; // known-tag indexes of glyf and loca: version 0 is the transform
      if (glyfOrLoca ? flags >> 6 === 0 : flags >> 6 !== 0) readB128(); // transformLength
    }
    const dirEnd = o;
    const raw = brotliDecompressSync(font.subarray(dirEnd, dirEnd + font.readUInt32BE(20)));
    const add = Buffer.from(text, "utf8");
    const dir = Buffer.concat([font.subarray(48, dirEnd), Buffer.from([63]), Buffer.from(tag, "latin1"), base128(add.length)]);
    const comp = brotliCompressSync(Buffer.concat([raw, add]));
    const body = Buffer.concat([dir, comp, Buffer.alloc((4 - ((48 + dir.length + comp.length) % 4)) % 4)]);
    const h = Buffer.from(font.subarray(0, 48));
    h.writeUInt32BE(48 + body.length, 8);
    h.writeUInt16BE(numTables + 1, 12);
    h.writeUInt32BE(comp.length, 20);
    return Buffer.concat([h, body]);
  }

  const GEIST_NPM = ["node_modules/geist/dist/fonts/geist-sans/Geist-Variable.woff2", "node_modules/geist/dist/fonts/geist-mono/GeistMono-Variable.woff2"];
  /** Copy the real fonts, licence files, the npm copies of the Geist fonts and the manifest into a fresh folder (no git there: the folder is walked). Every entry of the COPY gets a person's sign-off (the real manifest is PENDING until the Skeptic signs). */
  function copyOfRepoFonts(): string {
    const dir = mkdtempSync(path.join(tmpdir(), "spectravo-fontcanary-"));
    mkdirSync(path.join(dir, "docs"), { recursive: true });
    mkdirSync(path.join(dir, "src/app/sv/fonts"), { recursive: true });
    for (const f of GEIST_NPM) {
      mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      writeFileSync(path.join(dir, f), readFileSync(path.join(repoRoot, f)));
    }
    const manifest = JSON.parse(readFileSync(path.join(repoRoot, "docs/font-manifest.json"), "utf8")) as FontManifest;
    for (const e of Object.values(manifest.fonts)) Object.assign(e, { signoff: "Canary person 2026-12-10", signedSha256: e.sha256 });
    writeFileSync(path.join(dir, "docs/font-manifest.json"), JSON.stringify(manifest));
    for (const f of listRepoFiles().filter((x) => x.startsWith("src/app/sv/fonts/"))) writeFileSync(path.join(dir, f), readFileSync(path.join(repoRoot, f)));
    return dir;
  }
  /** Put new bytes at a font path of the copy and make the manifest agree with them AND carry a sign-off for them (what someone who edits the manifest too would do). */
  function replaceAndSelfSign(dir: string, file: string, bytes: Buffer, entryFrom = file): void {
    writeFileSync(path.join(dir, file), bytes);
    const mf = path.join(dir, "docs/font-manifest.json");
    const manifest = JSON.parse(readFileSync(mf, "utf8")) as FontManifest;
    manifest.fonts[file] = { ...manifest.fonts[entryFrom], sha256: sha256Hex(bytes), signedSha256: sha256Hex(bytes), signoff: "Attacker 2026-12-10" };
    writeFileSync(mf, JSON.stringify(manifest));
  }
  const FONT = "src/app/sv/fonts/Geist-Variable.woff2";

  it("the untouched copy (with a sign-off) is covered", () => {
    const dir = copyOfRepoFonts();
    try {
      const { covered, problems } = fontCoverage(dir);
      expect(problems).toEqual([]);
      expect(covered.has(FONT)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the same copy as it is committed when nobody has signed (PENDING): not covered", () => {
    const dir = copyOfRepoFonts();
    try {
      const mf = path.join(dir, "docs/font-manifest.json");
      const manifest = JSON.parse(readFileSync(mf, "utf8")) as FontManifest;
      manifest.fonts[FONT].signoff = "PENDING";
      writeFileSync(mf, JSON.stringify(manifest));
      const { covered, problems } = fontCoverage(dir);
      expect(covered.has(FONT)).toBe(false);
      expect(problems.join("\n")).toMatch(/Geist-Variable\.woff2: sign-off is "PENDING", not a person and a date/);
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

  it("bytes appended to the font AND the manifest sha256 + sign-off updated to match: still not covered (the structure check)", () => {
    const dir = copyOfRepoFonts();
    try {
      const bytes = Buffer.concat([readFileSync(path.join(dir, FONT)), Buffer.from("password = " + ["abcd", "efgh", "ijkl", "mnop"].join("-"))]); // fake built at run time: the literal matches our own Bluesky app-password rule in the history scan
      replaceAndSelfSign(dir, FONT, bytes);
      const { covered, problems } = fontCoverage(dir);
      expect(covered.has(FONT)).toBe(false);
      expect(problems.join("\n")).toMatch(/Geist-Variable\.woff2: .*trailing byte/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("changing the font and updating only sha256, leaving the old person's sign-off: not covered (the sign-off was for other bytes)", () => {
    const dir = copyOfRepoFonts();
    try {
      const f = path.join(dir, "src/app/sv/fonts/BricolageGrotesque-Variable.woff2");
      const other = withExtraTable(readFileSync(f), "meta", "registered tag, other bytes");
      writeFileSync(f, other);
      const mf = path.join(dir, "docs/font-manifest.json");
      const manifest = JSON.parse(readFileSync(mf, "utf8")) as FontManifest;
      manifest.fonts["src/app/sv/fonts/BricolageGrotesque-Variable.woff2"].sha256 = sha256Hex(other);
      writeFileSync(mf, JSON.stringify(manifest));
      const { covered, problems } = fontCoverage(dir);
      expect(covered.has("src/app/sv/fonts/BricolageGrotesque-Variable.woff2")).toBe(false);
      expect(problems.join("\n")).toMatch(/BricolageGrotesque-Variable\.woff2: the sign-off was given for a different file/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("S-123 mutant F5: a NEW font = Geist + a hidden table SECR (a fake token) with its own manifest entry, source and sign-off: not covered", () => {
    const dir = copyOfRepoFonts();
    try {
      const token = "ghp_" + "x".repeat(36); // a fake GitHub token, assembled at run time
      const evil = withExtraTable(readFileSync(path.join(dir, FONT)), "SECR", token);
      expect(checkWoff2(evil).join()).not.toMatch(/trailing|hidden bytes|cut off/); // it is a perfectly well-formed WOFF2: only the tag name gives it away
      replaceAndSelfSign(dir, "src/app/sv/fonts/Evil.woff2", evil, FONT);
      const { covered, problems } = fontCoverage(dir);
      expect(covered.has("src/app/sv/fonts/Evil.woff2")).toBe(false);
      expect(problems.join("\n")).toMatch(/Evil\.woff2: has a table named "SECR"/);
      expect(covered.has(FONT)).toBe(true); // the real font next to it is untouched
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("S-123 mutant F6: Geist replaced in place by Geist + a hidden table, manifest sha256 AND sign-off rewritten to match: not covered (not the npm package's bytes)", () => {
    const dir = copyOfRepoFonts();
    try {
      // 'DSIG' is a registered tag, so the table check lets it pass: only the byte comparison with node_modules/geist can catch this
      const evil = withExtraTable(readFileSync(path.join(dir, FONT)), "DSIG", "a registered tag holding anything at all");
      expect(checkWoff2(evil)).toEqual([]);
      replaceAndSelfSign(dir, FONT, evil);
      const { covered, problems } = fontCoverage(dir);
      expect(covered.has(FONT)).toBe(false);
      expect(problems.join("\n")).toMatch(/Geist-Variable\.woff2: NOT the same bytes as the npm package copy/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the npm copy missing (no npm ci): not covered, never silently skipped", () => {
    const dir = copyOfRepoFonts();
    try {
      rmSync(path.join(dir, "node_modules"), { recursive: true, force: true });
      const { covered, problems } = fontCoverage(dir);
      expect(covered.has(FONT)).toBe(false);
      expect(problems.join("\n")).toMatch(/Geist-Variable\.woff2: the npm copy .* is missing \(run npm ci\)/);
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

  it("every .woff2 is in docs/font-manifest.json with its current sha256, a source URL, a licence file and a person's sign-off for these bytes, and is structurally clean (red until a person signs: PENDING fails)", () => {
    expect(cov.problems).toEqual([]);
    expect([...cov.covered].sort()).toEqual(fonts);
  });

  it("the manifest names no font that is not a .woff2 (nothing else can be covered)", () => {
    const manifest = JSON.parse(readRepoFile("docs/font-manifest.json")) as FontManifest;
    expect(Object.keys(manifest.fonts).filter((f) => !isCoverableFontPath(f))).toEqual([]);
  });

  it("the two Geist fonts are pinned to the npm package copy (the entry cannot just drop sameBytesAs), and the pin points into geist", () => {
    const manifest = JSON.parse(readRepoFile("docs/font-manifest.json")) as FontManifest;
    expect(manifest.fonts["src/app/sv/fonts/Geist-Variable.woff2"]?.sameBytesAs).toBe("node_modules/geist/dist/fonts/geist-sans/Geist-Variable.woff2");
    expect(manifest.fonts["src/app/sv/fonts/GeistMono-Variable.woff2"]?.sameBytesAs).toBe("node_modules/geist/dist/fonts/geist-mono/GeistMono-Variable.woff2");
  });
});
