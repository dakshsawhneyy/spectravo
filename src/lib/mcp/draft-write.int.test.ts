/* eslint-disable @typescript-eslint/no-explicit-any -- test code reads loosely typed JSON answers and rows */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { startMcpTestServer, type McpTestServer } from "@/test-support/mcp-server";
import * as drafts from "@/lib/drafts";
import { createDraftsTx, deriveRequestId } from "@/lib/mcp/draft-write";
import { prepareCreate } from "@/lib/mcp/prepare";
import { MCP_DRAFTS_PER_DAY } from "@/lib/mcp/limits";

// S-297 B1, design 1.3, 4.2 and tests 10, 12, T1, T2, T3, T7: the guarded write path against a real Postgres. Each test states the rule it pins. The AI is the real route
// (a fetch with a bearer token); the OWNER is the app's own code (saveDraft, moveToScheduled through the pipeline helpers), because the owner is who the AI races against.
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("S-297: the guarded write path (real Postgres)", () => {
  let p: Pipeline;
  let srv: McpServer2;
  type McpServer2 = McpTestServer;
  let t: typeof import("@/lib/mcp/tokens");
  let tokenA: { id: string; token: string };
  let tokenB: { id: string; token: string };
  let rid = 1;

  async function newToken(scope: "read" | "read_draft" = "read_draft") {
    const r = await t.createToken({ workspaceId: p.workspaceId, userId: p.userId, name: "s297 write", scope, expiryDays: 30 });
    if (!r.ok) throw new Error(r.reason);
    return { id: r.created.id, token: r.created.token };
  }
  /** One tools/call to the real route; returns the JSON-RPC body and the HTTP status. */
  async function tool(token: string, name: string, args: Record<string, unknown>) {
    const res = await srv.post(token, { jsonrpc: "2.0", id: rid++, method: "tools/call", params: { name, arguments: args } });
    const text = await res.text();
    let json: any = null;
    try {
      // the 2025 revision answers with one SSE frame, the 2026 revision with plain JSON
      const frame = text.split("\n").find((l) => l.startsWith("data:"));
      json = JSON.parse(frame ? frame.slice(5).trim() : text);
    } catch {
      /* not JSON */
    }
    return { status: res.status, json, result: json?.result as { structuredContent?: any; isError?: boolean; content?: Array<{ text: string }> } | undefined };
  }
  const create = (items: Array<Record<string, unknown>>, token = tokenA.token) => tool(token, "create_drafts", { items });
  const update = (args: Record<string, unknown>, token = tokenA.token) => tool(token, "update_draft", args);
  const discard = (args: Record<string, unknown>, token = tokenA.token) => tool(token, "discard_draft", args);
  const post = async (id: string) => (await p.pool.query("select body, revision, updated_at, client_request_id from posts where id = $1", [id])).rows[0] as { body: string; revision: number; updated_at: Date; client_request_id: string } | undefined;
  const tabs = async (id: string) => (await p.pool.query("select id, status, body, linked, included from post_variants where post_id = $1 order by id", [id])).rows as Array<Record<string, any>>;
  const countPosts = async () => Number((await p.pool.query("select count(*)::int n from posts where workspace_id = $1", [p.workspaceId])).rows[0].n);
  const quietMinute = () => p.pool.query("update mcp_calls set at = at - interval '5 minutes' where workspace_id = $1 and at > now() - interval '3 minutes'", [p.workspaceId]);
  const countJobs = async () => Number((await p.pool.query("select count(*)::int n from pgboss.job where name = $1", [p.queue.PUBLISH_QUEUE])).rows[0].n);
  /** The owner presses Schedule on the whole draft (no edit). */
  const ownerSchedules = (postId: string) => p.moveDraft(postId, { kind: "local", localDateTime: new Date(Date.now() + 2 * 3_600_000).toISOString().slice(0, 16), timeZone: "UTC" });
  /** The owner opens the draft in the composer and saves a change (autosave: the revision moves). */
  async function ownerEdits(postId: string, main: string) {
    const d = await drafts.getDraft(p.workspaceId, { postId });
    const r = await drafts.saveDraft({ workspaceId: p.workspaceId, userId: p.userId, clientRequestId: d!.clientRequestId, baseRevision: d!.revision, main, tabs: [] });
    if (!r.ok) throw new Error(JSON.stringify(r));
  }
  const reasonOf = (r: Awaited<ReturnType<typeof tool>>) => r.result?.structuredContent?.reason as string | undefined;

  beforeAll(async () => {
    p = await setupPipeline();
    t = await import("@/lib/mcp/tokens");
    srv = await startMcpTestServer();
    tokenA = await newToken();
    tokenB = await newToken();
  }, 120_000);
  beforeEach(quietMinute);
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await srv?.close();
    await p?.cleanup();
  }, 60_000);

  // ---- create: the id, the replay, the refusals ------------------------------------------------------------------------------------------------------
  it("the client request id is DERIVED from the token and the request_id: deterministic, a version-4 shaped UUID, different per token, never the raw value", () => {
    const a = deriveRequestId("11111111-1111-4111-8111-111111111111", "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA");
    expect(a).toBe(deriveRequestId("11111111-1111-4111-8111-111111111111", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"));
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a).not.toBe(deriveRequestId("22222222-2222-4222-8222-222222222222", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"));
    expect(a).not.toContain("aaaaaaaa-aaaa");
  });

  it("10/T1 replay: the same request_id and the same content gives the SAME draft (replayed:true), writes nothing, and logs n_created 0", async () => {
    const request_id = randomUUID();
    const item = { text: "replay me", platforms: ["bluesky"], request_id, note: "once" };
    const first = await create([item]);
    const id = first.result!.structuredContent.cards[0].post_id as string;
    const before = await post(id);
    const n0 = await countPosts();
    const again = await create([item]);
    const s = again.result!.structuredContent;
    expect(again.result!.isError).toBeFalsy();
    expect(s.summary).toMatchObject({ count: 1, created: 0, replayed: 1 });
    expect(s.cards[0]).toMatchObject({ post_id: id, replayed: true, revision: 1 });
    expect(again.result!.content![0].text).toMatch(/1 already saved earlier, nothing written/);
    expect(await countPosts()).toBe(n0);
    expect(await post(id)).toEqual(before);
    const log = (await p.pool.query("select n_created, post_ids::text[] as ids from mcp_calls where token_id = $1 and tool = 'create_drafts' order by at desc limit 1", [tokenA.id])).rows[0];
    expect(log).toEqual({ n_created: 0, ids: [id] });
  });

  it("T1 (K5): the same request_id with OTHER text is refused, never rewritten", async () => {
    const request_id = randomUUID();
    const first = await create([{ text: "original words", platforms: ["bluesky"], request_id }]);
    const id = first.result!.structuredContent.cards[0].post_id as string;
    const before = await post(id);
    const tabsBefore = await tabs(id);
    const r = await create([{ text: "other words entirely", platforms: ["bluesky"], request_id }]);
    expect(r.result!.isError).toBe(true);
    expect(r.result!.structuredContent.rejected[0].message).toMatch(/already used for a different draft, so nothing was changed/);
    expect(await post(id)).toEqual(before);
    expect(await tabs(id)).toEqual(tabsBefore);
    // another platform list is "other content" too
    const r2 = await create([{ text: "original words", platforms: ["bluesky", "x"], request_id }]);
    expect(r2.result!.isError).toBe(true);
    expect(await tabs(id)).toEqual(tabsBefore);
  });

  it("T1: after the owner presses Schedule (no edit, the revision does not move), the same request_id is refused whatever the text, even the SAME text (not 'replayed'); body, tabs and revision are untouched", async () => {
    const request_id = randomUUID();
    const first = await create([{ text: "will be scheduled by the owner", platforms: ["bluesky"], request_id }]);
    const id = first.result!.structuredContent.cards[0].post_id as string;
    const sched = await ownerSchedules(id);
    expect(sched.ok).toBe(true);
    const before = await post(id);
    expect(before!.revision).toBe(1); // Schedule does not bump the revision: only the tab states tell
    const tabsBefore = await tabs(id);
    expect(tabsBefore.some((x) => x.status === "scheduled")).toBe(true);
    for (const text of ["will be scheduled by the owner", "AI words that must never reach a scheduled post"]) {
      const r = await create([{ text, platforms: ["bluesky"], request_id }]);
      expect(r.result!.isError, text).toBe(true);
      expect(r.result!.structuredContent.rejected[0].message).toMatch(/already scheduled or sent in Spectravo, so nothing was changed/);
      expect(r.result!.structuredContent.summary.replayed).toBe(0);
    }
    expect(await post(id)).toEqual(before);
    expect(await tabs(id)).toEqual(tabsBefore);
  });

  it("the same request_id from ANOTHER token makes its own draft (the id is derived per token), and a composer draft can never be named by an AI request", async () => {
    const request_id = randomUUID();
    const a = await create([{ text: "token A's draft", platforms: ["bluesky"], request_id }]);
    const b = await create([{ text: "token B's draft", platforms: ["bluesky"], request_id }], tokenB.token);
    expect(a.result!.structuredContent.cards[0].post_id).not.toBe(b.result!.structuredContent.cards[0].post_id);
    // a composer draft with client_request_id = the AI's raw request_id exists; the AI's request still makes a new post
    const composerId = randomUUID();
    const c = await drafts.saveDraft({ workspaceId: p.workspaceId, userId: p.userId, clientRequestId: composerId, baseRevision: null, main: "the owner's own words", tabs: [] });
    expect(c.ok && c.saved).toBe(true);
    const r = await create([{ text: "AI tries the composer's id", platforms: ["bluesky"], request_id: composerId }]);
    expect(r.result!.isError).toBeFalsy();
    const own = await p.pool.query("select body from posts where workspace_id = $1 and client_request_id = $2", [p.workspaceId, composerId]);
    expect(own.rows).toEqual([{ body: "the owner's own words" }]);
    expect(r.result!.structuredContent.cards[0].post_id).not.toBe((c as any).draft.postId);
  });

  // ---- update / discard: own, untouched ----------------------------------------------------------------------------------------------------------------
  it("T2: update_draft after the owner pressed Schedule (revision unchanged, base_revision = ai_revision) is refused; nothing in the post moves", async () => {
    const made = await create([{ text: "scheduled before the AI tries to change it", platforms: ["bluesky"] }]);
    const id = made.result!.structuredContent.cards[0].post_id as string;
    expect((await ownerSchedules(id)).ok).toBe(true);
    const before = await post(id);
    const tabsBefore = await tabs(id);
    const r = await update({ post_id: id, base_revision: before!.revision, text: "AI rewrites a scheduled post" });
    expect(r.result!.isError).toBe(true);
    expect(reasonOf(r)).toBe("sent");
    expect(r.result!.structuredContent.message).toMatch(/already scheduled or sent in Spectravo, so nothing was changed/);
    expect(await post(id)).toEqual(before);
    expect(await tabs(id)).toEqual(tabsBefore);
    const d = await discard({ post_id: id, base_revision: before!.revision });
    expect(d.result!.isError).toBe(true);
    expect(reasonOf(d)).toBe("sent");
    expect(await post(id)).toEqual(before);
  });

  it("12: after the OWNER saves in the composer (the revision moves) update and discard are refused, with either revision; the owner's words stand", async () => {
    const made = await create([{ text: "ai first draft", platforms: ["bluesky"] }]);
    const id = made.result!.structuredContent.cards[0].post_id as string;
    await ownerEdits(id, "the owner rewrote this");
    const before = await post(id);
    expect(before).toMatchObject({ body: "the owner rewrote this", revision: 2 });
    for (const base of [1, 2]) {
      const r = await update({ post_id: id, base_revision: base, text: "AI overwrites the owner" });
      expect(r.result!.isError, `base ${base}`).toBe(true);
      expect(reasonOf(r)).toBe("touched");
      expect(r.result!.structuredContent.message).toMatch(/The owner has edited this draft in Spectravo since you wrote it/);
    }
    const d = await discard({ post_id: id, base_revision: 2 });
    expect(reasonOf(d)).toBe("touched");
    expect(await post(id)).toEqual(before);
    // and a replayed create of the same request id is refused too
    const request_id = randomUUID();
    const made2 = await create([{ text: "second draft", platforms: ["bluesky"], request_id }]);
    await ownerEdits(made2.result!.structuredContent.cards[0].post_id, "owner edit two");
    const again = await create([{ text: "second draft", platforms: ["bluesky"], request_id }]);
    expect(again.result!.isError).toBe(true);
    expect(again.result!.structuredContent.rejected[0].message).toMatch(/already used for a different draft/);
  });

  it("12 (W2): the owner saves and then puts the SAME words back (the revision moved, the content is the AI's again): the same request_id is still refused, not 'replayed'; update and discard stay refused", async () => {
    const request_id = randomUUID();
    const made = await create([{ text: "words that come back", platforms: ["bluesky"], request_id }]);
    const id = made.result!.structuredContent.cards[0].post_id as string;
    await ownerEdits(id, "something else for a moment");
    await ownerEdits(id, "words that come back");
    const before = await post(id);
    expect(before).toMatchObject({ body: "words that come back", revision: 3 });
    const again = await create([{ text: "words that come back", platforms: ["bluesky"], request_id }]);
    expect(again.result!.isError).toBe(true);
    expect(again.result!.structuredContent.summary.replayed).toBe(0);
    expect(again.result!.structuredContent.rejected[0].message).toMatch(/already used for a different draft/);
    expect(reasonOf(await update({ post_id: id, base_revision: 3, text: "AI rewrites after the owner" }))).toBe("touched");
    expect(await post(id)).toEqual(before);
  });

  it("12 (W13): discard_draft with a revision that is not the draft's is refused as stale and deletes nothing; with the right one it deletes", async () => {
    const made = await create([{ text: "discard needs the revision", platforms: ["bluesky"] }]);
    const id = made.result!.structuredContent.cards[0].post_id as string;
    for (const wrong of [2, 99]) {
      const r = await discard({ post_id: id, base_revision: wrong });
      expect(r.result!.isError, `base ${wrong}`).toBe(true);
      expect(reasonOf(r), `base ${wrong}`).toBe("stale");
    }
    expect(await countPostsOf(id)).toBe(1);
    expect(reasonOf(await discard({ post_id: id, base_revision: 1 }))).toBeUndefined();
    expect(await countPostsOf(id)).toBe(0);
  });

  it("12: a post that was not made through MCP (a composer draft) is refused by update and discard, with the same sentence for a post that does not exist in this workspace", async () => {
    const own = await p.draft("the owner's composer draft");
    const before = await post(own.postId);
    const u = await update({ post_id: own.postId, base_revision: own.revision, text: "AI edits the composer draft" });
    expect(reasonOf(u)).toBe("not_ai");
    expect(reasonOf(await discard({ post_id: own.postId, base_revision: own.revision }))).toBe("not_ai");
    expect(await post(own.postId)).toEqual(before);
    expect(await countPostsOf(own.postId)).toBe(1);
    expect(reasonOf(await update({ post_id: randomUUID(), base_revision: 1, text: "nobody" }))).toBe("gone");
    expect(reasonOf(await update({ post_id: "not-a-uuid", base_revision: 1, text: "nobody" }))).toBe("gone");
  });
  const countPostsOf = async (id: string) => Number((await p.pool.query("select count(*)::int n from posts where id = $1", [id])).rows[0].n);

  it("12: the update replay: a retry whose answer was lost (same base_revision, the draft already says it) is answered 'already saved', writes nothing and keeps the revision", async () => {
    const made = await create([{ text: "before the retry", platforms: ["bluesky"] }]);
    const id = made.result!.structuredContent.cards[0].post_id as string;
    const args = { post_id: id, base_revision: 1, text: "after the change" };
    const first = await update(args);
    expect(first.result!.structuredContent).toMatchObject({ updated: true, replayed: false });
    const mid = await post(id);
    const retry = await update(args);
    expect(retry.result!.isError).toBeFalsy();
    expect(retry.result!.structuredContent).toMatchObject({ updated: false, replayed: true });
    expect(retry.result!.structuredContent.card.revision).toBe(2);
    expect(await post(id)).toEqual(mid);
    // a stale base_revision with DIFFERENT content is not a replay
    const other = await update({ post_id: id, base_revision: 1, text: "something else again" });
    expect(other.result!.isError).toBe(true);
    expect(reasonOf(other)).toBe("stale");
    expect((await post(id))!.body).toBe("after the change");
  });

  it("discard_draft refuses a draft with a publish attempt and every non-draft tab, exactly like discardDraft() does (parity over the hostile states)", async () => {
    const states: Array<{ name: string; apply: (variantId: string) => Promise<void> }> = [
      { name: "untouched (both delete)", apply: async () => {} },
      ...(["scheduled", "publishing", "published", "failed", "cancelled", "missed"] as const).map((st) => ({
        name: `tab ${st}`,
        apply: async (v: string) => void (await p.pool.query("update post_variants set status = $2, scheduled_at = case when $2 = 'scheduled' then now() + interval '1 hour' else scheduled_at end where id = $1", [v, st])),
      })),
      {
        name: "a draft tab that has a publish attempt",
        apply: async (v: string) => void (await p.pool.query("insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, error_code) values ($1, $2, 1, $3, 'failed', 'x')", [p.workspaceId, v, `${v}:1`])),
      },
    ];
    for (const st of states) {
      const pair: string[] = [];
      for (let i = 0; i < 2; i++) {
        const made = await create([{ text: `parity ${st.name} ${i}`, platforms: ["bluesky"] }]);
        const id = made.result!.structuredContent.cards[0].post_id as string;
        const bsky = (await p.pool.query("select id from post_variants where post_id = $1 and connection_id is not null", [id])).rows[0].id as string;
        await st.apply(bsky);
        pair.push(id);
        await quietMinute();
      }
      const composer = await drafts.discardDraft({ workspaceId: p.workspaceId, postId: pair[0], revision: 1 });
      const mcp = await discard({ post_id: pair[1], base_revision: 1 });
      expect(!mcp.result!.isError, `${st.name}: MCP discards exactly when discardDraft() does (composer ok=${composer.ok})`).toBe(composer.ok);
      expect(await countPostsOf(pair[1]), st.name).toBe(composer.ok ? 0 : 1);
    }
  });

  // ---- T3: nothing half-written --------------------------------------------------------------------------------------------------------------------
  it("T3: a crash AFTER the tab rows of a create (before the AI row and the call log) commits nothing: no post, no tabs, no AI row; the call is answered with the fixed 500 sentence; the call log says internal_error", async () => {
    const real = drafts.createTabRows;
    vi.spyOn(drafts, "createTabRows").mockImplementation(async (...a) => {
      await real(...a);
      throw new Error("boom: secret-looking text that must never be shown");
    });
    const request_id = randomUUID();
    const n0 = await countPosts();
    const r = await create([{ text: "this draft must not survive the crash", platforms: ["bluesky"], request_id }]);
    expect(r.status).toBe(500);
    expect(JSON.stringify(r.json)).not.toMatch(/boom|secret-looking/);
    expect(r.json.error.message).toMatch(/Nothing was changed/);
    expect(await countPosts()).toBe(n0);
    expect((await p.pool.query("select count(*)::int n from post_variants where body = 'this draft must not survive the crash'")).rows[0].n).toBe(0);
    expect((await p.pool.query("select count(*)::int n from post_ai_meta where workspace_id = $1 and post_id not in (select id from posts)", [p.workspaceId])).rows[0].n).toBe(0);
    const log = (await p.pool.query("select ok, code, n_created from mcp_calls where token_id = $1 and tool = 'create_drafts' order by at desc limit 1", [tokenA.id])).rows[0];
    expect(log).toEqual({ ok: false, code: "internal_error", n_created: 0 });
    // and the same request id is free again: the retry creates the draft
    vi.restoreAllMocks();
    const retry = await create([{ text: "this draft must not survive the crash", platforms: ["bluesky"], request_id }]);
    expect(retry.result!.structuredContent.summary).toMatchObject({ created: 1, replayed: 0 });
  });

  it("T3: a crash AFTER the guarded UPDATE of an update_draft (the tab rows not written) undoes the revision bump, the body and the AI row's revision", async () => {
    const made = await create([{ text: "stays as it was", platforms: ["bluesky"] }]);
    const id = made.result!.structuredContent.cards[0].post_id as string;
    const before = await post(id);
    const metaBefore = (await p.pool.query("select ai_revision, note from post_ai_meta where post_id = $1", [id])).rows[0];
    vi.spyOn(drafts, "writeTabRows").mockRejectedValue(new Error("boom"));
    const r = await update({ post_id: id, base_revision: 1, text: "half written", note: "half" });
    expect(r.status).toBe(500);
    expect(await post(id)).toEqual(before);
    expect((await p.pool.query("select ai_revision, note from post_ai_meta where post_id = $1", [id])).rows[0]).toEqual(metaBefore);
    expect((await tabs(id)).every((x) => x.body === "stays as it was")).toBe(true);
  });

  // ---- T2 race: update vs Schedule ------------------------------------------------------------------------------------------------------------------
  it("T2 race x20: update_draft against the owner's Schedule: the post is never scheduled with AI text the owner did not see", async () => {
    const outcomes = { scheduledOriginal: 0, aiWonOwnerRefused: 0, aiRefusedAfterSchedule: 0, other: 0 };
    const connected = new Set(["bluesky"] as const);
    for (let i = 0; i < 20; i++) {
      // the AI's draft, made through the real write path (one call, so the per-minute cap is not what this test measures)
      const prepared = prepareCreate([{ text: `original ${i}`, platforms: ["bluesky"] }], connected as never, null);
      if (prepared.kind !== "create" || !prepared.items[0].ok) throw new Error("prepare failed");
      const c = await p.pool.connect();
      let postId: string;
      try {
        await c.query("begin");
        const out = await createDraftsTx(c as PoolClient, { id: tokenA.id, workspaceId: p.workspaceId, userId: p.userId }, [prepared.items[0]]);
        await c.query("commit");
        postId = (out[0] as { postId: string }).postId;
      } finally {
        c.release();
      }
      await quietMinute();
      const [aiRes, ownerRes] = await Promise.all([
        update({ post_id: postId, base_revision: 1, text: `AI words ${i}` }),
        ownerSchedules(postId).then((r) => r, (e) => ({ ok: false, thrown: String(e) }) as any),
      ]);
      const tabsNow = await tabs(postId);
      const scheduled = tabsNow.filter((x) => x.status === "scheduled");
      for (const s of scheduled) expect(s.body, `run ${i}: a scheduled tab holds only what the owner saw`).toBe(`original ${i}`);
      if (scheduled.length > 0) {
        // Schedule won, or it saw the text before the AI's write and the AI was refused afterwards
        expect(aiRes.result!.isError, `run ${i}: the AI write after Schedule is refused`).toBe(true);
        expect((await post(postId))!.body).toBe(`original ${i}`);
        outcomes.scheduledOriginal++;
        outcomes.aiRefusedAfterSchedule++;
      } else {
        // the AI won the row first: moveToScheduled refused (the draft changed since the owner opened it); nothing was scheduled
        expect(aiRes.result!.isError, `run ${i}`).toBeFalsy();
        expect(ownerRes.ok, `run ${i}: Schedule refused when the revision moved`).toBe(false);
        expect(await countJobsFor(postId)).toBe(0);
        outcomes.aiWonOwnerRefused++;
      }
    }
    console.info(`[s297 T2 race x20] schedule won ${outcomes.scheduledOriginal}, AI won ${outcomes.aiWonOwnerRefused}`);
    expect(outcomes.scheduledOriginal + outcomes.aiWonOwnerRefused).toBe(20);
  }, 120_000);
  const countJobsFor = async (postId: string) =>
    Number((await p.pool.query("select count(*)::int n from pgboss.job j join post_variants v on v.id::text = j.data->>'variantId' where v.post_id = $1", [postId])).rows[0].n);

  // ---- T7: the caps are exact -------------------------------------------------------------------------------------------------------------------------
  it("T7: 20 parallel create_drafts of one item at 99 of 100 drafts a day: exactly ONE is saved, the rest are refused as a whole and write no call-log row", async () => {
    const tok = await newToken();
    await p.pool.query("insert into mcp_calls (workspace_id, token_id, tool, ok, code, n_created, at) values ($1, $2, 'create_drafts', true, 'ok', $3, now() - interval '2 hours')", [p.workspaceId, tok.id, MCP_DRAFTS_PER_DAY - 1]);
    const n0 = await countPosts();
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => create([{ text: `race ${i}`, platforms: ["bluesky"] }], tok.token)));
    const saved = results.filter((r) => r.status === 200 && r.result?.structuredContent?.summary?.created === 1);
    expect(saved).toHaveLength(1);
    expect(await countPosts()).toBe(n0 + 1);
    const refused = results.filter((r) => r !== saved[0]);
    expect(refused.every((r) => r.status === 429)).toBe(true);
    // some of them were refused for the day's total (the exact, locked count), the others as busy; the day's total is exactly 100
    const total = Number((await p.pool.query("select coalesce(sum(n_created), 0)::int n from mcp_calls where token_id = $1", [tok.id])).rows[0].n);
    expect(total).toBe(MCP_DRAFTS_PER_DAY);
    const rows = Number((await p.pool.query("select count(*)::int n from mcp_calls where token_id = $1 and tool = 'create_drafts'", [tok.id])).rows[0].n);
    expect(rows).toBe(2); // the seeded row and the one accepted call: a refused call writes nothing
    expect(refused.some((r) => /may make 100 drafts per 24 hours and has 0 left/.test(JSON.stringify(r.json)))).toBe(true);
  });

  it("a call that would pass the daily cap is refused AS A WHOLE (nothing saved) and says how many are left; replays count as items too", async () => {
    const tok = await newToken();
    await p.pool.query("insert into mcp_calls (workspace_id, token_id, tool, ok, code, n_created, at) values ($1, $2, 'create_drafts', true, 'ok', $3, now() - interval '2 hours')", [p.workspaceId, tok.id, MCP_DRAFTS_PER_DAY - 2]);
    const n0 = await countPosts();
    const r = await create([1, 2, 3].map((i) => ({ text: `three ${i}`, platforms: ["bluesky"] })), tok.token);
    expect(r.status).toBe(429);
    expect(r.json.error.message).toMatch(/has 2 left; this call would make 3\. Nothing was saved/);
    expect(await countPosts()).toBe(n0);
    const ok = await create([1, 2].map((i) => ({ text: `two ${i}`, platforms: ["bluesky"] })), tok.token);
    expect(ok.status).toBe(200);
    expect(await countPosts()).toBe(n0 + 2);
  });

  it("nothing in this file queued a job: a draft is not scheduled (the queue is unchanged by every call above, except the owner's own Schedule presses)", async () => {
    // the owner's presses above queued jobs for the posts they scheduled; no AI-made post that is still a draft has a job
    const r = await p.pool.query(
      `select count(*)::int n from pgboss.job j join post_variants v on v.id::text = j.data->>'variantId' join post_ai_meta m on m.post_id = v.post_id where v.status = 'draft' and j.name = $1`,
      [p.queue.PUBLISH_QUEUE],
    );
    expect(r.rows[0].n).toBe(0);
    expect(await countJobs()).toBeGreaterThanOrEqual(0);
  });
});
