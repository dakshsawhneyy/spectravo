import crypto from "node:crypto";
// Build-time lookup of image assets in /public. Server-only (runs during `next build`).
// Art and screenshots arrive over time; a missing file renders a clearly-labelled placeholder instead.
import fs from "node:fs";
import path from "node:path";
import { withBase } from "./site";

const PUBLIC = path.join(process.cwd(), "public");
const EXT = [".webp", ".png", ".jpg"];

function find(dir: string, name: string): string | null {
  for (const e of EXT) {
    const file = path.join(PUBLIC, dir, name + e);
    // ?v=<content hash>: when an image is replaced its URL changes, so browsers never show a stale cached copy
    if (fs.existsSync(file)) return withBase(`/${dir}/${name}${e}?v=${crypto.createHash("sha1").update(fs.readFileSync(file)).digest("hex").slice(0, 8)}`);
  }
  return null;
}

/** Character art from public/art (see C:\\spectravo\\website_assets\\ART-PROMPTS.md). */
// Until each scene has its own pose, use the buddy from Daksh's set whose pose fits best.
// The six "buddies" (Daksh's Gemini art): teal = new post (party hat), lavender = scheduled (nightcap),
// blue = retrying (sweatband; its own Gemini image, not one of the original row), yellow = not sure yet ("?"),
// green = live (stars), red = failed (plaster + note).
const SCENE_BUDDY: Record<string, string> = {
  "hero-wave": "buddy-post",
  install: "buddy-post",
  connect: "buddy-retrying",
  calendar: "buddy-scheduled",
  phone: "buddy-live",
  clock: "buddy-scheduled",
  magnifier: "buddy-unsure",
  note: "buddy-failed",
  cheer: "buddy-live",
};
export const art = (name: string) => find("art", name) ?? (SCENE_BUDDY[name] ? find("art", SCENE_BUDDY[name]) : null);

/** The six buddies, each with its main colour, for the colour-cycling buddy. */
export const BUDDY_SET = [
  { name: "post", color: "#1fd1c1" },
  { name: "scheduled", color: "#b49cf0" },
  { name: "retrying", color: "#2f62e6" },
  { name: "unsure", color: "#ffd02e" },
  { name: "live", color: "#3fd24a" },
  { name: "failed", color: "#ff4b3e" },
];
export const buddies = () => BUDDY_SET.flatMap((b) => {
  const src = find("art", `buddy-${b.name}`);
  return src ? [{ src, color: b.color }] : [];
});
/** Real app screenshots from public/shots (captured from the app with sample data). */
export const shot = (name: string) => find("shots", name);

export const FACE_KINDS = ["post", "scheduled", "retrying", "unsure", "live", "failed"] as const;
export type FaceKind = (typeof FACE_KINDS)[number];
export const faces = () => Object.fromEntries(FACE_KINDS.map((k) => [k, find("art", `face-${k}`)])) as Record<FaceKind, string | null>;
