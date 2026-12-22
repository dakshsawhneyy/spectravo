import path from "node:path";
import type { NextConfig } from "next";
import { BASE_PATH } from "./src/lib/site";

// The marketing site is a separate, fully static app (`next build` writes plain HTML/CSS/JS to ./out).
// It is NOT part of the self-host Docker image (see the repo's .dockerignore).
//
// Why the root is the repo, not this folder: the status demo imports the app's REAL, pure wording
// modules (../src/lib/status-words.ts, ../src/providers/bluesky-errors.ts), and the free tool pages import its REAL, pure text rules
// (../src/platforms/rules), so the page can't drift from the
// product. Turbopack only resolves files inside its root, so the root has to include ../src.
const nextConfig: NextConfig = {
  output: "export",
  // Every page is written as <folder>/index.html, which every static host (GitHub Pages, S3, a plain file server) serves at
  // <folder>/ with no rewrite rule. The free tool pages (/tools/...) rely on it.
  trailingSlash: true,
  // "" at a domain root, "/spectravo" on GitHub Pages (SITE_BASE_PATH, see src/lib/site.ts). Next prefixes /_next, links and
  // metadata icons itself; plain <img src> goes through withBase() in src/lib/assets.ts.
  basePath: BASE_PATH || undefined,
  images: { unoptimized: true },
  turbopack: {
    root: path.join(__dirname, ".."),
    // The app's rules (../src/platforms/rules) import `twitter-text`. Looked up from ../src that package is not found in a
    // website-only install (there is no ../node_modules), so point it at this folder's own copy.
    resolveAlias: { "twitter-text": "./node_modules/twitter-text" },
    rules: {
      "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" },
    },
  },
};

export default nextConfig;
