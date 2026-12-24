import path from "node:path";
import { defineConfig } from "vitest/config";

// Tests for the website's own logic (src/lib/tools). They import the app's real rules from ../src/platforms,
// exactly like the pages do, so a test and a page can never count differently.
export default defineConfig({
  resolve: {
    alias: [
      { find: /^~\//, replacement: `${path.resolve(import.meta.dirname, "src")}/` },
      { find: /^@\/platforms\//, replacement: `${path.resolve(import.meta.dirname, "../src/platforms")}/` },
      { find: /^@\/lib\//, replacement: `${path.resolve(import.meta.dirname, "../src/lib")}/` },
      { find: /^@\/providers\//, replacement: `${path.resolve(import.meta.dirname, "../src/providers")}/` },
      // same reason as turbopack.resolveAlias in next.config.ts
      { find: /^twitter-text$/, replacement: path.resolve(import.meta.dirname, "node_modules/twitter-text") },
    ],
  },
  test: { include: ["src/**/*.test.ts", "src/**/*.test.tsx", "scripts/**/*.test.ts"], environment: "node" },
});
