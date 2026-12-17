import { getCurrentUser } from "@/lib/auth";
import { exportCsv, exportFileName, exportJson, loadExport } from "@/lib/export";

// Never cache an export: it is the person's whole account.
export const dynamic = "force-dynamic";

// GET /api/export?format=json|csv (M6, S-146). Signed-in only: the same session check as every page. It only READS, so there is
// nothing for a cross-site request to change, and the answer is a file the other site cannot read. What it contains, and what it never
// can, is in src/lib/export.ts.
const HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
} as const;

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response("Sign in to Spectravo first, then try the download again.\n", { status: 401, headers: { ...HEADERS, "Content-Type": "text/plain; charset=utf-8" } });

  const format = new URL(request.url).searchParams.get("format") ?? "json";
  if (format !== "json" && format !== "csv") {
    return new Response('Use ?format=json or ?format=csv.\n', { status: 400, headers: { ...HEADERS, "Content-Type": "text/plain; charset=utf-8" } });
  }
  const now = new Date();
  const data = await loadExport({ workspaceId: user.workspaceId, userId: user.userId }, now);
  const body = format === "json" ? exportJson(data) : exportCsv(data);
  return new Response(body, {
    status: 200,
    headers: {
      ...HEADERS,
      "Content-Type": format === "json" ? "application/json; charset=utf-8" : "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${exportFileName(format, now)}"`,
    },
  });
}
