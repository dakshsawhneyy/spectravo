// POST /api/mcp: the AI access endpoint (S-270; work/builder/mcp-design.md section 3.3). Stateless Streamable HTTP, bearer token only.
// The form of this file is PINNED by src/lib/csrf-routes.test.ts: `export async function POST(request: Request)`, whose first statement is
// `const t = await authenticateMcp(request); if (!t.ok) ...`. It must not become `export const POST = createMcpHandler(...)`: the route inventory could
// not see inside that. There is NO GET: Next answers 405, and the server keeps no stream and no session.
import { authenticateMcp, refuse } from "@/lib/mcp/authenticate";
import { serveMcp } from "@/lib/mcp/handler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const t = await authenticateMcp(request);
  if (!t.ok) return refuse(t);
  return serveMcp(request, t.token);
}
