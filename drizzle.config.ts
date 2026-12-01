import { defineConfig } from "drizzle-kit";

// Used by `npm run db:generate` to turn changes in src/db/schema.ts into SQL
// migration files under ./drizzle. We commit those files: they are the
// history of the database, and the migrate step applies them in order.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
});
