import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

// Only the break-it test that restarts the database server (it cannot share a run with other tests).
//   PG_RESTART_CMD="docker stop <id> && sleep 8 && docker start <id>"  npm run test:breakit
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    environment: "node",
    include: ["src/**/*.breakit.test.ts"],
    fileParallelism: false,
  },
});
