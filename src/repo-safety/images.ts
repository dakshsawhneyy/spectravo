// Image checks (test 62e): every image in the repository, every type.
//
// What can leak through an image, and what is checked:
//   * trailing bytes after the end marker: a cropped screenshot that still holds the cropped-out pixels (the "aCropalypse"
//     class: Windows Snipping Tool, CVE-2023-28303) keeps the old image data after the new end marker;
//   * metadata: EXIF/XMP/text chunks carry file paths, user names, GPS, tool names, sometimes the whole source;
//   * a SVG can carry a script, editor metadata with local paths, and comments;
//   * a sha256 manifest with a sign-off: a new or changed image fails until a human has looked at it and listed it.
// The checks parse the container formats by hand (about 150 lines) on purpose: no image library, no new dependency.
// Each check returns plain-words problems. An empty list means the file is structurally clean (it says nothing about what is
// DRAWN in the picture: that is the sign-off in the manifest, a human looking at it).

import { createHash } from "node:crypto";

export type ImageKind = "png" | "jpeg" | "webp" | "gif" | "svg" | "ico" | "other";

export const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif", "svg", "ico", "avif", "bmp", "tif", "tiff", "heic"] as const;

export function isImagePath(file: string): boolean {
  const ext = file.split(".").pop()?.toLowerCase() ?? "";
  return (IMAGE_EXTENSIONS as readonly string[]).includes(ext);
}

export function kindOfPath(file: string): ImageKind {
  const ext = file.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "png") return "png";
  if (ext === "jpg" || ext === "jpeg") return "jpeg";
  if (ext === "webp") return "webp";
  if (ext === "gif") return "gif";
  if (ext === "svg") return "svg";
  if (ext === "ico") return "ico";
  return "other";
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

const u32be = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const u32le = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const ascii = (b: Uint8Array, o: number, n: number) => String.fromCharCode(...b.subarray(o, o + n));

// ---- PNG ----------------------------------------------------------------------------------------------------------
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_BAD_CHUNKS: Record<string, string> = {
  tEXt: "a text chunk (free-form metadata)",
  zTXt: "a compressed text chunk (free-form metadata)",
  iTXt: "an international text chunk (free-form metadata, often XMP)",
  eXIf: "an EXIF chunk (camera, GPS, paths)",
  tIME: "a modification-time chunk",
};

export function checkPng(b: Uint8Array): string[] {
  if (b.length < 8 || PNG_SIGNATURE.some((v, i) => b[i] !== v)) return ["not a PNG (bad signature)"];
  const problems: string[] = [];
  let o = 8;
  let sawIend = false;
  while (o + 12 <= b.length) {
    const len = u32be(b, o);
    const type = ascii(b, o + 4, 4);
    const end = o + 12 + len;
    if (end > b.length) {
      problems.push(`chunk ${type} runs past the end of the file (truncated)`);
      break;
    }
    if (PNG_BAD_CHUNKS[type]) problems.push(`contains ${PNG_BAD_CHUNKS[type]} (${type})`);
    o = end;
    if (type === "IEND") {
      sawIend = true;
      break;
    }
  }
  if (!sawIend) problems.push("no IEND chunk (file is cut off or damaged)");
  else if (o < b.length) problems.push(`${b.length - o} trailing byte(s) after IEND (possible leftover of a cropped image)`);
  return problems;
}

