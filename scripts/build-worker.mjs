// Bundles the worker and the migrate script into single files under dist/.
//
// Why: the Docker image should be small. Next.js already traces and copies just
// the files the website needs (output: "standalone"). The worker is not part of
// Next.js, so we use esbuild to pack it, plus the few libraries it imports
// (pg, pg-boss, drizzle-orm), into one file each. Then the image does not need a
// full node_modules folder, and `node dist/worker.js` just works.
//
// esbuild also understands the "@/..." import alias from tsconfig.json,
// so the worker can import the same files as the website.
import { build } from "esbuild";

await build({
  entryPoints: {
    worker: "src/worker/index.ts",
    migrate: "src/db/migrate.ts",
  },
  outdir: "dist",
  // .mjs tells Node "this is an ES module" without needing "type": "module"
  // in package.json (which would change how the rest of the project loads).
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  // Some bundled libraries (pg) use `require()`. In an ESM file that does not
  // exist, so we create one. Standard workaround, harmless otherwise.
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
  // pg optionally loads a native add-on if installed; we do not use it.
  external: ["pg-native"],
  logLevel: "info",
});
