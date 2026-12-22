import { getCurrentUser } from "@/lib/auth";
import { CSV_TABLES, exportFileName, streamExport, type CsvTable } from "@/lib/export";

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

  const params = new URL(request.url).searchParams;
  const format = params.get("format") ?? "json";
  const tableParam = params.get("table");
  const bad = (message: string) => new Response(`${message}\n`, { status: 400, headers: { ...HEADERS, "Content-Type": "text/plain; charset=utf-8" } });
  if (format !== "json" && format !== "csv") return bad("Use ?format=json or ?format=csv.");
  // ?table= picks one CSV file: posts (the default), schedule, attempts or accounts. JSON is always one file with everything in it.
  let table: CsvTable = "posts";
  if (tableParam !== null) {
    if (format !== "csv") return bad("?table= only goes with ?format=csv. The JSON file holds everything.");
    if (!(CSV_TABLES as readonly string[]).includes(tableParam)) return bad(`Use ?table=${CSV_TABLES.join(", ?table=")}.`);
    table = tableParam as CsvTable;
  }

  const now = new Date();
  const pieces = streamExport({ workspaceId: user.workspaceId, userId: user.userId }, format === "json" ? { format } : { format, table }, now);
  // Read the first piece BEFORE answering: if the database is down the person gets an honest error, not a half-empty file.
  let first: IteratorResult<string>;
  try {
    first = await pieces.next();
  } catch {
    return new Response("The export could not be read just now. Nothing was changed. Try again in a minute.\n", { status: 500, headers: { ...HEADERS, "Content-Type": "text/plain; charset=utf-8" } });
  }
  const encoder = new TextEncoder();
  let sentFirst = false;
  // pull() runs only when the browser has taken what it was given: one database batch per pull, so memory stays at one batch.
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const r = sentFirst ? await pieces.next() : first;
        sentFirst = true;
        if (r.done) controller.close();
        else controller.enqueue(encoder.encode(r.value));
      } catch (err) {
        // Cut the connection (the download shows as failed) rather than end a half file that looks complete. The error text is not logged:
        // a driver error can carry connection details.
        controller.error(err);
      }
    },
    async cancel() {
      await pieces.return(undefined);
    },
  });
  return new Response(body, {
    status: 200,
    headers: {
      ...HEADERS,
      "Content-Type": format === "json" ? "application/json; charset=utf-8" : "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${exportFileName(format, now, table)}"`,
    },
  });
}
