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
// The five "buddies" (Daksh's Gemini set): teal = new post (party hat), lavender = scheduled (nightcap),
// yellow = not sure yet ("?"), green = live (stars), red = failed (plaster + note).
const SCENE_BOT: Record<string, string> = {
  "hero-wave": "buddy-post",
  install: "buddy-post",
  connect: "buddy-unsure",
  calendar: "buddy-scheduled",
  phone: "buddy-live",
  clock: "buddy-scheduled",
  magnifier: "buddy-unsure",
  note: "buddy-failed",
  cheer: "buddy-live",
};
export const art = (name: string) => find("art", name) ?? (SCENE_BOT[name] ? find("art", SCENE_BOT[name]) : null);

/** The six bots, each with its main colour, for the colour-cycling bot. */
export const BOT_SET = [
  { name: "post", color: "#1fd1c1" },
  { name: "scheduled", color: "#b49cf0" },
  { name: "unsure", color: "#ffd02e" },
  { name: "live", color: "#3fd24a" },
  { name: "failed", color: "#ff4b3e" },
];
export const bots = () => BOT_SET.flatMap((b) => {
  const src = find("art", `buddy-${b.name}`);
  return src ? [{ src, color: b.color }] : [];
});
/** Real app screenshots from public/shots (captured from the app with sample data). */
export const shot = (name: string) => find("shots", name);

export const FACE_KINDS = ["post", "scheduled", "retrying", "unsure", "live", "failed"] as const;
export type FaceKind = (typeof FACE_KINDS)[number];
// The buddies set has 5 characters; "retrying" borrows the teal one until it gets its own.
const FACE_ALIAS: Partial<Record<FaceKind, FaceKind>> = { retrying: "post" };
export const faces = () =>
  Object.fromEntries(FACE_KINDS.map((k) => [k, find("art", `face-${k}`) ?? (FACE_ALIAS[k] ? find("art", `face-${FACE_ALIAS[k]}`) : null)])) as Record<FaceKind, string | null>;
