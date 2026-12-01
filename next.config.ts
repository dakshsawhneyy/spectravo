import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // "standalone" makes `next build` copy only the files the server really needs
  // into .next/standalone. That is what keeps the Docker image small.
  output: "standalone",

  // We do not use next/image (no photos in v1), so turn the optimizer off and
  // keep `sharp` (native image libraries, ~45 MB) out of the traced files.
  images: { unoptimized: true },
  outputFileTracingExcludes: {
    "*": ["node_modules/sharp/**", "node_modules/@img/**"],
  },

  // Tailwind v4 needs this loader rule for Turbopack (the default bundler).
  // It came from the create-next-app template; leave it as is.
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
