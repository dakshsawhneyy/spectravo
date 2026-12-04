// Build-time lookup of image assets in /public. Server-only (runs during `next build`).
// Art and screenshots arrive over time; a missing file renders a clearly-labelled placeholder instead.
import fs from "node:fs";
import path from "node:path";

const PUBLIC = path.join(process.cwd(), "public");
const EXT = [".webp", ".png", ".jpg"];

function find(dir: string, name: string): string | null {
  for (const e of EXT) {
    if (fs.existsSync(path.join(PUBLIC, dir, name + e))) return `/${dir}/${name}${e}`;
  }
  return null;
}

/** Character art from public/art (see C:\\spectravo\\website_assets\\ART-PROMPTS.md). */
export const art = (name: string) => find("art", name) ?? (name.startsWith("face-") ? find("art", "face") : find("art", "character"));
/** Real app screenshots from public/shots (captured from the app with sample data). */
export const shot = (name: string) => find("shots", name);

export const FACE_KINDS = ["post", "scheduled", "retrying", "unsure", "live", "failed"] as const;
export type FaceKind = (typeof FACE_KINDS)[number];
export const faces = () => Object.fromEntries(FACE_KINDS.map((k) => [k, art(`face-${k}`)])) as Record<FaceKind, string | null>;
