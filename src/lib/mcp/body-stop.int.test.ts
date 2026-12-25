import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, request as httpRequest, type IncomingMessage, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import type { Pool } from "pg";

// S-295 N2 (Skeptic S-290, mutant Y2), against a REAL Postgres (TEST_DATABASE_URL; skipped without it) and a REAL socket: a caller with a VALID token sends
// a body past the 256 KB limit, slowly, in 64 KB pieces with no Content-Length (chunked). The route must answer 413 and stop reading AT THE LIMIT: the
// client sees its 413 after a handful of pieces, not after the last one, and the route has asked the socket for about 256 KB, not for the whole body.
// src/proxy.ts no longer buffers /api/mcp (S-289 F1), so this counter is the only bound for an authenticated caller. The old test saw only the status.
//
// The adapter below hands the route the request body as a STREAM (Readable.toWeb), the way Next's server does once the headers are in, and counts what
// the route pulled from it. (protocol.int.test.ts reads the whole body first, so it cannot see this.) What this does NOT cover: Next's own server;
// scripts/check-built-app.mjs shows the answer-before-the-body-ends rows there for the callers that have no token.
const url = process.env.TEST_DATABASE_URL;
const PIECE = 64 * 1024;
const LIMIT = 256 * 1024;

type Seen = { pulledBytes: number; cancelled: boolean };

