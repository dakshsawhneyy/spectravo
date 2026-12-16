// Runs before every request to the app (Next.js 16 "proxy", the renamed middleware).
// Today it does one job: refuse a request that could be cross-site request forgery (rules and reasons: src/lib/csrf.ts).
// Pages and assets are only READ (GET), so they pass untouched; the check bites on POST/PUT/PATCH/DELETE, which is every Server
// Action call and every route handler that changes something.
import { NextResponse, type NextRequest } from "next/server";
import { checkRequestOrigin } from "@/lib/csrf";

export function proxy(request: NextRequest) {
  const verdict = checkRequestOrigin({ method: request.method, headers: request.headers, appBaseUrl: process.env.APP_BASE_URL });
  if (!verdict.ok) {
    // The reason is a fixed word, never a header value. A plain sentence: this answer is for a browser that was tricked, not a person.
    return new NextResponse("Request refused: it did not come from this site.", { status: 403, headers: { "Cache-Control": "no-store", "X-Spectravo-Refused": verdict.reason } });
  }
  return NextResponse.next();
}

// Everything except the build's own static files (read-only, GET).
export const config = { matcher: ["/((?!_next/static|_next/image).*)"] };
