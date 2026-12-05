import path from "node:path";
import type { NextConfig } from "next";
import { BASE_PATH } from "./src/lib/site";

// The marketing site is a separate, fully static app (`next build` writes plain HTML/CSS/JS to ./out).
// It is NOT part of the self-host Docker image (see the repo's .dockerignore).
//
// Why the root is the repo, not this folder: the status demo imports the app's REAL, pure wording
// modules (../src/lib/status.ts, ../src/providers/bluesky-errors.ts) so the page can't drift from the
// product. Turbopack only resolves files inside its root, so the root has to include ../src.
const nextConfig: NextConfig = {
  output: "export",
  // "" at a domain root, "/spectravo" on GitHub Pages (SITE_BASE_PATH, see src/lib/site.ts). Next prefixes /_next, links and
  // metadata icons itself; plain <img src> goes through withBase() in src/lib/assets.ts.
  basePath: BASE_PATH || undefined,
  images: { unoptimized: true },
  turbopack: {
    root: path.join(__dirname, ".."),
    rules: {
      "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" },
    },
  },
};

export default nextConfig;
