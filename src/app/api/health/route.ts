import { getPool } from "@/lib/db";

// Never cache this answer: a health check that returns a stale "ok" is worse than none.
export const dynamic = "force-dynamic";

// GET /api/health  ->  { ok: boolean, db: "up" | "down" }
// Docker's healthcheck, CI and you with curl all use this.
export async function GET() {
  let db: "up" | "down" = "down";
  try {
    await getPool().query("select 1");
    db = "up";
  } catch (err) {
    // Log the reason server-side, but do not put error text in the response
    // (it can contain hostnames, and this endpoint is unauthenticated).
    // Connection failures are often an AggregateError with an empty message,
    // so print the error name and code as well.
    const e = err as { name?: string; code?: string; message?: string };
    console.error(
      `health: database check failed: ${e.name ?? "Error"} ${e.code ?? ""} ${e.message ?? ""}`.trim(),
    );
  }
  const ok = db === "up";
  return Response.json(
    { ok, db },
    { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
