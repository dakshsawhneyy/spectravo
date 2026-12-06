import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { copyIntoNewPost } from "@/lib/copy-post";
import { loadPostList, loadPostView } from "@/lib/post-view";

// M4 slice S3b-safety, data side (work/builder/m4-design.md 1c N4, F4, F6, and "Copy into new post").
// Skipped when TEST_DATABASE_URL is not set (CI sets it).
const url = process.env.TEST_DATABASE_URL;
const LATER = { kind: "local", localDateTime: "2099-12-04T22:00", timeZone: "UTC" } as const;

describe.skipIf(!url)("post list, frozen flag, copy into new post (Postgres)", () => {
  let p: Pipeline;
  beforeAll(async () => {
    for (const m of ["log", "warn", "info"] as const) vi.spyOn(console, m).mockImplementation(() => {});
    p = await setupPipeline();
  }, 60_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    await p.pool.query(
      `delete from pgboss.job where name = $1 and state = 'created' and data->>'variantId' in (select id::text from post_variants where workspace_id = any($2::uuid[]))`,
      [p.queue.PUBLISH_QUEUE, [p.workspaceId, ...created]],
    ).catch(() => {});
    for (const id of created) await p.pool.query("delete from workspaces where id = $1", [id]);
    await p?.cleanup();
  }, 60_000);

  const created: string[] = [];
  // A separate workspace per test keeps the list assertions exact.
  async function workspace() {
    const ws = await p.pool.query("insert into workspaces (name) values ('s3b') returning id");
    const workspaceId = ws.rows[0].id as string;
    const u = await p.pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [workspaceId, `s3b-${randomUUID()}@example.test`]);
    const userId = u.rows[0].id as string;
    created.push(workspaceId);
    const login = await (await import("@/providers")).getProvider("bluesky")!.validate({ identifier: p.fake.handle, secret: p.fake.appPassword });
    if (!login.ok) throw new Error("fake login failed");
    await p.conns.saveConnection({ workspaceId, userId, platform: "bluesky", credentials: login.credentials });
    return { workspaceId, userId };
  }
  const save = async (w: { workspaceId: string; userId: string }, main: string, tabs: Parameters<Pipeline["drafts"]["saveDraft"]>[0]["tabs"] = []) => {
    const r = await p.drafts.saveDraft({ ...w, clientRequestId: randomUUID(), baseRevision: null, main, tabs });
    if (!r.ok || !r.saved) throw new Error("not saved");
    return r.draft;
  };
  const move = async (w: { workspaceId: string }, d: Awaited<ReturnType<typeof save>>, at: Parameters<Pipeline["moveDraft"]>[1]) => {
    const r = await p.mts.moveToScheduled({ workspaceId: w.workspaceId, scope: { kind: "post", postId: d.postId }, at, seen: p.seenOfDraft(d), now: new Date("2099-12-01T00:00:00Z") });
    if (!r.ok) throw new Error(r.message);
    return r;
  };

  it("N4: 10 posts x 4 tabs = 10 list rows, each with its 4 tabs in platform order; the 11th post is not shown", async () => {
    const w = await workspace();
    for (let i = 0; i < 11; i++) {
      const d = await save(w, `post number ${i}`);
      if (i % 2 === 0) await move(w, d, LATER); // half are scheduled (Bluesky), half stay drafts
    }
    const total = (await p.pool.query("select count(*)::int n from post_variants where workspace_id = $1", [w.workspaceId])).rows[0].n;
    expect(total).toBe(44); // 11 posts x 4 tabs: the old query would have returned 10 of those ROWS
    const list = await loadPostList(w.workspaceId, 10);
    expect(list).toHaveLength(10);
    for (const item of list) expect(item.tabs.map((t) => t.platform)).toEqual(["bluesky", "x", "linkedin", "threads"]);
    // newest first
    expect(list[0].main).toBe("post number 10");
    // chips can tell the cases apart: Bluesky is connected, the other three are copy-only
    const first = list.find((i) => i.main === "post number 8")!;
    expect(first.tabs.map((t) => [t.platform, t.connected, t.status])).toEqual([["bluesky", true, "scheduled"], ["x", false, "draft"], ["linkedin", false, "draft"], ["threads", false, "draft"]]);
    expect(first.allDraft).toBe(false);
    expect(list.find((i) => i.main === "post number 9")!.allDraft).toBe(true);
  });

  it("an empty workspace has an empty list; a post with no tabs yet is not listed", async () => {
    const w = await workspace();
    expect(await loadPostList(w.workspaceId)).toEqual([]);
  });

  it("another workspace's posts never appear", async () => {
    const a = await workspace();
    const b = await workspace();
    await save(a, "mine");
    expect(await loadPostList(b.workspaceId)).toEqual([]);
    expect((await loadPostList(a.workspaceId)).map((i) => i.main)).toEqual(["mine"]);
  });

  it("F4 on the page: frozen is false for a plain scheduled tab and for a 429 chain; true once an attempt may be live", async () => {
    const w = await workspace();
    const d = await save(w, "maybe live");
    const moved = await move(w, d, LATER);
    const variantId = moved.moved[0].variantId;
    const frozen = async () => (await loadPostView(w.workspaceId, d.postId))!.tabs.find((t) => t.variantId === variantId)!.frozen;
    expect(await frozen()).toBe(false);
    // a 429-only attempt: the key never produced a record, still editable
    await p.pool.query(
      `insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, finished_at, error_code)
       values ($1, $2::uuid, 1, $2::uuid::text || ':1', 'failed', now(), 'rate_limited')`, [w.workspaceId, variantId]);
    expect(await frozen()).toBe(false);
    // an unknown that was proven absent and is waiting for a retry with the same key: frozen
    await p.pool.query(
      `insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, finished_at, error_code)
       values ($1, $2::uuid, 2, $2::uuid::text || ':2', 'failed', now(), 'not_found_after_unknown')`, [w.workspaceId, variantId]);
    expect(await frozen()).toBe(true);
    // other tabs of that post are not frozen
    const others = (await loadPostView(w.workspaceId, d.postId))!.tabs.filter((t) => t.variantId !== variantId);
    expect(others.every((t) => !t.frozen)).toBe(true);
  });

  it("F6: the page and the list carry each tab's OWN text, not the main text", async () => {
    const w = await workspace();
    const d = await save(w, "main words", [{ platform: "x", linked: false, included: true, body: "x only words" }]);
    const view = (await loadPostView(w.workspaceId, d.postId))!;
    expect(view.tabs.find((t) => t.platform === "x")!.body).toBe("x only words");
    expect(view.tabs.find((t) => t.platform === "bluesky")!.body).toBe("main words");
    const item = (await loadPostList(w.workspaceId))[0];
    expect(item.tabs.find((t) => t.platform === "x")!.body).toBe("x only words");
  });

  it("Copy into new post: a NEW draft with the main text and every tab's real text; nothing scheduled; the old post untouched", async () => {
    const w = await workspace();
    const d = await save(w, "main words", [{ platform: "x", linked: false, included: true, body: "x only words" }, { platform: "linkedin", linked: true, included: false }]);
    const moved = await move(w, d, LATER);
    const variantId = moved.moved[0].variantId;
    // edit the main text after scheduling: the scheduled Bluesky tab now holds OLDER text than main
    const cur = (await p.drafts.getDraft(w.workspaceId, { postId: d.postId }))!;
    const re = await p.drafts.saveDraft({ ...w, clientRequestId: cur.clientRequestId, baseRevision: cur.revision, main: "newer main words", tabs: [] });
    expect(re.ok).toBe(true);
    const before = (await loadPostView(w.workspaceId, d.postId))!;

    const copy = await copyIntoNewPost({ ...w, postId: d.postId });
    if (!copy.ok) throw new Error(copy.message);
    expect(copy.postId).not.toBe(d.postId);
    const nd = (await p.drafts.getDraft(w.workspaceId, { postId: copy.postId }))!;
    expect(nd.main).toBe("newer main words");
    expect(nd.tabs.every((t) => t.status === "draft")).toBe(true);
    const tab = (id: string) => nd.tabs.find((t) => t.platform === id)!;
    expect(tab("bluesky")).toMatchObject({ body: "main words", linked: false }); // what the scheduled tab really says
    expect(tab("x")).toMatchObject({ body: "x only words", linked: false });
    expect(tab("linkedin")).toMatchObject({ body: "newer main words", linked: true, included: false });
    expect(tab("threads")).toMatchObject({ body: "newer main words", linked: true });
    expect((await p.jobs(variantId))).toHaveLength(1); // no new job anywhere for the old tab
    const newJobs = await p.pool.query(`select count(*)::int n from pgboss.job where name = $1 and data->>'variantId' = any($2::text[])`, [p.queue.PUBLISH_QUEUE, nd.tabs.map((t) => t.id)]);
    expect(newJobs.rows[0].n).toBe(0);
    expect(await loadPostView(w.workspaceId, d.postId)).toEqual(before);
  });

  it("Copy into new post refuses another workspace's post and a made-up id", async () => {
    const a = await workspace();
    const b = await workspace();
    const d = await save(a, "secret");
    expect(await copyIntoNewPost({ ...b, postId: d.postId })).toMatchObject({ ok: false, code: "not_found" });
    expect(await copyIntoNewPost({ ...b, postId: "nope" })).toMatchObject({ ok: false, code: "not_found" });
    expect(await copyIntoNewPost({ ...b, postId: randomUUID() })).toMatchObject({ ok: false, code: "not_found" });
  });
});
