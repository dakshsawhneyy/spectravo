import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "@/db/schema";

// One shared Postgres connection pool per process.
//
// Why a global: in `next dev`, files are re-evaluated on every code change.
// Without caching the pool on `globalThis` we would open a new pool each time
// and run out of Postgres connections.
const globalForDb = globalThis as unknown as { spectravoPool?: Pool };

export function getPool(): Pool {
  if (!globalForDb.spectravoPool) {
    const url = process.env.DATABASE_URL;
    if (!url) {
      throw new Error(
        "DATABASE_URL is not set. Copy .env.example to .env (or use docker compose, which sets it for you).",
      );
    }
    const pool = new Pool({
      connectionString: url,
      max: 5, // small on purpose: web + worker + Postgres should stay light
      connectionTimeoutMillis: 3000, // fail fast so /api/health answers quickly when the DB is down
    });
    // An idle connection can die (e.g. Postgres restarts). Without a listener,
    // Node treats that as an unhandled error and kills the process.
    pool.on("error", (err) => {
      console.error("postgres pool error:", err.message);
    });
    globalForDb.spectravoPool = pool;
  }
  return globalForDb.spectravoPool;
}

// Drizzle = typed queries on top of the same pool. Both web and worker use this,
// with the same schema file, so they can never disagree about the tables.
export function getDb() {
  return drizzle(getPool(), { schema });
}
