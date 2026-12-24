// Who is calling /api/mcp, and what an answer that is not the protocol's own looks like (S-270 A3, B3, B6; work/builder/mcp-design.md 2.3, 3.2).
//
// The ORDER of the checks is the design: (0) the Host allow-list; (1) header rules, no database; (2) the token lookup, one indexed query; (3) only then does
// OUR code read the body, through a counter that stops at MCP_BODY_MAX_BYTES. An unauthenticated caller makes OUR code read no body at all, and costs at
// most a few header checks and one query.
//
// What is true about the BODY AS THE SERVER SEES IT (S-289 F1, found by the Skeptic in S-271): Next.js (16.4.6) does not hand a request to a route handler
// until the whole body has arrived, IF the request went through src/proxy.ts: it clones the body for the proxy (up to 10 MB buffered) and waits for its end.
// That is why `/api/mcp` is OUTSIDE the proxy's matcher (src/proxy.ts, an exact exception pinned by src/lib/csrf.test.ts): the route is then called as soon as
// the HEADERS are in, and a refusal (401, 400, 403, the 413 for a Content-Length over the limit) is sent without waiting for the body. scripts/check-built-app.mjs
// proves this on the real built server with a slow body. The proxy's two jobs for this route are done here instead: the Host allow-list (step 0) and the
// browser-header rule (step 1, stricter than the proxy's CSRF check: ANY Origin, Cookie or Sec-Fetch-Site header is refused). What this does NOT do: Node
// still receives the bytes a client chooses to send on the connection; the route just never asks for them before the token is known.
//
// This file never calls getCurrentUser(), never reads or sets a cookie (the token is the ONLY credential on this route; a cookie is refused), never
// logs, and no answer repeats a header or body value of the request EXCEPT the JSON-RPC `id` the client sent (a string or a number: the protocol requires it
// to come back; a 2,000-character id comes back whole, JSON-escaped, in a `nosniff` answer, and only to a caller who has passed the header rules).
import { hostRefusedText, isAllowedHost } from "@/lib/host-allow";
import { MCP_BODY_MAX_BYTES } from "@/lib/mcp/limits";
import { parseBearer, verifyToken, type VerifiedToken } from "@/lib/mcp/tokens";

export type McpRefusal = {
  ok: false;
  status: 400 | 401 | 403 | 413 | 429 | 503;
  reason: "host_not_allowed" | "unauthorized" | "browser_headers" | "too_large" | "capped" | "unavailable";
  message?: string;
  retryAfterSeconds?: number;
};
export type McpAuth = { ok: true; token: VerifiedToken } | McpRefusal;

/**
 * The three request headers a BROWSER adds and an AI client (Claude Code, Cursor, an SDK on Node's `fetch`) does not. Any of them makes the route answer 403
 * even with a valid token: a cookie can never be mistaken for a credential here, and a page in the owner's browser can never call this route with a
 * token it should not have. `Sec-Fetch-Mode`, `-Dest` and `-User` are NOT refused: Node's own `fetch` sends `Sec-Fetch-Mode: cors` (design 3.2, S-224 F3).
 */
const BROWSER_HEADERS = ["origin", "cookie", "sec-fetch-site"] as const;

export async function authenticateMcp(request: Request): Promise<McpAuth> {
  // Step 0: the Host allow-list (DNS rebinding), the one job of src/proxy.ts that this route needs and no longer gets from it (see the header).
  if (!isAllowedHost(request.headers, process.env)) return { ok: false, status: 400, reason: "host_not_allowed" };
  for (const h of BROWSER_HEADERS) if (request.headers.has(h)) return { ok: false, status: 403, reason: "browser_headers" };
  const raw = parseBearer(request.headers.get("authorization"));
  if (raw === null) return { ok: false, status: 401, reason: "unauthorized" };
  const length = request.headers.get("content-length");
  if (length !== null && /^\d{1,15}$/.test(length) && Number(length) > MCP_BODY_MAX_BYTES) return { ok: false, status: 413, reason: "too_large" };
  let token: VerifiedToken | null;
  try {
    token = await verifyToken(raw);
  } catch {
    return { ok: false, status: 503, reason: "unavailable" };
  }
  return token ? { ok: true, token } : { ok: false, status: 401, reason: "unauthorized" };
}

const SECURE_HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Type": "application/json" } as const;

/** A JSON-RPC style error body with a fixed message. `id` is the ONE request value that comes back (the protocol requires it): only ever a number or a string the client sent, else null. */
export function rpcErrorBody(code: number, message: string, id: unknown = null): string {
  return JSON.stringify({ jsonrpc: "2.0", id: typeof id === "string" || typeof id === "number" ? id : null, error: { code, message } });
}

export function jsonResponse(status: number, body: string, extra: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { ...SECURE_HEADERS, ...extra } });
}

/** The answer to a refusal. Unknown, revoked, expired, ended-by-password and malformed tokens all get the SAME status, headers and body. */
export function refuse(r: McpRefusal, id: unknown = null): Response {
  switch (r.reason) {
    case "host_not_allowed":
      // The same plain page and the same marker header as the proxy's refusal for every other route (src/proxy.ts): a fixed text, no request value.
      return new Response(hostRefusedText(process.env), {
        status: 400,
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Spectravo-Refused": "host_not_allowed" },
      });
    case "unauthorized":
      return jsonResponse(401, rpcErrorBody(-32001, "Unauthorized.", id), { "WWW-Authenticate": "Bearer" });
    case "browser_headers":
      return jsonResponse(403, rpcErrorBody(-32002, "This address is for AI clients that send a token. A request that carries cookies or browser headers is refused.", id));
    case "too_large":
      return jsonResponse(413, rpcErrorBody(-32003, `The request is too large: the limit is ${MCP_BODY_MAX_BYTES / 1024} KB.`, id));
    case "capped":
      return jsonResponse(429, rpcErrorBody(-32004, r.message ?? "Too many calls. Try again later.", id), { "Retry-After": String(Math.max(1, r.retryAfterSeconds ?? 1)) });
    case "unavailable":
      return jsonResponse(503, rpcErrorBody(-32005, "Spectravo cannot reach its database right now. Try again in a moment.", id));
  }
}

/**
 * The request body, read through a counter that stops at `max` bytes (a streamed body has no Content-Length to trust). `null` = over the limit.
 * Only called after the token is known: an unauthenticated caller never gets this far, so this code never pulls a byte of its body. (The route is outside
 * the proxy's matcher, so Next.js has not already buffered the body either: see the header of this file.)
 */
export async function readBodyLimited(request: Request, max: number = MCP_BODY_MAX_BYTES): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}
