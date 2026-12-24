/* eslint-disable @typescript-eslint/no-explicit-any -- test code reads loosely typed JSON answers */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { Client } from "@modelcontextprotocol/client";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { startMcpTestServer, type McpTestServer } from "@/test-support/mcp-server";
import { MCP_TOOLS } from "@/lib/mcp/tools";
import { TOOL_NAMES } from "@/lib/mcp/tools/types";

// S-297 A4 / A5, design 8.1 tests 10-14, 20 and T9: the OFFICIAL MCP client (2.6.0) against the real route handler over a real socket, one test per tool and per
// refusal, on a real Postgres (TEST_DATABASE_URL; skipped without it). What each test names is a rule of work/builder/mcp-design.md; the rules of the guarded write
// path itself (replay, the owner's edit, Schedule, the race) are in draft-write.int.test.ts.
const url = process.env.TEST_DATABASE_URL;

type Res = { structuredContent?: Record<string, any>; content?: Array<{ type: string; text: string }>; isError?: boolean }; // eslint-disable-line @typescript-eslint/no-explicit-any

describe.skipIf(!url)("S-297: the six tools through the real MCP client (real Postgres, real socket)", () => {
  let p: Pipeline;
  let srv: McpTestServer;
  let t: typeof import("@/lib/mcp/tokens");
  let writer: Client;
  let reader: Client;
  let writerTokenId: string;
  const tokensMade: string[] = [];

  async function token(scope: "read" | "read_draft", ws = p.workspaceId, user = p.userId) {
    const r = await t.createToken({ workspaceId: ws, userId: user, name: `s297 ${scope}`, scope, expiryDays: 30 });
    if (!r.ok) throw new Error(r.reason);
    tokensMade.push(r.created.id);
    return r.created;
  }
  const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => (await c.callTool({ name, arguments: args })) as Res;
  const create = (items: Array<Record<string, unknown>>, c: Client = writer) => call(c, "create_drafts", { items });
  /** The four tabs of a post in the app's order (bluesky, x, linkedin, threads). */
  const variants = async (postId: string) =>
    (await p.pool.query(
      `select v.status, v.included, v.linked, v.body, v.pending_platform, v.connection_id from post_variants v left join connections c on c.workspace_id = v.workspace_id and c.id = v.connection_id
        where v.post_id = $1 order by array_position(array['bluesky','x','linkedin','threads'], coalesce(c.platform, v.pending_platform))`,
      [postId],
    )).rows as Array<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const countJobs = async () => Number((await p.pool.query("select count(*)::int n from pgboss.job where name = $1", [p.queue.PUBLISH_QUEUE])).rows[0].n);

  beforeAll(async () => {
    p = await setupPipeline();
    t = await import("@/lib/mcp/tokens");
    srv = await startMcpTestServer();
    const w = await token("read_draft");
    writerTokenId = w.id;
    writer = await srv.client(w.token, "Claude Code");
    reader = await srv.client((await token("read")).token);
  }, 120_000);
  // The per-minute write cap (10) is a rule of its own (route.int.test.ts); here every test starts with a quiet minute: the call log is moved out of the 60-second window.
  beforeEach(async () => {
    await p.pool.query("update mcp_calls set at = at - interval '5 minutes' where workspace_id = $1 and at > now() - interval '3 minutes'", [p.workspaceId]);
  });
  afterAll(async () => {
    await writer?.close().catch(() => {});
    await reader?.close().catch(() => {});
    await srv?.close();
    await p?.cleanup();
  }, 60_000);

  // ---- the tool list -------------------------------------------------------------------------------------------------------------------------------
  it("tools/list (token with read_draft): exactly the six tools, with annotations; nothing that schedules or posts", async () => {
    const { tools } = await writer.listTools();
    expect(tools.map((x) => x.name).sort()).toEqual([...TOOL_NAMES].sort());
    expect(tools.map((x) => x.name).join(" ")).not.toMatch(/schedule|publish|post_now|cancel|retry|connect|token|secret/);
    const by = Object.fromEntries(tools.map((x) => [x.name, x]));
    for (const ro of ["list_accounts", "list_posts", "get_post_status"]) expect(by[ro].annotations).toMatchObject({ readOnlyHint: true });
    expect(by.create_drafts.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true });
    expect(by.update_draft.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(by.discard_draft.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    for (const x of tools) expect(x.description, x.name).toMatch(/Use this when/);
    for (const x of tools) expect(x.description, x.name).toMatch(/Don't use/);
  });
  it("tools/list (token with read): only the three read tools; calling a draft tool is refused and writes nothing", async () => {
    const { tools } = await reader.listTools();
    expect(tools.map((x) => x.name).sort()).toEqual(["get_post_status", "list_accounts", "list_posts"]);
    const before = Number((await p.pool.query("select count(*)::int n from posts where workspace_id = $1", [p.workspaceId])).rows[0].n);
    const r = await reader.callTool({ name: "create_drafts", arguments: { items: [{ text: "should never be saved" }] } }).catch((e) => e as Error);
    expect(r instanceof Error || (r as Res).isError === true).toBe(true);
    expect(Number((await p.pool.query("select count(*)::int n from posts where workspace_id = $1", [p.workspaceId])).rows[0].n)).toBe(before);
  });
  it("the registry is the fixed array: its names are the pinned list, in a stable order, each tool's scope matches the write-tool list the caps use", async () => {
    const limits = await import("@/lib/mcp/limits");
    expect(MCP_TOOLS.map((x) => x.name)).toEqual(["list_accounts", "create_drafts", "update_draft", "discard_draft", "list_posts", "get_post_status"]);
    expect(MCP_TOOLS.filter((x) => x.scope === "draft").map((x) => x.name).sort()).toEqual([...limits.MCP_WRITE_TOOLS].sort());
  });

  // ---- list_accounts -------------------------------------------------------------------------------------------------------------------------------
  it("list_accounts: platform, label, status, can_post, the platform's limit; never a token, key, scope or account id", async () => {
    const r = await call(reader, "list_accounts");
    expect(r.isError).toBeFalsy();
    const accounts = r.structuredContent!.accounts as Array<Record<string, unknown>>;
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({ platform: "bluesky", status: "active", can_post: true, limit: 300 });
    expect(Object.keys(accounts[0]).sort()).toEqual(["can_post", "label", "limit", "platform", "status"]);
    const dump = JSON.stringify(r);
    const secret = (await p.pool.query("select access_token_enc, refresh_token_enc, external_account_id from connections where workspace_id = $1", [p.workspaceId])).rows[0] as Record<string, string | null>;
    for (const v of Object.values(secret)) if (v) expect(dump).not.toContain(v);
    expect(r.content![0].text).toMatch(/1 connected account/);
  });

  // ---- create_drafts -------------------------------------------------------------------------------------------------------------------------------
  it("create_drafts: a draft per item, all four tabs saved (threads and unlisted platforms included:false), the AI row, a card with counts and an open link, Nothing is scheduled", async () => {
    const jobs0 = await countJobs();
    const r = await create([
      { text: "Shipped the calendar view today.", request_id: randomUUID(), note: "from the changelog", suggested_at: "2026-12-30T09:00:00+05:30" },
      { text: "A longer LinkedIn post about the week.", platforms: ["bluesky", "linkedin"], per_platform: { linkedin: "A longer LinkedIn post about the week, with more words for LinkedIn." } },
    ]);
    expect(r.isError).toBeFalsy();
    const s = r.structuredContent!;
    expect(s.summary).toEqual({ count: 2, created: 2, rejected: 0, replayed: 0, platforms: ["bluesky", "linkedin"], scheduled: 0 });
    expect(s.rejected).toEqual([]);
    expect(s.open_all_url).toMatch(/\/$/);
    expect(r.content![0].text).toMatch(/Created 2 drafts for Bluesky, LinkedIn\. Nothing is scheduled\./);
    const [a, b] = s.cards as Array<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(a).toMatchObject({ status: "draft", revision: 1, note: "from the changelog", suggested_at: "2026-12-30T03:30:00.000Z", index: 0 });
    expect(a.open_url).toBe(`${(s.open_all_url as string)}compose/${a.post_id}`);
    // Only Bluesky is connected: the default is the connected platform, nothing else
    expect(a.tabs.map((x: any) => [x.platform, x.included, x.connected])).toEqual([["bluesky", true, true], ["x", false, false], ["linkedin", false, false], ["threads", false, false]]);
    expect(a.tabs[0]).toMatchObject({ used: 32, limit: 300, ok: true, problems: [] });
    expect(a.tabs[1]).toEqual({ platform: "x", included: false, connected: false });
    expect(b.tabs.map((x: any) => [x.platform, x.included])).toEqual([["bluesky", true], ["x", false], ["linkedin", true], ["threads", false]]); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(b.tile.badges).toEqual(["bluesky", "linkedin"]);
    // what is stored
    const rowsA = await variants(a.post_id);
    expect(rowsA).toHaveLength(4);
    expect(rowsA.every((x) => x.status === "draft")).toBe(true);
    expect(rowsA.map((x) => x.included)).toEqual([true, false, false, false]);
    expect(rowsA.filter((x) => x.connection_id === p.connectionId)).toHaveLength(1);
    const rowsB = await variants(b.post_id);
    expect(rowsB.map((x) => [x.included, x.linked, x.body])).toEqual([
      [true, true, "A longer LinkedIn post about the week."],
      [false, true, "A longer LinkedIn post about the week."],
      [true, false, "A longer LinkedIn post about the week, with more words for LinkedIn."],
      [false, true, "A longer LinkedIn post about the week."],
    ]);
    const meta = (await p.pool.query("select token_id, client_name, note, suggested_at, ai_revision from post_ai_meta where post_id = $1", [a.post_id])).rows[0];
    expect(meta).toMatchObject({ token_id: writerTokenId, note: "from the changelog", ai_revision: 1 });
    expect((meta.suggested_at as Date).toISOString()).toBe("2026-12-30T03:30:00.000Z");
    // logged: one row, n_created 2, both post ids, no text
    const log = (await p.pool.query("select tool, ok, code, n_created, post_ids::text[] as ids from mcp_calls where token_id = $1 and tool = 'create_drafts' order by at desc limit 1", [writerTokenId])).rows[0];
    expect(log).toMatchObject({ tool: "create_drafts", ok: true, code: "ok", n_created: 2 });
    expect([...log.ids].sort()).toEqual([a.post_id, b.post_id].sort());
    expect(await countJobs()).toBe(jobs0); // nothing was queued: a draft is not scheduled
  });

  it("create_drafts: an over-limit item and an empty one are rejected with a sentence naming the platform and the limit, saved nothing, while the good item beside them is saved", async () => {
    const before = Number((await p.pool.query("select count(*)::int n from posts where workspace_id = $1", [p.workspaceId])).rows[0].n);
    const r = await create([{ text: "x".repeat(320), platforms: ["bluesky"] }, { text: "fine one", platforms: ["bluesky"] }, { text: " " }]);
    expect(r.isError).toBeFalsy();
    const s = r.structuredContent!;
    expect(s.summary).toMatchObject({ count: 1, created: 1, rejected: 2 });
    expect(s.rejected).toEqual([
      { index: 0, message: expect.stringMatching(/Bluesky \(320 of 300\).*Nothing was saved for this item/) },
      { index: 2, message: "text is empty. Write the post first." },
    ]);
    expect(Number((await p.pool.query("select count(*)::int n from posts where workspace_id = $1", [p.workspaceId])).rows[0].n)).toBe(before + 1);
    expect(r.content![0].text).toMatch(/Not saved: item 1: Bluesky/);
  });

  it("create_drafts: when every item is rejected the answer is an error, nothing is saved, and the call is logged ok=false with n_created 0", async () => {
    const r = await create([{ text: "y".repeat(400), platforms: ["bluesky"] }]);
    expect(r.isError).toBe(true);
    expect(r.structuredContent!.summary).toMatchObject({ count: 0, created: 0, rejected: 1, scheduled: 0 });
    const log = (await p.pool.query("select ok, code, n_created from mcp_calls where token_id = $1 and tool = 'create_drafts' order by at desc limit 1", [writerTokenId])).rows[0];
    expect(log).toEqual({ ok: false, code: "rejected", n_created: 0 });
  });

  it("T9: platforms or per_platform naming threads is refused with the Threads sentence and nothing is saved; an unknown key in an item is refused by the shape", async () => {
    const before = Number((await p.pool.query("select count(*)::int n from posts where workspace_id = $1", [p.workspaceId])).rows[0].n);
    const a = await create([{ text: "hi", platforms: ["threads"] }]);
    expect(a.isError).toBe(true);
    expect(a.structuredContent!.rejected).toEqual([{ index: 0, message: "Threads is not in Spectravo yet. Name only bluesky, x or linkedin." }]);
    const b = await create([{ text: "hi", platforms: ["bluesky"], per_platform: { threads: "hi" } }]);
    expect(b.structuredContent!.rejected[0].message).toMatch(/Threads is not in Spectravo yet/);
    const c = await call(writer, "create_drafts", { items: [{ text: "hi", platforms: ["bluesky"], status: "scheduled", scheduled_at: "2026-12-30T09:00:00Z" }] }).catch((e) => e as Error);
    expect(c instanceof Error || (c as Res).isError === true).toBe(true);
    expect(Number((await p.pool.query("select count(*)::int n from posts where workspace_id = $1", [p.workspaceId])).rows[0].n)).toBe(before);
  });

  it("a normal draft's threads tab is saved included:false (T9), even when the AI named every other platform", async () => {
    const r = await create([{ text: "all of them", platforms: ["bluesky", "x", "linkedin"] }]);
    const id = r.structuredContent!.cards[0].post_id as string;
    const rows = await variants(id);
    expect(rows.map((x) => x.included)).toEqual([true, true, true, false]);
    expect(rows.slice(1).every((x) => x.connection_id === null && x.pending_platform !== null)).toBe(true);
  });

  it("the X tab carries the app's own estimate sentence; size problems refuse the call before anything is saved (21 items)", async () => {
    const r = await create([{ text: "price check https://example.com/page", platforms: ["x"] }]);
    const x = r.structuredContent!.cards[0].tabs.find((q: any) => q.platform === "x"); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(x.estimated_cost).toMatch(/^About \$0\.\d+ to post \(estimated\)/);
    const before = Number((await p.pool.query("select count(*)::int n from posts where workspace_id = $1", [p.workspaceId])).rows[0].n);
    const many = await call(writer, "create_drafts", { items: Array.from({ length: 21 }, () => ({ text: "a", platforms: ["bluesky"] })) }).catch((e) => e as Error);
    expect(many instanceof Error ? many.message : JSON.stringify(many)).toMatch(/MCP_ITEMS_PER_CALL|limit is 20/);
    expect(Number((await p.pool.query("select count(*)::int n from posts where workspace_id = $1", [p.workspaceId])).rows[0].n)).toBe(before);
  });

  // ---- update_draft and discard_draft --------------------------------------------------------------------------------------------------------------
  it("update_draft: changes the text with the right base_revision, bumps the revision, keeps the AI row in step, returns the card; a wrong base_revision is refused and says the right one", async () => {
    const made = await create([{ text: "first words", platforms: ["bluesky"], note: "n1" }]);
    const card = made.structuredContent!.cards[0];
    const r = await call(writer, "update_draft", { post_id: card.post_id, base_revision: card.revision, text: "second words", note: "n2" });
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent!.card).toMatchObject({ post_id: card.post_id, revision: 2, note: "n2", status: "draft" });
    expect(r.structuredContent).toMatchObject({ updated: true, replayed: false });
    expect(r.content![0].text).toMatch(/^Draft updated\. Nothing is scheduled\./);
    const row = (await p.pool.query("select p.body, p.revision, m.ai_revision, m.note from posts p join post_ai_meta m on m.post_id = p.id where p.id = $1", [card.post_id])).rows[0];
    expect(row).toEqual({ body: "second words", revision: 2, ai_revision: 2, note: "n2" });
    expect((await variants(card.post_id)).filter((x) => x.included).map((x) => x.body)).toEqual(["second words"]);
    const stale = await call(writer, "update_draft", { post_id: card.post_id, base_revision: 1, text: "third words" });
    expect(stale.isError).toBe(true);
    expect(stale.structuredContent!.message).toMatch(/now at revision 2.*Nothing was changed/);
    expect(stale.structuredContent!.current).toMatchObject({ revision: 2, text: "second words", platforms: ["bluesky"] });
    expect((await p.pool.query("select body from posts where id = $1", [card.post_id])).rows[0].body).toBe("second words");
  });

  it("update_draft: an over-limit text is refused with the platform and the limit, nothing is written; nothing to change is refused; threads is refused", async () => {
    const made = await create([{ text: "short", platforms: ["bluesky"] }]);
    const card = made.structuredContent!.cards[0];
    const over = await call(writer, "update_draft", { post_id: card.post_id, base_revision: 1, text: "z".repeat(310) });
    expect(over.isError).toBe(true);
    expect(over.structuredContent!.message).toMatch(/Bluesky \(310 of 300\)/);
    const none = await call(writer, "update_draft", { post_id: card.post_id, base_revision: 1 }).catch((e) => e as Error);
    expect(none instanceof Error ? none.message : JSON.stringify(none)).toMatch(/Nothing to change/);
    const th = await call(writer, "update_draft", { post_id: card.post_id, base_revision: 1, platforms: ["threads"] }).catch((e) => e as Error);
    expect(th instanceof Error ? th.message : JSON.stringify(th)).toMatch(/Threads is not in Spectravo yet/);
    expect((await p.pool.query("select body, revision from posts where id = $1", [card.post_id])).rows[0]).toEqual({ body: "short", revision: 1 });
  });

  it("discard_draft: deletes an untouched draft of its own (post, tabs and AI row go), and says so; again, it is gone", async () => {
    const made = await create([{ text: "to throw away", platforms: ["bluesky"] }]);
    const card = made.structuredContent!.cards[0];
    const r = await call(writer, "discard_draft", { post_id: card.post_id, base_revision: card.revision });
    expect(r.structuredContent).toEqual({ discarded: true });
    for (const q of ["posts where id", "post_variants where post_id", "post_ai_meta where post_id"]) expect(Number((await p.pool.query(`select count(*)::int n from ${q} = $1`, [card.post_id])).rows[0].n), q).toBe(0);
    const again = await call(writer, "discard_draft", { post_id: card.post_id, base_revision: card.revision });
    expect(again.isError).toBe(true);
    expect(again.structuredContent).toMatchObject({ discarded: false, reason: "gone" });
  });

  // ---- list_posts / get_post_status ----------------------------------------------------------------------------------------------------------------
  it("list_posts and get_post_status show a composer draft, an AI draft, a scheduled post and a failed one in the app's own words, newest first, with links; a failed attempt's text is NOT returned", async () => {
    const sched = await p.scheduled("a scheduled post for the list", 3_600_000);
    const failedPost = await p.scheduled("a post that failed for the list", -60_000);
    const poison = "PLATFORM-SAYS-your-password-is-hunter2-and-token-abc";
    await p.pool.query("update post_variants set status = 'failed' where id = $1", [failedPost.variantId]);
    await p.pool.query("insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, error_code, error_message) values ($1, $2, 1, $3, 'failed', 'provider_rejected', $4)", [p.workspaceId, failedPost.variantId, `${failedPost.variantId}:1`, poison]);
    const composer = await p.draft("a composer draft for the list");
    const made = await create([{ text: "an AI draft for the list", platforms: ["bluesky"] }]);
    const aiId = made.structuredContent!.cards[0].post_id as string;

    const list = await call(reader, "list_posts", { limit: 50 });
    const items = list.structuredContent!.items as Array<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
    const by = (id: string) => items.find((i) => i.post_id === id)!;
    expect(by(aiId)).toMatchObject({ ai_draft: true, ai_editable: true, snippet: "an AI draft for the list" });
    expect(by(aiId).tabs.find((x: any) => x.platform === "bluesky")).toMatchObject({ state: "draft", label: "Draft" }); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(by(composer.postId)).toMatchObject({ ai_draft: false, ai_editable: false });
    const sTab = by(sched.postId).tabs.find((x: any) => x.platform === "bluesky"); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(sTab).toMatchObject({ state: "scheduled", label: "Scheduled" });
    expect(sTab.detail).toMatch(/^Goes out /);
    expect(sTab.scheduled_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const fTab = by(failedPost.postId).tabs.find((x: any) => x.platform === "bluesky"); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(fTab).toMatchObject({ state: "failed", label: "Failed", detail: "This post could not be published. Nothing was posted." });
    for (const i of items) expect(i.open_url).toMatch(/\/compose\/[0-9a-f-]{36}$/);
    expect(JSON.stringify(list)).not.toContain(poison);
    expect(JSON.stringify(list)).not.toMatch(/hunter2|provider_rejected/);
    // newest edit first
    const stamps = items.map((i) => i.updated_at as string);
    expect([...stamps].sort().reverse()).toEqual(stamps);

    const one = await call(reader, "get_post_status", { post_id: failedPost.postId });
    expect(one.structuredContent!.post.tabs.find((x: any) => x.platform === "bluesky")).toMatchObject({ state: "failed" }); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(JSON.stringify(one)).not.toContain(poison);
    const missing = await call(reader, "get_post_status", { post_id: randomUUID() });
    expect(missing.isError).toBe(true);
    const typed = await call(reader, "get_post_status", { post_id: "not-a-uuid'); drop table posts;--" });
    expect(typed.isError).toBe(true);
  });

  it("list_posts: the status filter, paging by cursor (no row twice, none missed) and a bad cursor / time refused in words", async () => {
    await create(Array.from({ length: 5 }, (_, i) => ({ text: `page test ${i}`, platforms: ["bluesky"] })));
    const drafts = await call(reader, "list_posts", { status: "draft", limit: 2 });
    const first = drafts.structuredContent!.items as Array<{ post_id: string }>;
    expect(first).toHaveLength(2);
    expect(drafts.structuredContent!.next_cursor).toEqual(expect.any(String));
    const seen = new Set(first.map((i) => i.post_id));
    let cursor = drafts.structuredContent!.next_cursor as string | null;
    let guard = 0;
    while (cursor && guard++ < 50) {
      const next = await call(reader, "list_posts", { status: "draft", limit: 2, cursor });
      for (const i of next.structuredContent!.items as Array<{ post_id: string }>) {
        expect(seen.has(i.post_id), "no row twice").toBe(false);
        seen.add(i.post_id);
      }
      cursor = next.structuredContent!.next_cursor as string | null;
    }
    const allDrafts = (await p.pool.query(`select count(*)::int n from posts p where p.workspace_id = $1 and exists (select 1 from post_variants v where v.post_id = p.id) and not exists (select 1 from post_variants v where v.post_id = p.id and v.status <> 'draft')`, [p.workspaceId])).rows[0].n;
    expect(seen.size).toBe(allDrafts);
    const sched = await call(reader, "list_posts", { status: "scheduled" });
    expect((sched.structuredContent!.items as Array<{ tabs: Array<{ state: string }> }>).every((i) => i.tabs.some((x) => x.state === "scheduled"))).toBe(true);
    for (const bad of [{ cursor: "garbage" }, { from: "yesterday" }, { to: "2026-13-01T00:00:00Z" }]) {
      const r = await call(reader, "list_posts", bad);
      expect(r.isError, JSON.stringify(bad)).toBe(true);
    }
  });

  // ---- tenants and scope --------------------------------------------------------------------------------------------------------------------------
  it("13: a token of ANOTHER workspace sees none of these posts and cannot update or discard them", async () => {
    const { getPool } = await import("@/lib/db");
    const pool = getPool();
    const ws2 = (await pool.query("insert into workspaces (name) values ('s297 other') returning id")).rows[0].id as string;
    try {
      const u2 = (await pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [ws2, `o-${randomUUID()}@example.test`])).rows[0].id as string;
      const other = await srv.client((await token("read_draft", ws2, u2)).token);
      const made = await create([{ text: "private to workspace one", platforms: ["bluesky"] }]);
      const id = made.structuredContent!.cards[0].post_id as string;
      expect(((await call(other, "list_posts", { limit: 50 })).structuredContent!.items as unknown[]).length).toBe(0);
      expect((await call(other, "get_post_status", { post_id: id })).isError).toBe(true);
      const up = await call(other, "update_draft", { post_id: id, base_revision: 1, text: "taken over" });
      expect(up.isError).toBe(true);
      expect(up.structuredContent!.reason).toBe("gone");
      expect((await call(other, "discard_draft", { post_id: id, base_revision: 1 })).isError).toBe(true);
      expect((await call(other, "list_accounts")).structuredContent!.accounts).toEqual([]);
      expect((await p.pool.query("select body, revision from posts where id = $1", [id])).rows[0]).toEqual({ body: "private to workspace one", revision: 1 });
      await other.close();
    } finally {
      await pool.query("delete from workspaces where id = $1", [ws2]);
    }
  });
});
