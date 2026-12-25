// The /api/mcp request after authentication (S-270 A3): read the body, parse it, classify the call, pass the caps, and hand it to the official SDK.
// M1 served the protocol only. M2 (S-297, work/builder/mcp-design.md 9.1 A4/A5/B1) adds the six tools (tools/index.ts): they run INSIDE the call's transaction, so what a tool
// writes commits or rolls back with the call-log row.
//
// Shape decisions, each with its reason:
//   * stateless and fresh per request (design 0.1): a new SDK handler and server for every call, nothing kept between calls, no session id, no GET stream.
//   * responses are always ONE JSON body (responseMode "json") and are read to the end INSIDE the call's transaction, so whatever a tool writes commits or
//     rolls back with the audit row; `subscriptions/listen` (a stream that never ends) is refused before it reaches the SDK.
//   * the Authorization header is NOT forwarded into the SDK's request: no tool code can ever see the token (a tool is handed the token's id, workspace and scope, never its value).
//   * the platform rules for create_drafts / update_draft run BEFORE the transaction (prepare.ts), after the cap pre-check below, so a slow text never holds the token's lock.
//   * no console output of any kind: the SDK's logger is an empty object (every level discarded) and its error callback does nothing.
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { auditLabel } from "@/lib/mcp/audit";
import { jsonResponse, readBodyLimited, refuse, rpcErrorBody } from "@/lib/mcp/authenticate";
import { MCP_INSTRUCTIONS } from "@/lib/mcp/instructions";
import { enterWrite, isWriteTool, minuteCapRefusal, MCP_BODY_MAX_BYTES, MCP_WRITE_IN_FLIGHT_MAX } from "@/lib/mcp/limits";
import { appBaseUrl } from "@/lib/mcp/links";
import { prepareWriteCall, type PreparedWrite } from "@/lib/mcp/prepare";
import { runCall, type WorkResult } from "@/lib/mcp/run-call";
import { newSink, registerTools, type CallSink } from "@/lib/mcp/tools";
import type { CallCtx } from "@/lib/mcp/tools/types";
import { getPool } from "@/lib/db";
import type { VerifiedToken } from "@/lib/mcp/tokens";

export const MCP_SERVER_NAME = "spectravo";
export const MCP_SERVER_VERSION = "0.2.0";
export { MCP_INSTRUCTIONS };

/** Methods that open a stream which never ends. A stateless, one-answer-per-request server has no use for them. */
const STREAM_METHODS = new Set(["subscriptions/listen", "events/stream"]);

/** A fresh server for one call, with the tools this token's scope allows. They are handed the call's own transaction and the token's id, workspace and scope (never its value). */
function buildServer(ctx: CallCtx, sink: CallSink): McpServer {
  const server = new McpServer({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION }, { instructions: MCP_INSTRUCTIONS, logger: {} });
  registerTools(server, ctx, sink);
  return server;
}

/** The two write tools that spend CPU on the platform rules: those are prepared before the transaction. */
const PREPARED_TOOLS = new Set(["create_drafts", "update_draft"]);

/** Did the SDK answer with a JSON-RPC error? (The body is JSON, or SSE frames `data: {...}` on the older protocol's leg.) */
export function rpcOutcome(status: number, contentType: string | null, text: string): { ok: boolean; code: string } {
  if (status >= 400) return { ok: false, code: `http_${status}` };
  try {
    const payloads: unknown[] = /text\/event-stream/i.test(contentType ?? "")
      ? text.split("\n").filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5).trim()))
      : text.length === 0
        ? []
        : [JSON.parse(text)];
    const failed = payloads.some((p) => p && typeof p === "object" && "error" in (p as object));
    if (failed) return { ok: false, code: "rpc_error" };
    // a tool that answered "isError" (a refusal, or the SDK's own input check) is a failed call in the log, whatever the HTTP status says
    const toolError = payloads.some((p) => p && typeof p === "object" && (p as { result?: { isError?: unknown } }).result?.isError === true);
    return toolError ? { ok: false, code: "tool_error" } : { ok: true, code: "ok" };
  } catch {
    return { ok: false, code: "unreadable" };
  }
}

export function forwardedHeaders(from: Headers): Headers {
  const h = new Headers(from);
  for (const name of ["authorization", "cookie", "origin", "sec-fetch-site", "content-length", "transfer-encoding"]) h.delete(name);
  return h;
}

