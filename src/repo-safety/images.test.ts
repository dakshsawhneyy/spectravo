import { readFileSync } from "node:fs";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { type ImageManifest, checkGif, checkIco, checkImage, checkJpeg, checkPng, checkSvg, checkWebp, compareWithManifest, isImagePath, isRealSignoff, kindOfPath, sha256Hex } from "./images";
import { fileSize, listRepoFiles, readRepoFile, repoRoot } from "./repo";

// ---- tiny image builders (no image library: the formats are simple enough to build by hand) -----------------------
function crc32(buf: Uint8Array): number {
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
const be32 = (n: number) => Buffer.from([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const le32 = (n: number) => Buffer.from([n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]);
function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  return Buffer.concat([be32(data.length), body, be32(crc32(body))]);
}
function png(extraChunks: Buffer[] = [], trailing: Buffer = Buffer.alloc(0)): Buffer {
  const ihdr = Buffer.concat([be32(1), be32(1), Buffer.from([8, 2, 0, 0, 0])]);
  const idat = deflateSync(Buffer.from([0, 255, 0, 0]));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk("IHDR", ihdr), ...extraChunks, pngChunk("IDAT", idat), pngChunk("IEND", Buffer.alloc(0)), trailing]);
}
function seg(marker: number, payload: Buffer): Buffer {
  return Buffer.concat([Buffer.from([0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 255]), payload]);
}
function jpeg(extra: Buffer[] = [], trailing: Buffer = Buffer.alloc(0)): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\0\0", "binary")),
    ...extra,
    seg(0xdb, Buffer.alloc(65, 1)),
    seg(0xc0, Buffer.from([8, 0, 1, 0, 1, 1, 1, 0x11, 0])),
    seg(0xda, Buffer.from([1, 1, 0, 0, 0x3f, 0])),
    Buffer.from([0x3f, 0x00, 0xff, 0x00, 0x12, 0xff, 0xd9]), // entropy data incl. a stuffed FF00, then EOI
    trailing,
  ]);
}
function webp(extra: Buffer[] = [], trailing: Buffer = Buffer.alloc(0), fixSize = true): Buffer {
  const vp8l = Buffer.concat([Buffer.from("VP8L", "ascii"), le32(6), Buffer.from([0x2f, 0, 0, 0, 0, 0])]);
  const body = Buffer.concat([Buffer.from("WEBP", "ascii"), vp8l, ...extra]);
  return Buffer.concat([Buffer.from("RIFF", "ascii"), le32(fixSize ? body.length : body.length - 4), body, trailing]);
}
function webpChunk(fourcc: string, data: Buffer): Buffer {
  return Buffer.concat([Buffer.from(fourcc, "ascii"), le32(data.length), data, data.length % 2 ? Buffer.from([0]) : Buffer.alloc(0)]);
}
const GIF_1X1 = Buffer.from("47494638396101000100800000000000ffffff21f90401000000002c00000000010001000002024401003b", "hex");