// ---- JPEG ---------------------------------------------------------------------------------------------------------
export function checkJpeg(b: Uint8Array): string[] {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return ["not a JPEG (no SOI marker)"];
  const problems: string[] = [];
  let o = 2;
  let sawEoi = false;
  while (o + 1 < b.length) {
    if (b[o] !== 0xff) {
      problems.push("damaged: expected a marker");
      break;
    }
    while (o < b.length && b[o] === 0xff) o++; // fill bytes
    const marker = b[o++];
    if (marker === 0xd9) {
      sawEoi = true;
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue; // markers without a length
    if (o + 2 > b.length) break;
    const len = (b[o] << 8) | b[o + 1];
    if (marker === 0xe1) problems.push("contains an APP1 segment (EXIF or XMP metadata)");
    if (marker === 0xed) problems.push("contains an APP13 segment (Photoshop/IPTC metadata)");
    if (marker === 0xfe) problems.push("contains a comment segment");
    if (marker === 0xec) problems.push("contains an APP12 segment (vendor metadata)");
    o += len;
    if (marker === 0xda) {
      // entropy-coded data until the next real marker (FF followed by something other than 00 or RSTn)
      while (o + 1 < b.length) {
        if (b[o] === 0xff && b[o + 1] !== 0x00 && !(b[o + 1] >= 0xd0 && b[o + 1] <= 0xd7) && b[o + 1] !== 0xff) break;
        o++;
      }
    }
  }
  if (!sawEoi) problems.push("no EOI marker (file is cut off or damaged)");
  else if (o < b.length) problems.push(`${b.length - o} trailing byte(s) after the end-of-image marker (possible leftover of a cropped image)`);
  return problems;
}

// ---- WebP ---------------------------------------------------------------------------------------------------------
export function checkWebp(b: Uint8Array): string[] {
  if (b.length < 12 || ascii(b, 0, 4) !== "RIFF" || ascii(b, 8, 4) !== "WEBP") return ["not a WebP (no RIFF/WEBP header)"];
  const problems: string[] = [];
  const declared = u32le(b, 4) + 8;
  if (declared < b.length) problems.push(`${b.length - declared} trailing byte(s) after the RIFF container (possible leftover of a cropped image)`);
  if (declared > b.length) problems.push("the RIFF size is larger than the file (cut off or damaged)");
  let o = 12;
  const limit = Math.min(declared, b.length);
  while (o + 8 <= limit) {
    const fourcc = ascii(b, o, 4);
    const size = u32le(b, o + 4);
    if (fourcc === "EXIF") problems.push("contains an EXIF chunk");
    if (fourcc === "XMP ") problems.push("contains an XMP chunk");
    o += 8 + size + (size % 2);
  }
  if (o < limit) problems.push("chunk sizes do not add up to the container size (damaged)");
  return problems;
}

// ---- GIF ----------------------------------------------------------------------------------------------------------
export function checkGif(b: Uint8Array): string[] {
  const head = b.length >= 6 ? ascii(b, 0, 6) : "";
  if (head !== "GIF87a" && head !== "GIF89a") return ["not a GIF (bad header)"];
  const problems: string[] = [];
  let o = 6;
  if (b.length < 13) return ["cut off"];
  const packed = b[10];
  o = 13;
  if (packed & 0x80) o += 3 * (1 << ((packed & 7) + 1));
  const skipSubBlocks = () => {
    while (o < b.length && b[o] !== 0) o += b[o] + 1;
    o += 1;
  };
  let sawTrailer = false;
  while (o < b.length) {
    const block = b[o++];
    if (block === 0x3b) {
      sawTrailer = true;
      break;
    }
    if (block === 0x21) {
      const label = b[o++];
      if (label === 0xfe) problems.push("contains a comment extension");
      if (label === 0xff) {
        const app = ascii(b, o + 1, Math.min(11, Math.max(0, b.length - o - 1)));
        if (app.startsWith("XMP")) problems.push("contains an XMP extension");
      }
      skipSubBlocks();
    } else if (block === 0x2c) {
      o += 8;
      const lp = b[o++];
      if (lp & 0x80) o += 3 * (1 << ((lp & 7) + 1));
      o += 1; // LZW minimum code size
      skipSubBlocks();
    } else {
      problems.push("damaged: unknown block");
      break;
    }
  }
  if (!sawTrailer) problems.push("no GIF trailer (file is cut off or damaged)");
  else if (o < b.length) problems.push(`${b.length - o} trailing byte(s) after the GIF trailer`);
  return problems;
}

// ---- SVG ----------------------------------------------------------------------------------------------------------
export function checkSvg(b: Uint8Array): string[] {
  const text = Buffer.from(b).toString("utf8");
  const problems: string[] = [];
  if (!/<svg[\s>]/.test(text)) return ["not an SVG (no <svg> element)"];
  if (/<script[\s>]/i.test(text)) problems.push("contains a <script> element");
  if (/\son[a-z]+\s*=/i.test(text)) problems.push("contains an inline event handler (onload=, onclick= ...)");
  if (/<foreignObject[\s>]/i.test(text)) problems.push("contains <foreignObject> (embedded HTML)");
  if (/<metadata[\s>]/i.test(text) || /<rdf:/i.test(text)) problems.push("contains a <metadata>/RDF block");
  if (/(inkscape|sodipodi):/i.test(text)) problems.push("contains Inkscape/Sodipodi editor attributes (they hold local file paths)");
  if (/<!--/.test(text)) problems.push("contains an XML comment");
  if (/<!ENTITY/i.test(text)) problems.push("declares an XML entity");
  if (/(?:href|src)\s*=\s*["']\s*(?:https?:)?\/\//i.test(text)) problems.push("loads something from another host");
  if (/[A-Za-z]:\\\\?(Users|Documents)|\/(home|Users)\/[A-Za-z0-9_.-]+/.test(text)) problems.push("contains what looks like a local file path");
  const tail = text.slice(text.lastIndexOf("</svg>") + 6);
  if (text.includes("</svg>") && tail.trim() !== "") problems.push("has content after </svg>");
  return problems;
}

// ---- ICO ----------------------------------------------------------------------------------------------------------
// An ICO is a small directory (6-byte header + 16 bytes per entry) followed by the pictures. Each picture is either a BMP-style DIB or
// a whole PNG file, so a PNG inside an icon can carry text chunks or trailing bytes like any PNG (S-092 R4: this used to be unchecked).
export function checkIco(b: Uint8Array): string[] {
  if (b.length < 6 || b[0] !== 0 || b[1] !== 0 || (b[2] !== 1 && b[2] !== 2) || b[3] !== 0) return ["not an ICO/CUR (bad header)"];
  const count = b[4] | (b[5] << 8);
  if (count === 0) return ["an ICO with no pictures"];
  if (6 + 16 * count > b.length) return ["the ICO directory runs past the end of the file (cut off or damaged)"];
  const problems: string[] = [];
  const entries: { index: number; size: number; offset: number }[] = [];
  for (let i = 0; i < count; i++) {
    const e = 6 + 16 * i;
    entries.push({ index: i + 1, size: u32le(b, e + 8), offset: u32le(b, e + 12) });
  }
  for (const { index, size, offset } of entries) {
    if (offset + size > b.length || size === 0) {
      problems.push(`picture ${index} runs past the end of the file (cut off or damaged)`);
      continue;
    }
    const data = b.subarray(offset, offset + size);
    if (data.length >= 8 && PNG_SIGNATURE.every((v, i) => data[i] === v)) {
      for (const p of checkPng(data)) problems.push(`picture ${index} (PNG inside the icon): ${p}`);
    }
  }
  // Bytes that no directory entry accounts for (before, between or after the pictures) can hold anything.
  const sorted = [...entries].sort((x, y) => x.offset - y.offset);
  let expected = 6 + 16 * count;
  for (const { index, size, offset } of sorted) {
    if (offset > expected) problems.push(`${offset - expected} unaccounted byte(s) before picture ${index}`);
    if (offset < expected) problems.push(`picture ${index} overlaps another part of the file`);
    expected = Math.max(expected, offset + size);
  }
  if (expected < b.length) problems.push(`${b.length - expected} trailing byte(s) after the last picture (possible hidden data)`);
  return problems;
}

/** Structural check by file type. Types without a parser here return no problems and are covered by the manifest sign-off only. */
export function checkImage(file: string, bytes: Uint8Array): string[] {
  switch (kindOfPath(file)) {
    case "png":
      return checkPng(bytes);
    case "jpeg":
      return checkJpeg(bytes);
    case "webp":
      return checkWebp(bytes);
    case "gif":
      return checkGif(bytes);
    case "svg":
      return checkSvg(bytes);
    case "ico":
      return checkIco(bytes);
    default:
      return [];
  }
}

// ---- manifest -----------------------------------------------------------------------------------------------------
export interface ManifestEntry {
  sha256: string;
  /** Who looked at the picture and when, e.g. "spectravo-skeptic 2026-12-08". "PENDING" until someone has. */
  signoff: string;
}
export interface ImageManifest {
  version: 1;
  note: string;
  images: Record<string, ManifestEntry>;
}

/** A real sign-off is a person and a date. "PENDING" (what `image-manifest.mjs --write` puts in) and other placeholders are not one. */
export function isRealSignoff(signoff: string): boolean {
  const s = signoff.trim();
  if (s === "" || /^(pending|todo|tbd|none|n\/a|ok)\b/i.test(s)) return false;
  return /\b\d{4}-\d{2}-\d{2}\b/.test(s);
}

/** Compare the images found in the repo with the manifest. Returns plain-words problems. */
export function compareWithManifest(found: Record<string, string>, manifest: ImageManifest): string[] {
  const problems: string[] = [];
  for (const [file, sha] of Object.entries(found)) {
    const entry = manifest.images[file];
    if (!entry) problems.push(`${file}: not in docs/image-manifest.json (new image: add it with its sha256 after someone has looked at it)`);
    else if (entry.sha256 !== sha) problems.push(`${file}: content changed (sha256 differs from the manifest): look at it again, then update the manifest`);
    else if (!entry.signoff || entry.signoff.trim() === "") problems.push(`${file}: no sign-off text in the manifest`);
    else if (!isRealSignoff(entry.signoff)) problems.push(`${file}: sign-off is "${entry.signoff.trim().slice(0, 40)}", not a person and a date (YYYY-MM-DD): nobody has looked at this picture yet`);
  }
  for (const file of Object.keys(manifest.images)) {
    if (!(file in found)) problems.push(`${file}: listed in the manifest but not in the repository (remove the stale entry)`);
  }
  return problems;
}
