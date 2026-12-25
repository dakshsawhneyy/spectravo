import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import type { Pool } from "pg";

// S-270 A3, B3, B5, B6 against a REAL Postgres (TEST_DATABASE_URL; skipped without it): the route handler called with real Request objects.
// The rules are from work/builder/mcp-design.md 2.3 (order of checks), 2.5 (caps), 2.8 (call log), 3.2 (browser headers), tests 3, 4, 15, 19, T7, T8 (d)(e).
// (The protocol with a real MCP client over a real socket is protocol.int.test.ts.)
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("S-270 A3 POST /api/mcp (real Postgres)", () => {
  let pool: Pool;
  let route: typeof import("@/app/api/mcp/route");
  let t: typeof import("@/lib/mcp/tokens");
  let limits: typeof import("@/lib/mcp/limits");
  let ws: string;
  let userId: string;
  const made: string[] = [];

  const INIT = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "route-test", version: "1.0.0" } } };
  const PING = { jsonrpc: "2.0", id: 2, method: "ping" };
  const toolCall = (name: string) => ({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name, arguments: {} } });

  function post(token: string | null, body: unknown, headers: Record<string, string> = {}, raw?: BodyInit | null): Request {
    const h: Record<string, string> = { host: "localhost:3000", "content-type": "application/json", accept: "application/json, text/event-stream", ...headers };
    if (token !== null) h.authorization = `Bearer ${token}`;
    return new Request("http://localhost:3000/api/mcp", { method: "POST", headers: h, body: raw !== undefined ? raw : JSON.stringify(body) });
  }
  /** The JSON-RPC message in an answer: the modern revision answers with one JSON body, the older one with one SSE frame (`data: {...}`). */
  async function rpc(res: Response): Promise<{ id?: unknown; result?: Record<string, unknown>; error?: { code: number; message: string } }> {
    const text = await res.text();
    return /^data:/m.test(text) ? JSON.parse(text.split("\n").filter((l) => l.startsWith("data:"))[0].slice(5)) : JSON.parse(text);
  }
  async function newToken(scope: "read" | "read_draft" = "read_draft") {
    const r = await t.createToken({ workspaceId: ws, userId, name: "route test", scope, expiryDays: 30 });
    if (!r.ok) throw new Error(r.reason);
    return r.created;
  }
  const rows = async (tokenId: string) => (await pool.query("select tool, ok, code, n_created from mcp_calls where token_id = $1 order by at, id", [tokenId])).rows as { tool: string; ok: boolean; code: string; n_created: number }[];
  const countRows = async (tokenId: string) => (await pool.query("select count(*)::int as n from mcp_calls where token_id = $1", [tokenId])).rows[0].n as number;
  /** n rows of this token, aged `ageSql` (an interval literal), as if that many calls had been made. */
  async function seed(tokenId: string, n: number, tool: string, ageSql = "0 seconds") {
    await pool.query(`insert into mcp_calls (workspace_id, token_id, tool, ok, code, at) select $1, $2, $3, true, 'ok', now() - interval '${ageSql}' from generate_series(1, $4)`, [ws, tokenId, tool, n]);
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    pool = (await import("@/lib/db")).getPool();
    route = await import("@/app/api/mcp/route");
    t = await import("@/lib/mcp/tokens");
    limits = await import("@/lib/mcp/limits");
    ws = (await pool.query("insert into workspaces (name) values ('s270 route') returning id")).rows[0].id as string;
    made.push(ws);
    userId = (await pool.query("insert into users (workspace_id, email, password_hash) values ($1, $2, 'scrypt$x') returning id", [ws, `r-${randomUUID()}@example.test`])).rows[0].id as string;
  }, 60_000);
  afterAll(async () => {
    for (const w of made) await pool.query("delete from workspaces where id = $1", [w]);
  });
  beforeEach(async () => {
    await pool.query("delete from mcp_calls where workspace_id = $1", [ws]);
    await pool.query("update api_tokens set revoked_at = now(), revoked_reason = 'owner' where workspace_id = $1 and revoked_at is null", [ws]);
  });

  // ---- what the route answers to a good call ----------------------------------------------------------------------------------------------------
  it("initialize: 200, one JSON body, the server's name and version, its instructions, the protocol version it speaks, the tools capability (M2 has tools); the call is logged", async () => {
    const c = await newToken();
    const res = await route.POST(post(c.token, INIT));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/application\/json|text\/event-stream/);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    const j = (await rpc(res)) as { result: { serverInfo: unknown; protocolVersion: string; instructions: string; capabilities: object } };
    expect(j.result.serverInfo).toEqual({ name: "spectravo", version: "0.2.0" });
    expect(j.result.protocolVersion).toBe("2025-06-18");
    expect(j.result.instructions).toMatch(/cannot schedule, post/);
    expect(Object.keys(j.result.capabilities)).toContain("tools");
    expect(await rows(c.id)).toEqual([{ tool: "initialize", ok: true, code: "ok", n_created: 0 }]);
    const used = (await pool.query("select last_used_at from api_tokens where id = $1", [c.id])).rows[0].last_used_at as Date | null;
    expect(used).not.toBeNull();
  });

  it("ping answers an empty result; a notification gets 202 with no body; both are logged (the audit row is one per accepted call)", async () => {
    const c = await newToken();
    const ping = await route.POST(post(c.token, PING));
    expect(ping.status).toBe(200);
    expect(await rpc(ping)).toEqual({ jsonrpc: "2.0", id: 2, result: {} });
    const note = await route.POST(post(c.token, { jsonrpc: "2.0", method: "notifications/initialized" }));
    expect(note.status).toBe(202);
    expect(await note.text()).toBe("");
    expect((await rows(c.id)).map((r) => `${r.tool}:${r.ok}`)).toEqual(["ping:true", "notifications/initialized:true"]);
  });

  it("a request the protocol layer answers with a JSON-RPC error is logged as ok=false, code rpc_error (a method that does not exist; a tool that does not exist)", async () => {
    const c = await newToken();
    const r1 = await route.POST(post(c.token, { jsonrpc: "2.0", id: 5, method: "no/such/method" }));
    expect((await rpc(r1)).error).toBeDefined();
    const r2 = await route.POST(post(c.token, toolCall("schedule_post")));
    expect((await rpc(r2)).error).toBeDefined();
    expect(await rows(c.id)).toEqual([
      { tool: "no/such/method", ok: false, code: "rpc_error", n_created: 0 },
      { tool: "schedule_post", ok: false, code: "rpc_error", n_created: 0 },
    ]);
  });

  it("what the client typed is not stored as the tool name: a method or tool name with odd characters is logged as `unknown`", async () => {
    const c = await newToken();
    await route.POST(post(c.token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "x'); drop table users;--", arguments: {} } }));
    await route.POST(post(c.token, { jsonrpc: "2.0", id: 2, method: "weird method \n with spaces" }));
    expect((await rows(c.id)).map((r) => r.tool)).toEqual(["unknown", "unknown"]);
  });

  // ---- refusals: one answer, no rows --------------------------------------------------------------------------------------------------------------
  it("no Authorization, a wrong scheme, a malformed token, a token in the query string only: all 401 with `WWW-Authenticate: Bearer`, nothing logged", async () => {
    const c = await newToken();
    const cases: Request[] = [
      post(null, INIT),
      post(null, INIT, { authorization: `Basic ${c.token}` }),
      post(null, INIT, { authorization: `Bearer ${c.token}x` }),
      post(null, INIT, { authorization: "Bearer " }),
      new Request(`http://localhost:3000/api/mcp?token=${c.token}&access_token=${c.token}`, { method: "POST", headers: { host: "localhost:3000", "content-type": "application/json" }, body: JSON.stringify(INIT) }),
    ];
    for (const req of cases) {
      const res = await route.POST(req);
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toBe("Bearer");
    }
    expect(await countRows(c.id)).toBe(0);
  });

  it("unknown, revoked, expired, ended-by-password-change and malformed tokens get the SAME status, headers and body (nothing says which one it was)", async () => {
    const unknown = t.newToken().token;
    const revoked = await newToken();
    await t.revokeToken(ws, userId, revoked.id);
    const expired = await newToken();
    await pool.query("update api_tokens set expires_at = now() - interval '1 second' where id = $1", [expired.id]);
    const changed = await newToken();
    await pool.query("update api_tokens set revoked_at = now(), revoked_reason = 'password_changed' where id = $1", [changed.id]);
    const seen: string[] = [];
    for (const tok of [unknown, revoked.token, expired.token, changed.token, "not-a-token", "spv_short"]) {
      const res = await route.POST(post(tok, INIT));
      const headers = [...res.headers.entries()].filter(([k]) => k !== "date").sort();
      seen.push(JSON.stringify([res.status, headers, await res.text()]));
    }
    expect(new Set(seen).size).toBe(1);
    expect(JSON.parse(seen[0])[0]).toBe(401);
  });

  it("an Origin, a Cookie or a Sec-Fetch-Site header (any value) is refused with 403 EVEN WITH a valid token, before the token is looked up; nothing is logged", async () => {
    const c = await newToken();
    const spy = vi.spyOn(pool, "query");
    const before = spy.mock.calls.length;
    const hs403: Record<string, string>[] = [{ origin: "https://evil.example" }, { origin: "null" }, { origin: "http://localhost:3000" }, { cookie: "spectravo_session=abc" }, { cookie: "" }, { "sec-fetch-site": "same-origin" }, { "sec-fetch-site": "none" }, { "sec-fetch-site": "cross-site" }];
    for (const h of hs403) {
      const res = await route.POST(post(c.token, INIT, h));
      expect(res.status, JSON.stringify(h)).toBe(403);
      expect(await res.text()).not.toContain(c.token);
    }
    expect(spy.mock.calls.length).toBe(before); // no database query at all for the refused ones
    spy.mockRestore();
    expect(await countRows(c.id)).toBe(0);
  });

  // S-289 F1: step 0. /api/mcp is outside the proxy's matcher (a request that goes through the proxy is not handed to a route until its whole body has arrived),
  // so the route does the proxy's Host check itself, FIRST: before the header rules and before any query.
  it("step 0: a Host that is not one of ours (another name, a wrong port, a trailing dot, user info, a list, an empty or no Host at all) is the plain 400 `host_not_allowed`, even with a valid token and even with an Origin, with no database query and nothing of the request in the answer; our own forms pass", async () => {
    const saved = { PORT: process.env.PORT, SPECTRAVO_PORT: process.env.SPECTRAVO_PORT, APP_BASE_URL: process.env.APP_BASE_URL };
    delete process.env.PORT;
    delete process.env.SPECTRAVO_PORT;
    delete process.env.APP_BASE_URL;
    const c = await newToken();
    const spy = vi.spyOn(pool, "query");
    const connect = vi.spyOn(pool, "connect");
    try {
      const q0 = spy.mock.calls.length;
      const c0 = connect.mock.calls.length;
      const bad = ["evil.example", "evil.example:3000", "localhost:3001", "localhost.:3000", "evil.example@localhost:3000", "localhost:3000, evil.example", "127.0.0.1", "localhost", ""];
      const asked: Request[] = bad.map((host) => post(c.token, PING, { host }));
      asked.push(post(c.token, PING, { host: "evil.example:3000", origin: "http://evil.example:3000" })); // the Host rule comes before the Origin rule
      // no Host header at all (HTTP/1.0 without one): `post()` always adds one, so build this request by hand
      asked.push(new Request("http://localhost:3000/api/mcp", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${c.token}` }, body: JSON.stringify(PING) }));
      for (const req of asked) {
        const res = await route.POST(req);
        const text = await res.text();
        expect(res.status, req.headers.get("host") ?? "(no Host)").toBe(400);
        expect(res.headers.get("x-spectravo-refused")).toBe("host_not_allowed");
        expect(res.headers.get("content-type")).toMatch(/^text\/plain/);
        expect(res.headers.get("cache-control")).toBe("no-store");
        expect(text).toContain("does not answer to this address");
        expect(text).not.toContain("evil.example");
        expect(text).not.toContain(c.token);
      }
      expect(spy.mock.calls.length).toBe(q0);
      expect(connect.mock.calls.length).toBe(c0);
      for (const host of ["localhost:3000", "127.0.0.1:3000", "[::1]:3000", "LOCALHOST:3000"]) expect((await route.POST(post(c.token, PING, { host }))).status, host).toBe(200);
    } finally {
      spy.mockRestore();
      connect.mockRestore();
      for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    expect(await countRows(c.id)).toBe(4); // the four calls with an accepted Host, and none of the refused ones
  });

  it("Sec-Fetch-Mode, Sec-Fetch-Dest and Sec-Fetch-User alone are NOT refused (Node's own fetch sends Sec-Fetch-Mode: cors); a valid token gets 200", async () => {
    const c = await newToken();
    const hsOk: Record<string, string>[] = [{ "sec-fetch-mode": "cors" }, { "sec-fetch-dest": "empty" }, { "sec-fetch-user": "?1" }, { "sec-fetch-mode": "cors", "sec-fetch-dest": "empty", "accept-language": "*", "user-agent": "node" }];
    for (const h of hsOk) {
      const res = await route.POST(post(c.token, PING, h));
      expect(res.status, JSON.stringify(h)).toBe(200);
    }
  });

  // S-289 L3 (Skeptic S-271): the module exports only POST. Next.js itself answers OPTIONS with 204 and an Allow header (no token, no CORS headers: the route is not
  // called, so it can not add any) and 405 for GET, HEAD, PUT, PATCH and DELETE; scripts/check-built-app.mjs checks those real answers on the built server.
  it("the route module exports POST and nothing that answers another method (it has no GET, DELETE or OPTIONS handler of its own: Next answers those, see check-built-app)", () => {
    expect(Object.keys(route).sort()).toEqual(["POST", "dynamic", "runtime"]);
  });

  // ---- body rules ------------------------------------------------------------------------------------------------------------------------------------------
  it("a Content-Length over the limit is 413 with NO database query; a body streamed past the limit is 413 once the token is known; the limit's edge passes", async () => {
    const c = await newToken();
    const spy = vi.spyOn(pool, "query");
    const connect = vi.spyOn(pool, "connect");
    const big = "x".repeat(limits.MCP_BODY_MAX_BYTES + 1);
    const q0 = spy.mock.calls.length;
    const c0 = connect.mock.calls.length;
    const res = await route.POST(post(c.token, null, { "content-length": String(limits.MCP_BODY_MAX_BYTES + 1) }, big));
    expect(res.status).toBe(413);
    // authenticateMcp refuses on the header alone: the SAME token lookup is not even made (design T8 d)
    expect(spy.mock.calls.length).toBe(q0);
    expect(connect.mock.calls.length).toBe(c0);
    // no Content-Length (a stream): the counter cuts it
    const stream = new ReadableStream<Uint8Array>({ start(ctl) { ctl.enqueue(new TextEncoder().encode(big.slice(0, 200_000))); ctl.enqueue(new TextEncoder().encode(big.slice(200_000))); ctl.close(); } });
    const streamed = new Request("http://localhost:3000/api/mcp", { method: "POST", headers: { host: "localhost:3000", "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${c.token}` }, body: stream, duplex: "half" } as RequestInit);
    expect((await route.POST(streamed)).status).toBe(413);
    spy.mockRestore();
    connect.mockRestore();
    // exactly at the limit is read (it is then not JSON: 400 parse error, not 413)
    const edge = await route.POST(post(c.token, null, {}, "x".repeat(limits.MCP_BODY_MAX_BYTES)));
    expect(edge.status).toBe(400);
    expect(await countRows(c.id)).toBe(0); // neither 413 nor a parse error wrote a row
  });

  it("an unauthenticated caller never makes the server read the body (the stream is not pulled)", async () => {
    const stream = new ReadableStream<Uint8Array>({ pull(ctl) { ctl.enqueue(new TextEncoder().encode("{}")); ctl.close(); } });
    const req = new Request("http://localhost:3000/api/mcp", { method: "POST", headers: { host: "localhost:3000", "content-type": "application/json", authorization: `Bearer ${t.newToken().token}` }, body: stream, duplex: "half" } as RequestInit);
    expect((await route.POST(req)).status).toBe(401);
    expect(req.bodyUsed).toBe(false); // nobody took a reader on the body
    const known = await newToken();
    const ok = new Request("http://localhost:3000/api/mcp", { method: "POST", headers: { host: "localhost:3000", "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${known.token}` }, body: JSON.stringify(PING) });
    expect((await route.POST(ok)).status).toBe(200);
    expect(ok.bodyUsed).toBe(true); // the control: with a good token the body IS read, so the check above can fail
  });

  it("not JSON, a batch, a bare value, a stream method: 400 with a JSON-RPC error, no row; the answer never repeats the body", async () => {
    const c = await newToken();
    for (const raw of ["{not json", "[" + JSON.stringify(PING) + "]", "42", "null", "\"hello\"", JSON.stringify({ jsonrpc: "2.0", id: 9, method: "subscriptions/listen", params: {} })]) {
      const res = await route.POST(post(c.token, null, {}, raw));
      expect(res.status, raw).toBe(400);
      const text = await res.text();
      expect(JSON.parse(text).error.code).toBeLessThan(0);
      expect(text).not.toContain("hello");
      expect(text).not.toContain("not json");
    }
    // invalid UTF-8
    const bad = await route.POST(post(c.token, null, {}, new Uint8Array([0x7b, 0xff, 0xfe, 0x7d])));
    expect(bad.status).toBe(400);
    expect(await countRows(c.id)).toBe(0);
  });

  // S-289 L2 (Skeptic S-271): "answers never repeat a header or body value" was not literally true. The JSON-RPC `id` IS sent back, as the protocol requires.
  it("the ONE request value an answer repeats is the JSON-RPC `id` (a string or a number, whole; any other kind of id becomes null); the method, the params and every header are not repeated", async () => {
    const c = await newToken();
    const longId = `id-${"x".repeat(2000)}`;
    const marker = "MARKER-PARAM-VALUE";
    const ask = async (id: unknown) => {
      const res = await route.POST(post(c.token, { jsonrpc: "2.0", id, method: "subscriptions/listen", params: { note: marker } }, { "x-marker-header": "MARKER-HEADER-VALUE" }));
      expect(res.status).toBe(400);
      return await res.text();
    };
    const long = await ask(longId);
    expect(JSON.parse(long).id).toBe(longId); // the whole 2,007 characters come back, JSON-escaped
    expect(JSON.parse(await ask(7)).id).toBe(7);
    for (const odd of [{ a: marker }, [marker], true, null]) expect(JSON.parse(await ask(odd)).id, JSON.stringify(odd)).toBeNull();
    for (const text of [long, await ask("short")]) {
      for (const never of [marker, "MARKER-HEADER-VALUE", "subscriptions/listen", c.token, "localhost"]) expect(text, never).not.toContain(never);
    }
    expect(await countRows(c.id)).toBe(0);
  });

  it("the Authorization header and cookies are not handed to the protocol layer (the request the SDK sees has neither)", async () => {
    const { forwardedHeaders } = await import("@/lib/mcp/handler");
    const h = forwardedHeaders(new Headers({ authorization: "Bearer x", cookie: "a=b", origin: "o", "sec-fetch-site": "none", "content-type": "application/json", accept: "application/json", "mcp-protocol-version": "2025-06-18" }));
    expect([...h.keys()].sort()).toEqual(["accept", "content-type", "mcp-protocol-version"]);
  });

  // ---- revocation inside the call ----------------------------------------------------------------------------------------------------------------------
  it("a token revoked AFTER the first check but before the call's transaction still stops the call: 401, nothing written (design 1.3 step 1)", async () => {
    const c = await newToken();
    const { serveMcp } = await import("@/lib/mcp/handler");
    const verified = await t.verifyToken(c.token);
    expect(verified).not.toBeNull();
    await t.revokeToken(ws, userId, c.id); // lands between authenticateMcp and the transaction
    const res = await serveMcp(post(c.token, PING), verified!);
    expect(res.status).toBe(401);
    expect(await countRows(c.id)).toBe(0);
  });

  it("a revoke that waits behind a call in flight takes effect right after it: the next call is 401", async () => {
    const c = await newToken();
    expect((await route.POST(post(c.token, PING))).status).toBe(200);
    await t.revokeToken(ws, userId, c.id);
    expect((await route.POST(post(c.token, PING))).status).toBe(401);
  });

  // ---- caps ----------------------------------------------------------------------------------------------------------------------------------------------------
  it("read cap: 60 calls in a minute pass, the 61st is 429 with Retry-After and a plain sentence, and writes NO row (the count stays 60)", async () => {
    const c = await newToken();
    await seed(c.id, limits.MCP_READ_PER_MINUTE - 1, "ping");
    const ok = await route.POST(post(c.token, PING));
    expect(ok.status).toBe(200);
    expect(await countRows(c.id)).toBe(60);
    const refused = await route.POST(post(c.token, PING));
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(Number(refused.headers.get("retry-after"))).toBeLessThanOrEqual(60);
    const j = await rpc(refused);
    expect(j.error?.message).toMatch(/used its 60 calls for this minute\. Try again in \d+ seconds?\./);
    expect(j.id).toBe(2);
    expect(await countRows(c.id)).toBe(60);
  });

  it("calls older than a minute do not count; another token's calls do not count", async () => {
    const c = await newToken();
    const other = await newToken();
    await seed(c.id, 200, "ping", "2 minutes");
    await seed(other.id, 60, "ping");
    expect((await route.POST(post(c.token, PING))).status).toBe(200);
    expect((await route.POST(post(other.token, PING))).status).toBe(429);
  });

  it("write cap: a call that names a write tool has its own, lower cap (10 a minute); the 11th is 429 BEFORE the transaction; read calls are unaffected; no row for the refused one", async () => {
    const c = await newToken();
    await seed(c.id, limits.MCP_WRITE_PER_MINUTE, "create_drafts");
    // the cheap gate: with this token's row locked by somebody else, a call that is over the cap must still be answered AT ONCE (it never reaches the lock)
    const holder = await pool.connect();
    await holder.query("begin");
    await holder.query("select id from api_tokens where id = $1 for update", [c.id]);
    let refused: Response | null;
    try {
      refused = await Promise.race([route.POST(post(c.token, toolCall("create_drafts"))), new Promise<null>((r) => setTimeout(() => r(null), 2000))]);
    } finally {
      await holder.query("rollback");
      holder.release();
    }
    expect(refused).not.toBeNull();
    expect(refused!.status).toBe(429);
    expect((await rpc(refused!)).error?.message).toMatch(/10 write calls/);
    expect((await route.POST(post(c.token, PING))).status).toBe(200); // the read bucket is separate
    expect(await countRows(c.id)).toBe(limits.MCP_WRITE_PER_MINUTE + 1);
    // 9 write rows: the 10th passes the gate and the locked count, and is logged
    await pool.query("delete from mcp_calls where token_id = $1", [c.id]);
    await seed(c.id, limits.MCP_WRITE_PER_MINUTE - 1, "update_draft"); // update_draft and discard_draft count with create_drafts
    const last = await route.POST(post(c.token, toolCall("create_drafts")));
    expect(last.status).toBe(200);
    expect((await rows(c.id)).filter((r) => r.tool === "create_drafts")).toHaveLength(1);
  });

  it("busy check: a third write call of one token while two are running is refused at once (429, 'running'), and the two that were running still finish after the lock is released", async () => {
    const c = await newToken();
    const holder = await pool.connect();
    await holder.query("begin");
    await holder.query("select id from api_tokens where id = $1 for update", [c.id]); // every call of this token now waits at step 1
    try {
      const first = route.POST(post(c.token, toolCall("create_drafts")));
      const second = route.POST(post(c.token, toolCall("create_drafts")));
      await new Promise((r) => setTimeout(r, 300));
      const third = await route.POST(post(c.token, toolCall("create_drafts")));
      expect(third.status).toBe(429);
      expect((await rpc(third)).error?.message).toMatch(/already has 2 write calls running/);
      expect(limits.writesInFlight(c.id)).toBe(2);
      await holder.query("commit");
      const done = await Promise.all([first, second]);
      expect(done.map((d) => d.status)).toEqual([200, 200]); // the SDK answers an unknown tool with a JSON-RPC error inside a 200
      expect(limits.writesInFlight(c.id)).toBe(0);
    } finally {
      holder.release();
    }
    expect(await countRows(c.id)).toBe(2);
  });

  it("a token whose row is locked does not block ANOTHER token (calls of other tokens do not wait)", async () => {
    const a = await newToken();
    const b = await newToken();
    const holder = await pool.connect();
    await holder.query("begin");
    await holder.query("select id from api_tokens where id = $1 for update", [a.id]);
    try {
      const res = await Promise.race([route.POST(post(b.token, PING)), new Promise<null>((r) => setTimeout(() => r(null), 3000))]);
      expect(res).not.toBeNull();
      expect(res!.status).toBe(200);
    } finally {
      await holder.query("rollback");
      holder.release();
    }
  });

  it("exact cap under parallel calls: 20 parallel pings at 50 of 60 used make exactly 10 succeed and 10 refused (the count and the write are one locked step)", async () => {
    const c = await newToken();
    await seed(c.id, 50, "ping");
    const all = await Promise.all(Array.from({ length: 20 }, () => route.POST(post(c.token, PING))));
    expect(all.filter((r) => r.status === 200)).toHaveLength(10);
    expect(all.filter((r) => r.status === 429)).toHaveLength(10);
    expect(await countRows(c.id)).toBe(60);
  });

  it("the daily draft cap counts drafts from the call log, over 24 hours, and refuses the WHOLE call that would pass it (the tools of a later slice call dayCapRefusal)", async () => {
    const c = await newToken();
    await pool.query("insert into mcp_calls (workspace_id, token_id, tool, ok, code, n_created, at) values ($1, $2, 'create_drafts', true, 'ok', 99, now() - interval '23 hours')", [ws, c.id]);
    expect(await limits.dayCapRefusal(pool, c.id, 1)).toBeNull();
    const two = await limits.dayCapRefusal(pool, c.id, 2);
    expect(two?.code).toBe("cap_day_drafts");
    expect(two?.message).toMatch(/has 1 left; this call would make 2\. Nothing was saved/);
    expect(two!.retryAfterSeconds).toBeGreaterThan(0);
    // 24 hours and a half old (a 25-hour window would still count it): does not count
    await pool.query("update mcp_calls set at = now() - interval '24 hours 30 minutes' where token_id = $1", [c.id]);
    expect(await limits.dayCapRefusal(pool, c.id, 100)).toBeNull();
    expect((await limits.dayCapRefusal(pool, c.id, 101))?.code).toBe("cap_day_drafts");
  });

  // ---- the log: prune ---------------------------------------------------------------------------------------------------------------------------------------
  it("a call deletes this workspace's rows older than 90 days (500 at a time), keeps newer ones, and never touches another workspace", async () => {
    const c = await newToken();
    const otherWs = (await pool.query("insert into workspaces (name) values ('s270 other') returning id")).rows[0].id as string;
    made.push(otherWs);
    const otherUser = (await pool.query("insert into users (workspace_id, email, password_hash) values ($1, $2, 'scrypt$x') returning id", [otherWs, `o-${randomUUID()}@example.test`])).rows[0].id as string;
    const ot = await t.createToken({ workspaceId: otherWs, userId: otherUser, name: "other", scope: "read", expiryDays: 30 });
    if (!ot.ok) throw new Error("setup");
    await seed(c.id, 600, "ping", "91 days");
    await seed(c.id, 3, "ping", "89 days");
    await pool.query("insert into mcp_calls (workspace_id, token_id, tool, ok, code, at) select $1, $2, 'ping', true, 'ok', now() - interval '200 days' from generate_series(1, 4)", [otherWs, ot.created.id]);
    expect((await route.POST(post(c.token, PING))).status).toBe(200);
    expect(await countRows(c.id)).toBe(600 - 500 + 3 + 1);
    expect(await countRows(ot.created.id)).toBe(4);
    expect((await route.POST(post(c.token, PING))).status).toBe(200);
    expect(await countRows(c.id)).toBe(3 + 2); // the second call removed the last 100 old ones
  });

  it("the prune never waits for rows another session holds (`skip locked`): with two old rows locked elsewhere, a call returns at once, deletes the other old rows and leaves the locked two", async () => {
    const c = await newToken();
    await seed(c.id, 5, "ping", "100 days");
    const holder = await pool.connect();
    await holder.query("begin");
    await holder.query("select id from mcp_calls where token_id = $1 and at < now() - interval '90 days' order by id limit 2 for update", [c.id]);
    try {
      const res = await Promise.race([route.POST(post(c.token, PING)), new Promise<null>((r) => setTimeout(() => r(null), 3000))]);
      expect(res, "the call must not wait for the locked rows").not.toBeNull();
      expect(res!.status).toBe(200);
      const old = (await pool.query("select count(*)::int as n from mcp_calls where token_id = $1 and at < now() - interval '90 days'", [c.id])).rows[0].n;
      expect(old).toBe(2); // the three unlocked ones are gone, the two locked ones are still there
    } finally {
      await holder.query("rollback");
      holder.release();
    }
  });

  // ---- failure and secrecy ----------------------------------------------------------------------------------------------------------------------------------
  it("a database failure inside the call becomes a fixed 500 sentence with no detail, and the call leaves a row saying internal_error", async () => {
    const c = await newToken();
    const { runCall } = await import("@/lib/mcp/run-call");
    const verified = (await t.verifyToken(c.token))!;
    const secret = `pw-${randomBytes(8).toString("hex")}`;
    const res = await runCall(verified, { tool: "ping" }, async () => {
      throw new Error(`boom ${secret} ${c.token}`);
    });
    expect(res).toEqual({ kind: "error" });
    expect(await rows(c.id)).toEqual([{ tool: "ping", ok: false, code: "internal_error", n_created: 0 }]);
    // and a whole request with the pool refusing to connect: the sentence is fixed
    const realConnect = pool.connect.bind(pool) as (cb?: unknown) => unknown;
    const connect = vi.spyOn(pool, "connect").mockImplementation(((cb?: unknown) => (typeof cb === "function" ? realConnect(cb) : Promise.reject(new Error(`no db ${secret}`)))) as never);
    const out = await route.POST(post(c.token, PING));
    connect.mockRestore();
    expect(out.status).toBe(500);
    const text = await out.text();
    expect(text).toContain("Internal error");
    expect(text).not.toContain(secret);
    expect(text).not.toContain("no db");
  });

  it("the work's own writes roll back with the call: a throw after a write leaves nothing but the internal_error row", async () => {
    const c = await newToken();
    const { runCall } = await import("@/lib/mcp/run-call");
    const verified = (await t.verifyToken(c.token))!;
    const marker = `marker-${randomUUID()}`;
    const res = await runCall(verified, { tool: "ping" }, async (tx) => {
      await tx.query("insert into mcp_calls (workspace_id, token_id, tool, ok, code) values ($1, $2, $3, true, 'ok')", [ws, c.id, "inside"]);
      await tx.query("update workspaces set name = $2 where id = $1", [ws, marker]);
      throw new Error("after the write");
    });
    expect(res).toEqual({ kind: "error" });
    expect((await rows(c.id)).map((r) => r.tool)).toEqual(["ping"]);
    expect((await pool.query("select name from workspaces where id = $1", [ws])).rows[0].name).toBe("s270 route");
  });

  it("the token appears NOWHERE: not in any answer, not in any row of any table the feature writes, not in anything printed (console and stdout/stderr captured across every kind of call)", async () => {
    const c = await newToken();
    const printed: string[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void printed.push(a.map(String).join(" "))));
    const out = vi.spyOn(process.stdout, "write").mockImplementation(((s: string | Uint8Array) => (printed.push(String(s)), true)) as typeof process.stdout.write);
    const err = vi.spyOn(process.stderr, "write").mockImplementation(((s: string | Uint8Array) => (printed.push(String(s)), true)) as typeof process.stderr.write);
    const answers: string[] = [];
    try {
      const reqs = [
        post(c.token, INIT), post(c.token, PING), post(c.token, { jsonrpc: "2.0", id: 4, method: "tools/list" }), post(c.token, toolCall("create_drafts")),
        post(c.token, null, {}, "{broken"), post(c.token, INIT, { origin: "https://x.example" }), post(c.token, INIT, { cookie: `s=${c.token}` }), post(c.token + "z", INIT), post(null, INIT),
        post(c.token, null, { "content-length": "9999999" }, "x"),
      ];
      for (const r of reqs) {
        const res = await route.POST(r);
        answers.push([...res.headers.entries()].join(";") + (await res.text()));
      }
    } finally {
      spies.forEach((s) => s.mockRestore());
      out.mockRestore();
      err.mockRestore();
    }
    expect(printed.join("\n")).not.toContain(c.token);
    for (const a of answers) expect(a).not.toContain(c.token);
    const dump = (await pool.query("select (select coalesce(string_agg(x::text, E'\\n'), '') from mcp_calls x where workspace_id = $1) || (select coalesce(string_agg(y::text, E'\\n'), '') from api_tokens y where workspace_id = $1) as s", [ws])).rows[0].s as string;
    expect(dump).not.toContain(c.token);
    expect(printed.filter((p) => /spv_/.test(p))).toEqual([]);
  });
});
