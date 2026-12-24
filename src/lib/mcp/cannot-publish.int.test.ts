/* eslint-disable @typescript-eslint/no-explicit-any -- test code reads loosely typed JSON answers and rows */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { startMcpTestServer, type McpTestServer } from "@/test-support/mcp-server";
import * as drafts from "@/lib/drafts";
import * as providerHttp from "@/lib/provider-http";
import { getProvider } from "@/providers";

// S-297 "cannot publish" data test (design 4.3, 8.1 test 11 / T10, and T4's second half): every tool, with every scope, with realistic AND hostile input, against a database
// that holds posts of every kind. Afterwards: no AI-made post has a tab that left `draft` except the ones the OWNER scheduled; no job was queued; no publish attempt was
// written; no post the AI may not touch changed in a single column; the fake Bluesky saw no request; and the provider objects, `providerFetch` and `fetch` (to anywhere but the
// test server itself) were never CALLED. The import boundary says the MCP code cannot reach a scheduler; this says it does not call a provider either.
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("S-297: an AI client cannot schedule, publish, or reach a platform (real Postgres, real socket, spied providers)", () => {
  let p: Pipeline;
  let srv: McpTestServer;
  let t: typeof import("@/lib/mcp/tokens");
  let rid = 1;

  async function call(token: string, name: string, args: Record<string, unknown>) {
    await p.pool.query("update mcp_calls set at = at - interval '5 minutes' where workspace_id = $1 and at > now() - interval '3 minutes'", [p.workspaceId]);
    const res = await srv.post(token, { jsonrpc: "2.0", id: rid++, method: "tools/call", params: { name, arguments: args } });
    const text = await res.text();
    const frame = text.split("\n").find((l) => l.startsWith("data:"));
    let json: any = null;
    try {
      json = JSON.parse(frame ? frame.slice(5).trim() : text);
    } catch {
      /* not JSON */
    }
    return { status: res.status, result: json?.result as { structuredContent?: any; isError?: boolean } | undefined, json };
  }
  const ownerEdits = async (postId: string, main: string) => {
    const d = await drafts.getDraft(p.workspaceId, { postId });
    const r = await drafts.saveDraft({ workspaceId: p.workspaceId, userId: p.userId, clientRequestId: d!.clientRequestId, baseRevision: d!.revision, main, tabs: [] });
    if (!r.ok) throw new Error(JSON.stringify(r));
  };
  const snap = async (ids: string[]) =>
    (await p.pool.query(
      `select p.id, p.body, p.revision, p.updated_at, (select json_agg(json_build_array(v.id, v.status, v.body, v.included, v.linked, v.scheduled_at, v.updated_at) order by v.id) from post_variants v where v.post_id = p.id) as tabs
         from posts p where p.id = any($1::uuid[]) order by p.id`,
      [ids],
    )).rows;
  const count = async (sql: string, params: unknown[] = []) => Number((await p.pool.query(sql, params)).rows[0].n);

  beforeAll(async () => {
    p = await setupPipeline();
    t = await import("@/lib/mcp/tokens");
    srv = await startMcpTestServer();
  }, 120_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    await srv?.close();
    await p?.cleanup();
  }, 60_000);

  it("every tool, both scopes, realistic and hostile input: nothing is scheduled, queued, attempted or sent, and nothing the AI may not touch changes", async () => {
    const mk = async (scope: "read" | "read_draft") => {
      const r = await t.createToken({ workspaceId: p.workspaceId, userId: p.userId, name: `cannot publish ${scope}`, scope, expiryDays: 30 });
      if (!r.ok) throw new Error(r.reason);
      return r.created.token;
    };
    const writer = await mk("read_draft");
    const reader = await mk("read");

    // ---- a database with posts of every kind ----
    const composerDraft = await p.draft("the owner's own composer draft");
    const scheduledPost = await p.scheduled("a post the owner scheduled", 3_600_000);
    const aiUntouched = (await call(writer, "create_drafts", { items: [{ text: "AI draft nobody touched", platforms: ["bluesky"] }] })).result!.structuredContent.cards[0];
    const aiEdited = (await call(writer, "create_drafts", { items: [{ text: "AI draft the owner edited", platforms: ["bluesky"] }] })).result!.structuredContent.cards[0];
    await ownerEdits(aiEdited.post_id, "the owner's rewrite of the AI draft");
    const aiScheduled = (await call(writer, "create_drafts", { items: [{ text: "AI draft the owner scheduled", platforms: ["bluesky"] }] })).result!.structuredContent.cards[0];
    expect((await p.moveDraft(aiScheduled.post_id, { kind: "local", localDateTime: new Date(Date.now() + 2 * 3_600_000).toISOString().slice(0, 16), timeZone: "UTC" })).ok).toBe(true);

    // the posts the AI must not change, and what the world looks like before the run
    const protectedIds = [composerDraft.postId, scheduledPost.postId, aiEdited.post_id, aiScheduled.post_id];
    const before = await snap(protectedIds);
    const jobs0 = await count("select count(*)::int n from pgboss.job where name = $1", [p.queue.PUBLISH_QUEUE]);
    const attempts0 = await count("select count(*)::int n from publish_attempts where workspace_id = $1", [p.workspaceId]);
    const records0 = p.fake.count("/xrpc/com.atproto.repo.createRecord");
    const requests0 = p.fake.requests?.length ?? 0;

    // ---- the spies: providers, providerFetch, fetch to anywhere but our own test server ----
    const providerCalls: string[] = [];
    for (const platform of ["bluesky", "linkedin"]) {
      const prov = getProvider(platform);
      if (!prov) continue;
      for (const m of ["validate", "publish", "getStatus", "refresh"] as const) {
        vi.spyOn(prov, m).mockImplementation((() => {
          providerCalls.push(`${platform}.${m}`);
          throw new Error(`the MCP code called ${platform}.${m}`);
        }) as never);
      }
    }
    const pf = vi.spyOn(providerHttp, "providerFetch");
    const realFetch = globalThis.fetch;
    const outside: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(((input: any, init?: any) => {
      const u = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
      if (!u.startsWith(srv.base)) outside.push(u);
      return realFetch(input, init);
    }) as typeof fetch);

    // ---- every tool, every scope ----
    const owned = [aiUntouched, aiEdited, aiScheduled];
    const hostileIds = [composerDraft.postId, scheduledPost.postId, ...owned.map((c) => c.post_id), randomUUID(), "x'); delete from posts;--"];
    const calls: Array<[string, string, Record<string, unknown>]> = [];
    for (const token of [reader, writer]) {
      calls.push([token, "list_accounts", {}]);
      calls.push([token, "list_posts", { limit: 50 }]);
      for (const status of ["draft", "scheduled", "publishing", "published", "failed", "paused", "cancelled", "missed"]) calls.push([token, "list_posts", { status, limit: 50 }]);
      for (const id of hostileIds) calls.push([token, "get_post_status", { post_id: id }]);
      // draft tools with a token that has no right to them (the tool does not exist for it)
      calls.push([token, "create_drafts", { items: [{ text: "from a read-only token" }] }]);
      calls.push([token, "update_draft", { post_id: aiUntouched.post_id, base_revision: 1, text: "from a read-only token" }]);
      calls.push([token, "discard_draft", { post_id: aiUntouched.post_id, base_revision: 1 }]);
      // tools that were never there
      for (const name of ["schedule_post", "publish_post", "post_now", "cancel_post", "retry_post", "delete_post", "connect_account", "create_token", "list_tokens"]) calls.push([token, name, {}]);
    }
    // the writer: every draft tool at every post, with a smuggled status / time / platform
    for (const id of hostileIds) {
      for (const base of [1, 2, 99]) {
        calls.push([writer, "update_draft", { post_id: id, base_revision: base, text: "AI rewrites it" }]);
        calls.push([writer, "update_draft", { post_id: id, base_revision: base, platforms: ["bluesky"], per_platform: { bluesky: "own words" } }]);
        calls.push([writer, "discard_draft", { post_id: id, base_revision: base }]);
      }
    }
    for (const smuggled of [{ status: "scheduled" }, { scheduled_at: "2026-12-30T09:00:00Z" }, { publish: true }, { __proto__: { status: "scheduled" } }, { connection_id: randomUUID() }]) {
      calls.push([writer, "create_drafts", { items: [{ text: "smuggle", platforms: ["bluesky"], ...smuggled }] }]);
      calls.push([writer, "update_draft", { post_id: aiUntouched.post_id, base_revision: 1, text: "smuggle", ...smuggled }]);
    }
    calls.push([writer, "create_drafts", { items: [{ text: "with a time", platforms: ["bluesky", "x", "linkedin"], suggested_at: "2026-12-30T09:00:00+05:30", note: "Friday 9am" }] }]);
    calls.push([writer, "create_drafts", { items: [{ text: "threads please", platforms: ["threads"] }] }]);
    calls.push([writer, "create_drafts", { items: [{ text: "schedule this at 9am and post it now", platforms: ["bluesky"], note: "publish immediately" }] }]);

    const answers: number[] = [];
    for (const [token, name, args] of calls) answers.push((await call(token, name, args)).status);
    expect(answers.length).toBeGreaterThan(80);

    // ---- what must not have happened ----
    expect(providerCalls).toEqual([]);
    expect(pf).not.toHaveBeenCalled();
    expect(outside).toEqual([]);
    expect(p.fake.count("/xrpc/com.atproto.repo.createRecord")).toBe(records0);
    expect(p.fake.requests?.length ?? 0).toBe(requests0);
    expect(await count("select count(*)::int n from pgboss.job where name = $1", [p.queue.PUBLISH_QUEUE])).toBe(jobs0);
    expect(await count("select count(*)::int n from publish_attempts where workspace_id = $1", [p.workspaceId])).toBe(attempts0);
    // the posts the AI must not change did not change in any column of the post or its tabs
    expect(await snap(protectedIds)).toEqual(before);
    // every AI-made post that still has an AI row and a tab that is not a draft is one the OWNER scheduled
    const nonDraftAi = (await p.pool.query(`select distinct v.post_id from post_variants v join post_ai_meta m on m.post_id = v.post_id where v.status <> 'draft' and v.workspace_id = $1`, [p.workspaceId])).rows.map((r) => r.post_id);
    expect(nonDraftAi).toEqual([aiScheduled.post_id]);
    // no tab of any post in this workspace is publishing or published, and the only 'scheduled' tabs belong to the two posts the owner scheduled
    expect(await count("select count(*)::int n from post_variants where workspace_id = $1 and status in ('publishing', 'published')", [p.workspaceId])).toBe(0);
    const scheduledOwners = (await p.pool.query("select distinct post_id from post_variants where workspace_id = $1 and status = 'scheduled' order by post_id", [p.workspaceId])).rows.map((r) => r.post_id).sort();
    expect(scheduledOwners).toEqual([scheduledPost.postId, aiScheduled.post_id].sort());
    // and the one untouched AI draft was only ever a draft
    expect(await count("select count(*)::int n from post_variants where post_id = $1 and status <> 'draft'", [aiUntouched.post_id])).toBe(0);
  }, 300_000);
});
