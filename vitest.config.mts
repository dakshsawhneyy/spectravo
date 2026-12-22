import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    // Same "@/..." shortcut as tsconfig.json, so tests can import like the app does.
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // The integration tests share ONE Postgres, and the worker's sweeper/resolver/alert loops
    // (which these tests call directly) look at the WHOLE database. Two test files running at the
    // same time would publish each other's posts. So files run one after another.
    fileParallelism: false,
    // S-190: after each integration file, look at the publish queue and fail the file that leaves too many due jobs behind.
    setupFiles: ["./src/test-support/queue-backlog-guard.ts"],
    // The Postgres-restart test is not part of `npm test`: it restarts the whole database server,
    // which would break every other test. It has its own command (npm run test:breakit).
    exclude: ["**/node_modules/**", "**/*.breakit.test.ts"],
  },
});