/** Everything after `authenticateMcp` said yes. Never throws: every failure is an answer. */
export async function serveMcp(request: Request, token: VerifiedToken): Promise<Response> {
  const bytes = await readBodyLimited(request);
  if (bytes === null) return refuse({ ok: false, status: 413, reason: "too_large" });

  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return jsonResponse(400, rpcErrorBody(-32700, "Parse error: the body is not valid JSON."));
  }
  if (Array.isArray(body)) return jsonResponse(400, rpcErrorBody(-32600, "Batches are not supported: send one message per request."));
  if (!body || typeof body !== "object") return jsonResponse(400, rpcErrorBody(-32600, "Invalid request: the body must be one JSON-RPC message."));
  const msg = body as { id?: unknown; method?: unknown; params?: unknown };
  const id = msg.id;
  const label = auditLabel(msg.method, msg.params);
  if (typeof msg.method === "string" && STREAM_METHODS.has(msg.method)) {
    return jsonResponse(400, rpcErrorBody(-32601, "This server answers one request with one response; streams are not offered.", id));
  }

  // Write calls: a cheap gate BEFORE any work (design 2.3 step 4). The exact check is the locked count inside runCall.
  let leave: (() => void) | null = null;
  let prepared: PreparedWrite | null = null;
  if (isWriteTool(label)) {
    leave = enterWrite(token.id);
    if (!leave) return refuse({ ok: false, status: 429, reason: "capped", message: `This token already has ${MCP_WRITE_IN_FLIGHT_MAX} write calls running. Try again in a moment.`, retryAfterSeconds: 1 }, id);
    try {
      const early = await minuteCapRefusal(getPool(), token.id, true);
      if (early) {
        leave();
        return refuse({ ok: false, status: 429, reason: "capped", message: early.message, retryAfterSeconds: early.retryAfterSeconds }, id);
      }
      // Only now, past the cap gate, the size limits and the platform rules (design 2.3 step 4): no transaction is open and no lock is held while they run.
      if (msg.method === "tools/call" && PREPARED_TOOLS.has(label) && token.scope === "read_draft") {
        const args = msg.params && typeof msg.params === "object" ? (msg.params as { arguments?: unknown }).arguments : undefined;
        const pre = await prepareWriteCall(getPool(), token, label as "create_drafts" | "update_draft", args, msg.params);
        if (pre.kind === "refuse") {
          leave();
          return jsonResponse(400, rpcErrorBody(-32602, pre.message, id));
        }
        prepared = pre.kind === "ready" ? pre.prepared : null;
      }
    } catch {
      leave();
      return refuse({ ok: false, status: 503, reason: "unavailable" }, id);
    }
  }

  const base = appBaseUrl(process.env);
  try {
    const result = await runCall(token, { tool: label }, async (tx): Promise<WorkResult> => {
      const sink = newSink();
      const ctx: CallCtx = { tx, token, base, prepared, params: msg.params };
      const handler = createMcpHandler(() => buildServer(ctx, sink), { legacy: "stateless", responseMode: "json", maxRequestBodySize: MCP_BODY_MAX_BYTES, logger: {}, onerror: () => {} });
      try {
        const forwarded = new Request(request.url, { method: "POST", headers: forwardedHeaders(request.headers), body: bytes as BodyInit });
        const res = await handler.fetch(forwarded, { parsedBody: body });
        const buf = new Uint8Array(await res.arrayBuffer());
        const out = rpcOutcome(res.status, res.headers.get("content-type"), new TextDecoder().decode(buf));
        const headers = new Headers(res.headers);
        headers.set("Cache-Control", "no-store");
        headers.set("X-Content-Type-Options", "nosniff");
        headers.delete("set-cookie");
        headers.delete("content-length");
        // a tool that threw: the transaction is rolled back by runCall (it catches this), the call-log row says internal_error, the client gets the fixed 500 sentence
        if (sink.failed) throw new Error("tool failed");
        const used = sink.called && res.status < 400;
        return {
          response: new Response(buf.byteLength ? (buf as BodyInit) : null, { status: res.status, headers }),
          ok: used ? sink.ok : out.ok,
          code: used ? sink.code : out.code,
          nCreated: sink.nCreated,
          postIds: sink.postIds,
          capRefusal: sink.capRefusal ?? undefined,
        };
      } finally {
        await handler.close().catch(() => {});
      }
    });
    if (result.kind === "done") return result.response;
    if (result.kind === "unauthorized") return refuse({ ok: false, status: 401, reason: "unauthorized" }, id);
    if (result.kind === "capped") return refuse({ ok: false, status: 429, reason: "capped", message: result.refusal.message, retryAfterSeconds: result.refusal.retryAfterSeconds }, id);
    return jsonResponse(500, rpcErrorBody(-32603, "Internal error. Nothing was changed.", id));
  } finally {
    leave?.();
  }
}
