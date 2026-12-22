import { callbackResponse } from "@/lib/oauth/callback-route";

// GET /api/oauth/<platform>/callback : where X or LinkedIn sends the browser back with `?code=...&state=...` (design 4d).
// All the logic, and every rule about what it may log, is in src/lib/oauth/callback-route.ts and callback.ts.
export const dynamic = "force-dynamic";

export async function GET(request: Request, ctx: { params: Promise<{ platform: string }> }) {
  const { platform } = await ctx.params;
  return callbackResponse(request, platform);
}