describe.skipIf(!url)("S-295 N2 a valid token, a body past the limit, a real socket: the route stops reading at the limit", () => {
  let pool: Pool;
  let http: Server;
  let port = 0;
  let route: typeof import("@/app/api/mcp/route");
  let t: typeof import("@/lib/mcp/tokens");
  let ws: string;
  let userId: string;
  let savedPort: string | undefined;
  let seen: Seen = { pulledBytes: 0, cancelled: false };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    pool = (await import("@/lib/db")).getPool();
    route = await import("@/app/api/mcp/route");
    t = await import("@/lib/mcp/tokens");
    ws = (await pool.query("insert into workspaces (name) values ('s295 body stop') returning id")).rows[0].id as string;
    userId = (await pool.query("insert into users (workspace_id, email, password_hash) values ($1, $2, 'scrypt$x') returning id", [ws, `b-${randomUUID()}@example.test`])).rows[0].id as string;
    http = createServer(async (req: IncomingMessage, res) => {
      // the body is NOT read here: the route gets it as a stream and pulls what it wants, as under Next
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
      const source = (Readable.toWeb(req) as ReadableStream<Uint8Array>).getReader();
      seen = { pulledBytes: 0, cancelled: false };
      const body = new ReadableStream<Uint8Array>({
        async pull(ctl) {
          const r = await source.read();
          if (r.done) ctl.close();
          else {
            seen.pulledBytes += r.value.byteLength;
            ctl.enqueue(r.value);
          }
        },
        cancel(reason) {
          seen.cancelled = true;
          return source.cancel(reason).catch(() => {});
        },
      }, { highWaterMark: 0 }); // pull only when the route reads: nothing is read ahead on its behalf
      const hasBody = req.method === "POST";
      const out = await route.POST(new Request(`http://${req.headers.host}/api/mcp`, { method: "POST", headers, body: hasBody ? body : null, duplex: "half" } as RequestInit));
      res.writeHead(out.status, Object.fromEntries(out.headers.entries()));
      res.end(Buffer.from(await out.arrayBuffer()));
    });
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
    port = (http.address() as AddressInfo).port;
    // the route runs the Host allow-list itself and learns its own port from PORT, the way Next.js sets it when it starts
    savedPort = process.env.PORT;
    process.env.PORT = String(port);
  }, 60_000);
  afterAll(async () => {
    if (savedPort === undefined) delete process.env.PORT;
    else process.env.PORT = savedPort;
    await new Promise<void>((r) => http.close(() => r()));
    await pool.query("delete from workspaces where id = $1", [ws]);
  });

  async function newToken(): Promise<string> {
    const r = await t.createToken({ workspaceId: ws, userId, name: "body stop test", scope: "read", expiryDays: 30 });
    if (!r.ok) throw new Error(r.reason);
    return r.created.token;
  }

  /** POST /api/mcp with a chunked body of `pieces` x 64 KB, one piece every `everyMs`. Resolves when the ANSWER arrives (how many pieces were sent by then). */
  function slowPost(token: string | null, pieces: number, everyMs: number): Promise<{ status: number; text: string; sentAtAnswer: number; ms: number }> {
    return new Promise((resolve, reject) => {
      const headers: Record<string, string> = { host: `127.0.0.1:${port}`, "content-type": "application/json", accept: "application/json, text/event-stream" };
      if (token) headers.authorization = `Bearer ${token}`;
      const start = Date.now();
      let sent = 0;
      let timer: NodeJS.Timeout | null = null;
      let answered = false;
      const req = httpRequest({ host: "127.0.0.1", port, path: "/api/mcp", method: "POST", headers, agent: false }, (res) => {
        answered = true;
        const sentAtAnswer = sent;
        if (timer) clearInterval(timer);
        const parts: Buffer[] = [];
        res.on("data", (c: Buffer) => parts.push(c));
        res.on("end", () => {
          req.destroy();
          resolve({ status: res.statusCode ?? 0, text: Buffer.concat(parts).toString("utf8"), sentAtAnswer, ms: Date.now() - start });
        });
        res.on("error", reject);
      });
      req.on("error", (e) => {
        if (!answered) reject(e); // after the answer a reset is the server closing a connection with unread bytes: not the thing under test
      });
      const piece = Buffer.alloc(PIECE, 120);
      timer = setInterval(() => {
        if (sent >= pieces) {
          if (timer) clearInterval(timer);
          req.end();
          return;
        }
        sent += 1;
        req.write(piece);
      }, everyMs);
    });
  }

  it("a valid token and a 4 MB body trickled in (no Content-Length): the 413 arrives after a handful of pieces, the route pulled about 256 KB and cancelled the stream", async () => {
    const token = await newToken();
    const total = 64; // 64 x 64 KB = 4 MB, one piece every 25 ms: about 1.6 s if the route waited for the end
    const a = await slowPost(token, total, 25);
    expect(a.status).toBe(413);
    expect(a.text).toMatch(/"code":-32003/);
    // the counter trips on the 5th piece (256 KB + 1 byte): allow the pieces already on the wire, never anything near the end of the body
    expect(a.sentAtAnswer, `the 413 came after ${a.sentAtAnswer} of ${total} pieces (${a.ms} ms)`).toBeLessThanOrEqual(16);
    expect(seen.pulledBytes, "what the route pulled from the socket").toBeGreaterThanOrEqual(LIMIT);
    expect(seen.pulledBytes, "what the route pulled from the socket").toBeLessThanOrEqual(LIMIT + 4 * PIECE);
    expect(seen.cancelled, "the route cancelled the body stream when it stopped").toBe(true);
  }, 30_000);

  it("the control: the same server and token answer a small valid body with 200, so the 413 above is the counter and not a broken set-up; no token = 401 and the route pulled nothing", async () => {
    const token = await newToken();
    const ping = await new Promise<{ status: number; text: string }>((resolve, reject) => {
      const payload = JSON.stringify({ jsonrpc: "2.0", id: 7, method: "ping" });
      const req = httpRequest(
        { host: "127.0.0.1", port, path: "/api/mcp", method: "POST", agent: false, headers: { host: `127.0.0.1:${port}`, "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}`, "content-length": String(Buffer.byteLength(payload)) } },
        (res) => {
          const parts: Buffer[] = [];
          res.on("data", (c: Buffer) => parts.push(c));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(parts).toString("utf8") }));
        },
      );
      req.on("error", reject);
      req.end(payload);
    });
    expect(ping.status).toBe(200);
    expect(ping.text).toMatch(/"id":7/);
    expect(seen.pulledBytes).toBeLessThan(200);
    expect(seen.cancelled).toBe(false);

    const none = await slowPost(null, 24, 25);
    expect(none.status).toBe(401);
    expect(none.sentAtAnswer).toBeLessThanOrEqual(12);
    expect(seen.pulledBytes, "an unauthenticated caller's body is never pulled").toBe(0);
  }, 30_000);
});
