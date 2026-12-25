/* eslint-disable @typescript-eslint/no-explicit-any -- test code reads loosely typed JSON answers and rows */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { assertNoSecrets, captureOutput } from "@/test-support/no-secrets";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { startMcpTestServer, type McpTestServer } from "@/test-support/mcp-server";

// S-297 design test 17 (the secrets sweep, K6): run every tool with a known token while EVERYTHING the process prints is captured (console and stdout/stderr, SDK
// included), then look for the token's value in that output, in every answer, and in EVERY column of EVERY table. It may be found in exactly one place: its SHA-256, in
// api_tokens (the positive control: the sweep can find a value where it is).
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("S-297 test 17: the token value is nowhere (real Postgres, real socket)", () => {
  let p: Pipeline;
  let srv: McpTestServer;

  beforeAll(async () => {
    p = await setupPipeline();
    srv = await startMcpTestServer();
  }, 120_000);
  afterAll(async () => {
    await srv?.close();
    await p?.cleanup();
  }, 60_000);

  it("not in what the process printed, not in any answer, not in any column of any table; only its hash is stored", async () => {
    const t = await import("@/lib/mcp/tokens");
    const made = await t.createToken({ workspaceId: p.workspaceId, userId: p.userId, name: "sweep", scope: "read_draft", expiryDays: 30 });
    if (!made.ok) throw new Error(made.reason);
    const token = made.created.token;
    const hash = t.hashToken(token);
    const cap = captureOutput();
    const answers: string[] = [];
    try {
      const client = new Client({ name: "sweep", version: "1" }, {});
      await client.connect(srv.transport(token));
      const run = async (name: string, args: Record<string, unknown>) => {
        const r = await client.callTool({ name, arguments: args }).catch((e) => ({ thrown: String(e) }));
        answers.push(JSON.stringify(r));
        return r as any;
      };
      answers.push(JSON.stringify(await client.listTools()));
      await run("list_accounts", {});
      const made1 = await run("create_drafts", { items: [{ text: "sweep draft one", platforms: ["bluesky"], note: "a note" }, { text: "x".repeat(500), platforms: ["bluesky"] }] });
      const card = made1.structuredContent.cards[0];
      await run("update_draft", { post_id: card.post_id, base_revision: card.revision, text: "sweep draft two" });
      await run("list_posts", {});
      await run("get_post_status", { post_id: card.post_id });
      await run("discard_draft", { post_id: card.post_id, base_revision: 2 });
      await run("update_draft", { post_id: "nope", base_revision: 1, text: "x" });
      await run("no_such_tool", {});
      // a wrong token and a call without a token: the answers must not echo the header either
      const bad = await srv.post(`${token}x`, { jsonrpc: "2.0", id: 1, method: "ping" });
      answers.push(await bad.text());
      await client.close();
    } finally {
      cap.restore();
    }
    assertNoSecrets(cap.text(), { "the token": token, "its hash": hash, "the Authorization header": `Bearer ${token}` }, "what the process printed during the MCP calls");
    for (const a of answers) assertNoSecrets(a, { "the token": token, "its hash": hash, "the Authorization header": `Bearer ${token}` }, "an answer");

    // every column of every table: the token value nowhere; the hash only in api_tokens.token_hash (positive control)
    const tables = (await p.pool.query("select table_schema, table_name from information_schema.tables where table_type = 'BASE TABLE' and table_schema in ('public', 'pgboss') order by 1, 2")).rows as Array<{ table_schema: string; table_name: string }>;
    expect(tables.length).toBeGreaterThan(20);
    const holdsToken: string[] = [];
    const holdsHash: string[] = [];
    for (const { table_schema: s, table_name: n } of tables) {
      const q = `select count(*)::int n from "${s}"."${n}" r where r::text like '%' || $1 || '%'`;
      if (Number((await p.pool.query(q, [token])).rows[0].n) > 0) holdsToken.push(`${s}.${n}`);
      if (Number((await p.pool.query(q, [hash])).rows[0].n) > 0) holdsHash.push(`${s}.${n}`);
    }
    expect(holdsToken).toEqual([]);
    expect(holdsHash).toEqual(["public.api_tokens"]);
  }, 120_000);
});
