import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Pool } from "pg";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

// S-270 A3 / design tests 20, 21, T5: the OFFICIAL MCP client (@modelcontextprotocol/client 2.6.0) talking to the real route handler over a real
// socket with Node's real `fetch` (nothing mocked between them). The server below is a thin node:http adapter around `POST` of src/app/api/mcp/route.ts:
// it adds no header, adds no cookie, and answers 405 to every other method (what Next does for a route that exports only POST).
// What this does NOT cover: Next's own server and src/proxy.ts (that is scripts/check-built-app.mjs and the manual run in the report).
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("S-270 A3 the real MCP client against the real route (real Postgres, real socket)", () => {
  let pool: Pool;
  let http: Server;
  let base: string;
  let route: typeof import("@/app/api/mcp/route");
  let t: typeof import("@/lib/mcp/tokens");
  let ws: string;
  let userId: string;
  const seen: { method: string; headers: Record<string, string>; rpc: string | null }[] = [];
  let savedPort: string | undefined;

  async function newToken() {
    const r = await t.createToken({ workspaceId: ws, userId, name: "protocol test", scope: "read_draft", expiryDays: 30 });
    if (!r.ok) throw new Error(r.reason);
    return r.created;
  }
  const clientFor = () =>
    new Client({ name: "s270-protocol-test", version: "1.0.0" }, {}),
  transportFor = (token: string | null) => new StreamableHTTPClientTransport(new URL(`${base}/api/mcp`), { requestInit: token ? { headers: { Authorization: `Bearer ${token}` } } : {} });

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    pool = (await import("@/lib/db")).getPool();
    route = await import("@/app/api/mcp/route");
    t = await import("@/lib/mcp/tokens");
    ws = (await pool.query("insert into workspaces (name) values ('s270 protocol') returning id")).rows[0].id as string;
    userId = (await pool.query("insert into users (workspace_id, email, password_hash) values ($1, $2, 'scrypt$x') returning id", [ws, `x-${randomUUID()}@example.test`])).rows[0].id as string;
    http = createServer(async (req, res) => {
      const u = new URL(req.url ?? "/", `http://${req.headers.host}`);
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const bodyBuf = Buffer.concat(chunks);
      let rpc: string | null = null;
      try { rpc = (JSON.parse(bodyBuf.toString("utf8")) as { method?: string }).method ?? null; } catch { /* not JSON */ }
      seen.push({ method: req.method ?? "", headers: Object.fromEntries(headers.entries()), rpc });
      let out: Response;
      if (u.pathname !== "/api/mcp") out = new Response("not found", { status: 404 });
      else if (req.method !== "POST") out = new Response("Method Not Allowed", { status: 405 });
      else out = await route.POST(new Request(u, { method: "POST", headers, body: bodyBuf }));
      res.writeHead(out.status, Object.fromEntries(out.headers.entries()));
      res.end(Buffer.from(await out.arrayBuffer()));
    });
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
    const port = (http.address() as AddressInfo).port;
    base = `http://127.0.0.1:${port}`;
    // S-289 F1: the route runs the Host allow-list itself, and the real server tells it its own port the way Next.js does (it writes PORT when it starts).
    savedPort = process.env.PORT;
    process.env.PORT = String(port);
  }, 60_000);
  afterAll(async () => {
    if (savedPort === undefined) delete process.env.PORT;
    else process.env.PORT = savedPort;
    await new Promise<void>((r) => http.close(() => r()));
    await pool.query("delete from workspaces where id = $1", [ws]);
  });

  it("connects, completes the handshake, names itself, says it has no tools yet, answers ping, and is logged call by call", async () => {
    const c = await newToken();
    seen.length = 0;
    const client = clientFor();
    await client.connect(transportFor(c.token));
    expect(client.getServerVersion()).toMatchObject({ name: "spectravo", version: "0.1.0" });
    expect(client.getInstructions()).toMatch(/no tools yet/);
    expect(client.getServerCapabilities()?.tools).toBeUndefined();
    await client.ping();
    await client.close();
    // every request the client made carried the bearer token and none carried a browser header
    const posts = seen.filter((s) => s.method === "POST");
    // what the official client 2.6.0 really sends today (it speaks 2025-11-25): initialize, the initialized notification, ping; and one GET asking for a stream
    expect(seen.map((s) => `${s.method} ${s.rpc ?? "-"}`)).toEqual(["POST initialize", "POST notifications/initialized", "GET -", "POST ping"]);
    expect(seen[1].headers["mcp-protocol-version"]).toBe("2025-11-25");
    expect(posts.length).toBeGreaterThanOrEqual(2);
    for (const s of posts) {
      expect(s.headers.authorization).toBe(`Bearer ${c.token}`);
      expect(Object.keys(s.headers)).not.toEqual(expect.arrayContaining(["origin"]));
      expect(s.headers.cookie).toBeUndefined();
      expect(s.headers["sec-fetch-site"]).toBeUndefined();
    }
    const logged = (await pool.query("select tool, ok from mcp_calls where token_id = $1 order by at, id", [c.id])).rows as { tool: string; ok: boolean }[];
    expect(logged.length).toBeGreaterThanOrEqual(2);
    expect(logged.map((r) => r.tool)).toContain("ping");
    expect(logged.filter((r) => r.tool === "ping").every((r) => r.ok)).toBe(true);
  }, 30_000);

  it("Node's own fetch sends Sec-Fetch-Mode: cors, and the route still accepts it (the S-224 F3 trap, proven with the client's real transport)", async () => {
    const c = await newToken();
    seen.length = 0;
    const client = clientFor();
    await client.connect(transportFor(c.token));
    await client.close();
    const first = seen.find((s) => s.method === "POST");
    expect(first).toBeDefined();
    expect(first!.headers["sec-fetch-mode"]).toBe("cors"); // what Node's fetch added by itself
  }, 30_000);

  it("the client with NO token is refused (401), and so is one with a revoked token, on the very next call after the revoke", async () => {
    await expect(clientFor().connect(transportFor(null))).rejects.toThrow();
    const c = await newToken();
    const client = clientFor();
    await client.connect(transportFor(c.token));
    await client.ping();
    await t.revokeToken(ws, userId, c.id);
    await expect(client.ping()).rejects.toThrow();
    await client.close().catch(() => {});
  }, 30_000);

  it("both protocol revisions are answered: the 2025 handshake (what the client above used, and a plain 2025-06-18 initialize) and the 2026-07-28 request envelope (server/discover, with its required headers)", async () => {
    const c = await newToken();
    const base2 = { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${c.token}` };
    const legacy = await fetch(`${base}/api/mcp`, { method: "POST", headers: base2, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "legacy", version: "1" } } }) });
    expect(legacy.status).toBe(200);
    expect(await legacy.text()).toMatch(/"protocolVersion":"2025-06-18"/);
    const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };
    const modern = await fetch(`${base}/api/mcp`, { method: "POST", headers: { ...base2, "mcp-method": "server/discover", "mcp-protocol-version": "2026-07-28" }, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "server/discover", params: { _meta: meta } }) });
    expect(modern.status).toBe(200);
    const j = (await modern.json()) as { result: { supportedVersions: string[]; capabilities: Record<string, unknown>; _meta: Record<string, { name: string }> } };
    expect(j.result.supportedVersions).toEqual(["2026-07-28"]);
    expect(j.result._meta["io.modelcontextprotocol/serverInfo"].name).toBe("spectravo");
    expect(j.result.capabilities.tools).toBeUndefined();
    // both were logged as calls of this token
    const tools = (await pool.query("select tool from mcp_calls where token_id = $1 order by at, id", [c.id])).rows.map((r) => r.tool as string);
    expect(tools).toEqual(["initialize", "server/discover"]);
  }, 30_000);

  it("GET and DELETE are 405 (no stream, no session to close); the route exposes nothing else", async () => {
    for (const method of ["GET", "DELETE", "PUT", "PATCH"]) {
      const res = await fetch(`${base}/api/mcp`, { method, headers: { authorization: `Bearer ${t.newToken().token}` } });
      expect(res.status, method).toBe(405);
    }
  });
});
