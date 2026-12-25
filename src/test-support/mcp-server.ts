// A real MCP server for tests (S-297): a thin node:http adapter around `POST` of src/app/api/mcp/route.ts, so the official SDK client talks to the real route handler
// over a real socket with Node's real `fetch` (nothing mocked between them). The adapter adds no header and no cookie, and answers 405 to every other method (what
// Next does for a route that exports only POST). It does NOT cover Next's own server or src/proxy.ts: scripts/check-built-app.mjs and the manual run in the report do.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

export type McpTestServer = { base: string; client: (token: string | null, name?: string) => Promise<Client>; transport: (token: string | null) => StreamableHTTPClientTransport; post: (token: string | null, body: unknown) => Promise<Response>; close: () => Promise<void> };

export async function startMcpTestServer(): Promise<McpTestServer> {
  const route = await import("@/app/api/mcp/route");
  const http: Server = createServer(async (req, res) => {
    const u = new URL(req.url ?? "/", `http://${req.headers.host}`);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    let out: Response;
    if (u.pathname !== "/api/mcp") out = new Response("not found", { status: 404 });
    else if (req.method !== "POST") out = new Response("Method Not Allowed", { status: 405 });
    else out = await route.POST(new Request(u, { method: "POST", headers, body: Buffer.concat(chunks) }));
    res.writeHead(out.status, Object.fromEntries(out.headers.entries()));
    res.end(Buffer.from(await out.arrayBuffer()));
  });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  const port = (http.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  // the route runs the Host allow-list itself and the real server tells it its own port the way Next.js does (it writes PORT when it starts)
  const savedPort = process.env.PORT;
  process.env.PORT = String(port);
  const transport = (token: string | null) => new StreamableHTTPClientTransport(new URL(`${base}/api/mcp`), { requestInit: token ? { headers: { Authorization: `Bearer ${token}` } } : {} });
  return {
    base,
    transport,
    async client(token, name = "s297-test-client") {
      const c = new Client({ name, version: "1.0.0" }, {});
      await c.connect(transport(token));
      return c;
    },
    post: (token, body) =>
      fetch(`${base}/api/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }),
    async close() {
      if (savedPort === undefined) delete process.env.PORT;
      else process.env.PORT = savedPort;
      await new Promise<void>((r) => http.close(() => r()));
    },
  };
}
