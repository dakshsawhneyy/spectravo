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
// Until each scene has its own pose, use the bot from Daksh's set whose pose fits best.
const SCENE_BOT: Record<string, string> = {
  "hero-wave": "bot-post",
  install: "bot-scheduled", // sitting
  connect: "bot-retrying", // walking
  calendar: "bot-post", // waving
  phone: "bot-live", // cheering
  clock: "bot-scheduled",
  magnifier: "bot-unsure", // thinking
  note: "bot-failed",
  cheer: "bot-live",
};
export const art = (name: string) => find("art", name) ?? (SCENE_BOT[name] ? find("art", SCENE_BOT[name]) : null);

/** The six bots, each with its main colour, for the colour-cycling bot. */
export const BOT_SET = [
  { name: "post", color: "#ff7f5c" },
  { name: "failed", color: "#2f6bff" },
  { name: "scheduled", color: "#2f9e5f" },
  { name: "unsure", color: "#8a4bd6" },
  { name: "retrying", color: "#ff6fa8" },
  { name: "live", color: "#c9d82c" },
];
export const bots = () => BOT_SET.flatMap((b) => {
  const src = find("art", `bot-${b.name}`);
  return src ? [{ src, color: b.color }] : [];
});
/** Real app screenshots from public/shots (captured from the app with sample data). */
export const shot = (name: string) => find("shots", name);

export const FACE_KINDS = ["post", "scheduled", "retrying", "unsure", "live", "failed"] as const;
export type FaceKind = (typeof FACE_KINDS)[number];
export const faces = () => Object.fromEntries(FACE_KINDS.map((k) => [k, art(`face-${k}`)])) as Record<FaceKind, string | null>;
