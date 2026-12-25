/* eslint-disable @typescript-eslint/no-explicit-any -- test code reads loosely typed JSON answers and rows */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as rules from "@/platforms/rules";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { startMcpTestServer, type McpTestServer } from "@/test-support/mcp-server";
import { MCP_CALL_TEXT_MAX, MCP_RULES_BUDGET_MS, MCP_TEXT_MAX, MCP_WRITE_PER_MINUTE } from "@/lib/mcp/limits";

// S-297 design T8 (a), (c), (e) through the real route: what a hostile or merely heavy call costs. The rules are spied (`checkText`, `xCost` on the real module), so
// "no rule ran" is a count of zero. (b), (f) and (g) are in prepare.test.ts (pure); the 257 KB body and the unauthenticated body are in route.int.test.ts / body-stop.
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("S-297 T8: size limits, the rules budget and the cap pre-check, in front of the platform rules (real route)", () => {
  let p: Pipeline;
  let srv: McpTestServer;
  let t: typeof import("@/lib/mcp/tokens");
  let rid = 1;

  const newToken = async () => {
    const r = await t.createToken({ workspaceId: p.workspaceId, userId: p.userId, name: "s297 t8", scope: "read_draft", expiryDays: 30 });
    if (!r.ok) throw new Error(r.reason);
    return r.created;
  };
  async function create(token: string, items: Array<Record<string, unknown>>) {
    const res = await srv.post(token, { jsonrpc: "2.0", id: rid++, method: "tools/call", params: { name: "create_drafts", arguments: { items } } });
    const text = await res.text();
    const frame = text.split("\n").find((l) => l.startsWith("data:"));
    let json: any = null;
    try {
      json = JSON.parse(frame ? frame.slice(5).trim() : text);
    } catch {
      /* not JSON */
    }
    return { status: res.status, json, result: json?.result as { structuredContent?: any; isError?: boolean } | undefined };
  }
  const posts = async () => Number((await p.pool.query("select count(*)::int n from posts where workspace_id = $1", [p.workspaceId])).rows[0].n);
  const logRows = async (tokenId: string) => Number((await p.pool.query("select count(*)::int n from mcp_calls where token_id = $1", [tokenId])).rows[0].n);

  beforeAll(async () => {
    p = await setupPipeline();
    t = await import("@/lib/mcp/tokens");
    srv = await startMcpTestServer();
  }, 120_000);
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await srv?.close();
    await p?.cleanup();
  }, 60_000);

  it("(a) the time budget: when the rules of a call have used it, the remaining items are refused 'too heavy', nothing is saved for them, and their rules never ran", async () => {
    const tok = await newToken();
    // a clock that moves 150 ms every time it is read: deadline = 150 + 500, items are checked at 300, 450, 600 (ok) and 750, 900, 1050 (over)
    let clock = 0;
    const spy = vi.spyOn(performance, "now").mockImplementation(() => (clock += 150));
    const check = vi.spyOn(rules, "checkText");
    const before = await posts();
    const r = await create(tok.token, Array.from({ length: 6 }, (_, i) => ({ text: `budget item ${i}`, platforms: ["bluesky"] })));
    spy.mockRestore();
    const s = r.result!.structuredContent;
    expect(MCP_RULES_BUDGET_MS).toBe(500);
    expect(s.summary).toMatchObject({ count: 3, created: 3, rejected: 3 });
    expect(s.rejected.map((x: any) => x.index)).toEqual([3, 4, 5]);
    for (const x of s.rejected) expect(x.message).toMatch(/too heavy for one request.*Send fewer items per call/);
    expect(check.mock.calls.map((c) => c[1])).toEqual(["budget item 0", "budget item 1", "budget item 2"]); // no rule for the items that were refused
    expect(await posts()).toBe(before + 3);
  });

  it("(c) one text of 3,001 characters, and 11 texts of 3,000 (more than the 30,000 of a call), are refused AS A CALL before any rule runs: no rule, no post, no call-log row", async () => {
    const tok = await newToken();
    const check = vi.spyOn(rules, "checkText");
    const cost = vi.spyOn(rules, "xCost");
    const before = await posts();
    const one = await create(tok.token, [{ text: "a".repeat(MCP_TEXT_MAX + 1), platforms: ["linkedin"] }]);
    expect(one.status).toBe(400);
    expect(one.json.error.message).toMatch(/MCP_TEXT_MAX/);
    const many = await create(tok.token, Array.from({ length: 11 }, () => ({ text: "b".repeat(MCP_TEXT_MAX), platforms: ["linkedin"] })));
    expect(many.status).toBe(400);
    expect(many.json.error.message).toMatch(/MCP_CALL_TEXT_MAX/);
    expect(MCP_CALL_TEXT_MAX).toBe(30_000);
    const xTooLong = await create(tok.token, [{ text: "c".repeat(1001), platforms: ["x"] }]);
    expect(xTooLong.json.error.message).toMatch(/MCP_X_TEXT_MAX/);
    expect(check).not.toHaveBeenCalled();
    expect(cost).not.toHaveBeenCalled();
    expect(await posts()).toBe(before);
    expect(await logRows(tok.id)).toBe(0); // a call refused by a size rule writes NO row
  });

  it("(e) a token already at its write cap sends 30 parallel create_drafts: all refused (429) and the rules ran ZERO times", async () => {
    const tok = await newToken();
    await p.pool.query("insert into mcp_calls (workspace_id, token_id, tool, ok, code) select $1, $2, 'create_drafts', true, 'ok' from generate_series(1, $3)", [p.workspaceId, tok.id, MCP_WRITE_PER_MINUTE]);
    const check = vi.spyOn(rules, "checkText");
    const before = await posts();
    const answers = await Promise.all(Array.from({ length: 30 }, (_, i) => create(tok.token, [{ text: `over the cap ${i}`, platforms: ["bluesky"] }])));
    expect(answers.every((a) => a.status === 429)).toBe(true);
    expect(check).not.toHaveBeenCalled();
    expect(await posts()).toBe(before);
    expect(await logRows(tok.id)).toBe(MCP_WRITE_PER_MINUTE);
  });

  it("(e) a token below its cap whose row somebody holds locked, sends 30 parallel create_drafts: the rules run for AT MOST 2 of them, the rest are refused as busy at once, and the two finish when the lock is let go", async () => {
    const tok = await newToken();
    const check = vi.spyOn(rules, "checkText");
    const holder = await p.pool.connect();
    await holder.query("begin");
    await holder.query("select id from api_tokens where id = $1 for update", [tok.id]);
    try {
      const settled: number[] = [];
      const all = Array.from({ length: 30 }, (_, i) => create(tok.token, [{ text: `busy ${i}`, platforms: ["bluesky"] }]).then((r) => (settled.push(i), r)));
      // 28 are answered while the lock is still held; the 2 in flight wait at it
      await vi.waitFor(() => expect(settled.length).toBe(28), { timeout: 10_000 });
      await new Promise((r) => setTimeout(r, 500));
      expect(settled.length).toBe(28);
      // the rules for the two calls that are in flight have run (they run BEFORE the lock is asked for); for no other call
      expect(check.mock.calls.length).toBe(2);
      await holder.query("commit");
      const done = await Promise.all(all);
      expect(done.filter((d) => d.status === 200)).toHaveLength(2);
      const busy = done.filter((d) => d.status === 429);
      expect(busy).toHaveLength(28);
      expect(busy.every((d) => /already has 2 write calls running/.test(d.json.error.message))).toBe(true);
      expect(check.mock.calls.length).toBe(2);
    } finally {
      holder.release();
    }
  }, 60_000);

  it("the rules run BEFORE the transaction: while a call's text is being checked the token's row is not locked by it (a slow text never makes the token's other calls wait)", async () => {
    const tok = await newToken();
    let rulesRan = false;
    const real = rules.checkText;
    vi.spyOn(rules, "checkText").mockImplementation(((...a: Parameters<typeof rules.checkText>) => {
      rulesRan = true;
      return real(...a);
    }) as typeof rules.checkText);
    const holder = await p.pool.connect();
    await holder.query("begin");
    await holder.query("select id from api_tokens where id = $1 for update", [tok.id]); // the token's row is locked by someone else the whole time
    try {
      const pending = create(tok.token, [{ text: "rules before the lock", platforms: ["bluesky"] }]);
      // the rules have run although the token's row is locked by someone else: they do not need it, and the call is still waiting for it
      await vi.waitFor(() => expect(rulesRan).toBe(true), { timeout: 5000 });
      expect(await Promise.race([pending.then(() => "answered"), new Promise((r) => setTimeout(() => r("still waiting at the lock"), 300))])).toBe("still waiting at the lock");
      await holder.query("commit");
      expect((await pending).status).toBe(200);
    } finally {
      holder.release();
    }
  }, 60_000);
});
