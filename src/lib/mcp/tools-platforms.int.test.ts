/* eslint-disable @typescript-eslint/no-explicit-any -- test code reads loosely typed JSON answers and rows */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { Client } from "@modelcontextprotocol/client";
import { startMcpTestServer, type McpTestServer } from "@/test-support/mcp-server";
import { MCP_INSTRUCTIONS } from "@/lib/mcp/instructions";

// S-297 A4 with ALL THREE v1 platforms connected (the other tool tests have only Bluesky): the default platform list, per-platform words and limits, the X estimate, an
// account that cannot post, update_draft changing the platform list, and what the handshake says. A workspace of its own; the connections are plain rows (no real login:
// nothing here calls a platform, and the test asserts it).
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("S-297 A4: three connected platforms through the real MCP client (real Postgres, real socket)", () => {
  let srv: McpTestServer;
  let pool: import("pg").Pool;
  let ws: string;
  let user: string;
  let client: Client;
  let lastTool = 0;

  const call = async (name: string, args: Record<string, unknown>) => {
    await pool.query("update mcp_calls set at = at - interval '5 minutes' where workspace_id = $1 and at > now() - interval '3 minutes'", [ws]);
    lastTool++;
    return (await client.callTool({ name, arguments: args })) as { structuredContent?: any; content?: Array<{ text: string }>; isError?: boolean };
  };
  const conn = (platform: string, label: string, status = "active") =>
    pool.query("insert into connections (workspace_id, user_id, platform, external_account_id, account_label, access_token_enc, key_version, status) values ($1, $2, $3, $4, $5, 'not-a-real-token', 1, $6)", [ws, user, platform, `ext-${randomUUID()}`, label, status]);

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    pool = (await import("@/lib/db")).getPool();
    ws = (await pool.query("insert into workspaces (name) values ('s297 platforms') returning id")).rows[0].id as string;
    user = (await pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [ws, `p-${randomUUID()}@example.test`])).rows[0].id as string;
    await conn("bluesky", "me.bsky.test");
    await conn("x", "@me_on_x");
    await conn("linkedin", "Me On LinkedIn", "expired");
    const t = await import("@/lib/mcp/tokens");
    const made = await t.createToken({ workspaceId: ws, userId: user, name: "s297 platforms", scope: "read_draft", expiryDays: 30 });
    if (!made.ok) throw new Error(made.reason);
    srv = await startMcpTestServer();
    client = await srv.client(made.created.token, "Cursor");
  }, 120_000);
  afterAll(async () => {
    await client?.close().catch(() => {});
    await srv?.close();
    await pool.query("delete from workspaces where id = $1", [ws]);
  }, 60_000);

  it("the handshake: the server's name and its instructions say drafts only; the first 512 characters already say it", () => {
    expect(client.getServerVersion()).toMatchObject({ name: "spectravo" });
    const ins = client.getInstructions()!;
    expect(ins).toBe(MCP_INSTRUCTIONS);
    expect(ins.slice(0, 512)).toMatch(/cannot schedule, post, delete a real post, connect an account or read a secret/);
    expect(ins.slice(0, 512)).toMatch(/press Schedule in Spectravo themselves/);
  });

  it("list_accounts: each platform with its limit; X carries the app's own estimate sentence; an expired account says it cannot post", async () => {
    const r = await call("list_accounts", {});
    const a = Object.fromEntries((r.structuredContent!.accounts as any[]).map((x) => [x.platform, x]));
    expect(a.bluesky).toMatchObject({ label: "me.bsky.test", status: "active", can_post: true, limit: 300 });
    expect(a.x).toMatchObject({ status: "active", can_post: true, limit: 280, cost_note: "About $0.015 to post (estimated)." });
    expect(a.linkedin).toMatchObject({ status: "expired", can_post: false, limit: 3000 });
    expect(r.content![0].text).toMatch(/LinkedIn \(Me On LinkedIn\): expired, cannot post until the owner reconnects it/);
    expect(JSON.stringify(r)).not.toContain("not-a-real-token");
  });

  it("platforms left out = every connected platform; each tab is checked against ITS limit, with its own words where given; X shows the estimate", async () => {
    const long = "w".repeat(290); // fits Bluesky's 300 and LinkedIn, not X's 280
    const r = await call("create_drafts", { items: [{ text: long, per_platform: { x: "short words for X https://example.com/a" } }] });
    expect(r.isError).toBeFalsy();
    const card = r.structuredContent!.cards[0];
    expect(card.tabs.map((t: any) => [t.platform, t.included, t.connected, t.limit])).toEqual([
      ["bluesky", true, true, 300],
      ["x", true, true, 280],
      ["linkedin", true, true, 3000],
      ["threads", false, false, undefined],
    ]);
    expect(card.tabs[0].used).toBe(290);
    expect(card.tabs[2].used).toBe(290);
    expect(card.tabs[1].used).toBeLessThan(100); // the X tab holds its own short words, counted the way X counts a link
    expect(card.tabs[1].estimated_cost).toMatch(/^About \$0\.\d+ to post \(estimated\), because https:\/\/example\.com\/a counts as a link\.$/);
    expect(card.tabs[0]).not.toHaveProperty("estimated_cost");
    expect(r.structuredContent!.summary.platforms).toEqual(["bluesky", "x", "linkedin"]);
    // the same long text for X is refused for X, and says so; the item is rejected as a whole (nothing saved)
    const tooLongForX = await call("create_drafts", { items: [{ text: long }] });
    expect(tooLongForX.isError).toBe(true);
    expect(tooLongForX.structuredContent!.rejected[0].message).toMatch(/^X \(290 of 280\)/);
    // but named for the other two it is fine
    const ok = await call("create_drafts", { items: [{ text: long, platforms: ["bluesky", "linkedin"] }] });
    expect(ok.structuredContent!.cards[0].tabs.map((t: any) => t.included)).toEqual([true, false, true, false]);
  });

  it("update_draft can change the platform list and the words for one platform; the saved tabs follow, every tab stays a draft, the card shows the new counts", async () => {
    const made = await call("create_drafts", { items: [{ text: "one text for everyone", platforms: ["bluesky"] }] });
    const c = made.structuredContent!.cards[0];
    const r = await call("update_draft", { post_id: c.post_id, base_revision: c.revision, platforms: ["bluesky", "linkedin"], per_platform: { linkedin: "A longer text, for LinkedIn only." } });
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent!.card.tabs.map((t: any) => [t.platform, t.included, t.used])).toEqual([["bluesky", true, 21], ["x", false, undefined], ["linkedin", true, 33], ["threads", false, undefined]]);
    const rows = (await pool.query(
      `select coalesce(c.platform, v.pending_platform) as platform, v.included, v.linked, v.body, v.status from post_variants v left join connections c on c.id = v.connection_id where v.post_id = $1`,
      [c.post_id],
    )).rows as any[];
    const by = Object.fromEntries(rows.map((x) => [x.platform, x]));
    expect(by.linkedin).toMatchObject({ included: true, linked: false, body: "A longer text, for LinkedIn only.", status: "draft" });
    expect(by.bluesky).toMatchObject({ included: true, linked: true, body: "one text for everyone" });
    expect(rows.every((x) => x.status === "draft")).toBe(true);
    // a later text change moves the linked tabs and leaves LinkedIn's own words alone
    const r2 = await call("update_draft", { post_id: c.post_id, base_revision: 2, text: "changed main text" });
    expect(r2.isError).toBeFalsy();
    const after = Object.fromEntries(((await pool.query(`select coalesce(c.platform, v.pending_platform) as platform, v.body from post_variants v left join connections c on c.id = v.connection_id where v.post_id = $1`, [c.post_id])).rows as any[]).map((x) => [x.platform, x.body]));
    expect(after).toMatchObject({ bluesky: "changed main text", x: "changed main text", linkedin: "A longer text, for LinkedIn only." });
  });

  it("nothing in this file reached a platform: no attempt was written and the workspace has no job", async () => {
    expect((await pool.query("select count(*)::int n from publish_attempts where workspace_id = $1", [ws])).rows[0].n).toBe(0);
    expect((await pool.query("select count(*)::int n from post_variants where workspace_id = $1 and status <> 'draft'", [ws])).rows[0].n).toBe(0);
    expect(lastTool).toBeGreaterThan(3);
  });
});