describe("62e the checkers accept clean images", () => {
  it("PNG, JPEG, WebP, GIF, SVG", () => {
    expect(checkPng(png())).toEqual([]);
    expect(checkJpeg(jpeg())).toEqual([]);
    expect(checkWebp(webp())).toEqual([]);
    expect(checkGif(GIF_1X1)).toEqual([]);
    expect(checkSvg(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1"/></svg>\n'))).toEqual([]);
  });
});

describe("62e break-it: each leak is caught", () => {
  it("PNG: trailing bytes after IEND (aCropalypse class), text/EXIF/time chunks, truncation", () => {
    expect(checkPng(png([], Buffer.from("leftover pixels of the uncropped image"))).join()).toMatch(/trailing byte/);
    expect(checkPng(png([pngChunk("tEXt", Buffer.from("Software\0Snip"))])).join()).toMatch(/tEXt/);
    expect(checkPng(png([pngChunk("zTXt", Buffer.from("x\0\0abc"))])).join()).toMatch(/zTXt/);
    expect(checkPng(png([pngChunk("iTXt", Buffer.from("XML:com.adobe.xmp\0\0\0\0\0<x/>"))])).join()).toMatch(/iTXt/);
    expect(checkPng(png([pngChunk("eXIf", Buffer.from("MM\0*"))])).join()).toMatch(/EXIF/);
    expect(checkPng(png([pngChunk("tIME", Buffer.alloc(7))])).join()).toMatch(/tIME/);
    expect(checkPng(png().subarray(0, png().length - 12)).join()).toMatch(/IEND/);
    expect(checkPng(Buffer.from("not a png")).join()).toMatch(/not a PNG/);
  });

  it("JPEG: trailing bytes after EOI, EXIF/XMP (APP1), Photoshop (APP13), comment, truncation", () => {
    expect(checkJpeg(jpeg([], Buffer.from("old image data")))[0]).toMatch(/trailing byte/);
    expect(checkJpeg(jpeg([seg(0xe1, Buffer.from("Exif\0\0MM"))])).join()).toMatch(/APP1/);
    expect(checkJpeg(jpeg([seg(0xed, Buffer.from("Photoshop 3.0\0"))])).join()).toMatch(/APP13/);
    expect(checkJpeg(jpeg([seg(0xfe, Buffer.from("made by someone"))])).join()).toMatch(/comment/);
    expect(checkJpeg(jpeg().subarray(0, jpeg().length - 2)).join()).toMatch(/EOI/);
  });

  it("WebP: trailing bytes beyond the RIFF size, EXIF and XMP chunks", () => {
    expect(checkWebp(webp([], Buffer.from("leftover"))).join()).toMatch(/trailing byte/);
    expect(checkWebp(webp([webpChunk("EXIF", Buffer.from("MM\0*"))])).join()).toMatch(/EXIF/);
    expect(checkWebp(webp([webpChunk("XMP ", Buffer.from("<x/>"))])).join()).toMatch(/XMP/);
    expect(checkWebp(Buffer.from("RIFF....nope")).join()).toMatch(/not a WebP/);
  });

  it("GIF: trailing bytes after the trailer", () => {
    expect(checkGif(Buffer.concat([GIF_1X1, Buffer.from("extra")])).join()).toMatch(/trailing byte/);
  });

  it("SVG: script, handler, metadata, editor paths, comment, external load, trailing content", () => {
    const svg = (inner: string, after = "") => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg">${inner}</svg>${after}`);
    expect(checkSvg(svg("<script>alert(1)</script>")).join()).toMatch(/script/);
    expect(checkSvg(svg('<rect onload="x()"/>')).join()).toMatch(/event handler/);
    expect(checkSvg(svg("<metadata>x</metadata>")).join()).toMatch(/metadata/);
    expect(checkSvg(svg('<rect sodipodi:docname="C:\\Users\\someone\\a.svg"/>')).join()).toMatch(/Inkscape|local file path/);
    expect(checkSvg(svg("<!-- my notes -->")).join()).toMatch(/comment/);
    expect(checkSvg(svg('<image href="https://tracker.example/x.png"/>')).join()).toMatch(/another host/);
    expect(checkSvg(svg("", "\nSECRET NOTES")).join()).toMatch(/after <\/svg>/);
  });

  it("dispatches by file extension; unknown types have no parser and rely on the manifest", () => {
    expect(checkImage("a.png", png([], Buffer.from("x"))).length).toBeGreaterThan(0);
    expect(checkImage("a.WEBP", webp([], Buffer.from("x"))).length).toBeGreaterThan(0);
    expect(checkImage("a.heic", Buffer.from("anything"))).toEqual([]);
    expect(isImagePath("x/y.JPG")).toBe(true);
    expect(isImagePath("x/y.ts")).toBe(false);
  });
});

// ---- ICO (S-092 R4: an .ico used to get `[]` for any content) ---------------------------------------------------------
/** An ICO directory + pictures. Each picture is { data, ... }; entries are laid out one after another, directly after the directory. */
function ico(pictures: Buffer[], trailing: Buffer = Buffer.alloc(0), gap: Buffer = Buffer.alloc(0)): Buffer {
  const header = Buffer.from([0, 0, 1, 0, pictures.length & 255, pictures.length >> 8]);
  let offset = 6 + 16 * pictures.length + gap.length;
  const dir = pictures.map((p) => {
    const e = Buffer.concat([Buffer.from([16, 16, 0, 0, 1, 0, 32, 0]), le32(p.length), le32(offset)]);
    offset += p.length;
    return e;
  });
  return Buffer.concat([header, ...dir, gap, ...pictures, trailing]);
}
/** A BMP-style picture inside an icon (what the Next.js favicon uses): a 40-byte DIB header + pixels, no file header. */
const dib = () => Buffer.concat([le32(40), le32(16), le32(32), Buffer.from([1, 0, 32, 0]), Buffer.alloc(24), Buffer.alloc(16 * 16 * 4 + 16 * 4)]);

describe("62e ICO checks", () => {
  it("accepts a clean icon with BMP pictures and with a clean PNG picture", () => {
    expect(checkIco(ico([dib(), dib()]))).toEqual([]);
    expect(checkIco(ico([png(), dib()]))).toEqual([]);
    expect(checkImage("favicon.ico", ico([dib()]))).toEqual([]);
  });

  it("fails on a PNG picture with a text chunk, a PNG picture with trailing bytes, and trailing bytes after the last picture", () => {
    expect(checkIco(ico([png([pngChunk("tEXt", Buffer.from("Software\0Snip"))])])).join()).toMatch(/picture 1 \(PNG inside the icon\).*tEXt/);
    expect(checkIco(ico([dib(), png([], Buffer.from("leftover pixels"))])).join()).toMatch(/picture 2 \(PNG inside the icon\).*trailing byte/);
    expect(checkIco(ico([dib()], Buffer.from("hidden notes"))).join()).toMatch(/12 trailing byte\(s\) after the last picture/);
    expect(checkImage("favicon.ico", ico([dib()], Buffer.from("hidden notes"))).length).toBeGreaterThan(0);
  });

  it("fails on bytes between the directory and the first picture, on a picture past the end, and on a bad header", () => {
    expect(checkIco(ico([dib()], Buffer.alloc(0), Buffer.from("hidden"))).join()).toMatch(/6 unaccounted byte\(s\) before picture 1/);
    expect(checkIco(ico([dib(), dib()]).subarray(0, 6 + 32 + 200)).join()).toMatch(/runs past the end/);
    expect(checkIco(Buffer.from("anything")).join()).toMatch(/not an ICO/);
    expect(checkIco(Buffer.from([0, 0, 1, 0, 0, 0])).join()).toMatch(/no pictures/);
  });
});

describe("62e manifest comparison (break-it)", () => {
  const manifest: ImageManifest = { version: 1, note: "", images: { "a.png": { sha256: "aa", signoff: "reviewer 2026-12-08" } } };
  it("accepts an exact match", () => {
    expect(compareWithManifest({ "a.png": "aa" }, manifest)).toEqual([]);
  });
  it("fails on a new file, a changed file, a stale entry and an empty sign-off", () => {
    expect(compareWithManifest({ "a.png": "aa", "b.png": "bb" }, manifest).join()).toMatch(/b\.png: not in docs\/image-manifest/);
    expect(compareWithManifest({ "a.png": "zz" }, manifest).join()).toMatch(/content changed/);
    expect(compareWithManifest({}, manifest).join()).toMatch(/stale/);
    expect(compareWithManifest({ "a.png": "aa" }, { ...manifest, images: { "a.png": { sha256: "aa", signoff: " " } } }).join()).toMatch(/no sign-off/);
  });
  it("S-092 R4: PENDING (what `node scripts/image-manifest.mjs --write` writes) FAILS, so running the script is not a sign-off", () => {
    for (const signoff of ["PENDING", "pending", "PENDING - Skeptic to look", "TODO", "ok", "reviewed", "Skeptic", "someone 2026-1-5"]) {
      const m: ImageManifest = { ...manifest, images: { "a.png": { sha256: "aa", signoff } } };
      expect(compareWithManifest({ "a.png": "aa" }, m).join(), `signoff "${signoff}"`).toMatch(/not a person and a date/);
    }
    expect(isRealSignoff("Skeptic S-092 2026-12-08")).toBe(true);
    expect(isRealSignoff("Daksh 2026-12-09")).toBe(true);
  });
});

describe("62e the images in THIS repository", () => {
  const files = listRepoFiles().filter(isImagePath);
  const manifest = JSON.parse(readRepoFile("docs/image-manifest.json")) as ImageManifest;
  const found: Record<string, string> = {};
  for (const f of files) found[f] = sha256Hex(readFileSync(path.join(repoRoot, f)));

  it("every image is listed in docs/image-manifest.json with its current sha256 and a real sign-off (a person and a date)", () => {
    expect(compareWithManifest(found, manifest)).toEqual([]);
  });

  it("no image is waiting for a sign-off: PENDING fails the test, always (S-092 R4)", () => {
    const pending = Object.entries(manifest.images).filter(([, e]) => !isRealSignoff(e.signoff)).map(([f]) => f);
    expect(pending).toEqual([]);
  });

  it("every image is structurally clean (no trailing bytes, no metadata)", () => {
    const problems = files.flatMap((f) => checkImage(f, readFileSync(path.join(repoRoot, f))).map((p) => `${f}: ${p}`));
    expect(problems).toEqual([]);
  });

  it("the favicon is inspected as an icon (not skipped): a real ICO with at least one picture", () => {
    const f = readFileSync(path.join(repoRoot, "src/app/favicon.ico"));
    expect(kindOfPath("src/app/favicon.ico")).toBe("ico");
    expect(f[2]).toBe(1);
    expect(f[4] | (f[5] << 8)).toBeGreaterThan(0);
    expect(checkIco(f)).toEqual([]);
  });

  it("files under public/wizard stay under 300 KB", () => {
    const big = files.filter((f) => f.startsWith("public/wizard/") && fileSize(f) > 300 * 1024);
    expect(big).toEqual([]);
  });
});
