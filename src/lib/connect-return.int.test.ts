import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import type { DraftSnapshot } from "@/lib/drafts";

// S-093: "Connect first, then come back to the draft", the data half of it, on a real Postgres.
// A draft written BEFORE Bluesky was connected has a Bluesky tab that is still "pending" (no connection). After the user connects,
// that tab must become the connected one, or the screen they come back to would still say "Not connected" and Schedule would refuse.
// The update touches nothing else: not the text, not the switches, not the revision, not other workspaces, not tabs that already left draft.
// Skipped when TEST_DATABASE_URL is not set (CI sets it).
const url = process.env.TEST_DATABASE_URL;

type Tabs = Array<{ platform: "bluesky" | "x" | "linkedin" | "threads"; linked: boolean; included: boolean; body?: string }>;

describe.skipIf(!url)("connect Bluesky after writing a draft (Postgres + fake Bluesky)", () => {
  let p: Pipeline;
  const extra: string[] = [];

  beforeAll(async () => {
    for (const m of ["log", "warn", "info", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {});
    p = await setupPipeline();
  }, 60_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    await p.pool
      .query(
        `delete from pgboss.job where name = $1 and state = 'created' and data->>'variantId' in (select id::text from post_variants where workspace_id = any($2::uuid[]))`,
        [p.queue.PUBLISH_QUEUE, extra],
      )
      .catch(() => {});
    for (const id of extra) await p.pool.query("delete from workspaces where id = $1", [id]);
    await p?.cleanup();
  }, 60_000);

  /** A workspace with NO accounts connected yet: every tab of its drafts is pending. */
  async function bareWorkspace() {
    const ws = (await p.pool.query("insert into workspaces (name) values ('s093 bare') returning id")).rows[0].id as string;
    extra.push(ws);
    const user = (await p.pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [ws, `s093-${randomUUID()}@example.test`])).rows[0].id as string;
    return { workspaceId: ws, userId: user };
  }
  const login = async () => {
    const r = await (await import("@/providers")).getProvider("bluesky")!.validate({ identifier: p.fake.handle, secret: p.fake.appPassword });
    if (!r.ok) throw new Error("fake login failed");
    return r.credentials;
  };
  const connect = async (w: { workspaceId: string; userId: string }) => {
    const id = await p.conns.saveConnection({ workspaceId: w.workspaceId, userId: w.userId, platform: "bluesky", credentials: await login() });
    return id;
  };
  const write = async (w: { workspaceId: string; userId: string }, main: string, tabs: Tabs = []) => {
    const r = await p.drafts.saveDraft({ workspaceId: w.workspaceId, userId: w.userId, clientRequestId: randomUUID(), baseRevision: null, main, tabs });
    if (!r.ok || !r.saved) throw new Error(`draft not saved: ${JSON.stringify(r)}`);
    return r.draft;
  };
  const reread = async (w: { workspaceId: string }, d: DraftSnapshot) => (await p.drafts.getDraft(w.workspaceId, { postId: d.postId }))!;
  const tab = (d: DraftSnapshot, platform: string) => d.tabs.find((t) => t.platform === platform)!;
  const shape = (d: DraftSnapshot) => JSON.stringify(d.tabs.map((t) => ({ p: t.platform, b: t.body, l: t.linked, i: t.included, s: t.status })));

  it("before connecting: no tab is connected and Post now has nothing to send", async () => {
    const w = await bareWorkspace();
    const d = await write(w, "written before connecting");
    expect(d.tabs.every((t) => t.connected === false)).toBe(true);
    const r = await p.mts.moveToScheduled({ workspaceId: w.workspaceId, scope: { kind: "post", postId: d.postId }, at: { kind: "now" }, seen: p.seenOfDraft(d) });
    expect(r.ok).toBe(false);
  });

  it("connect + bind: Bluesky becomes the connected tab; text, switches, own text and revision are exactly as they were", async () => {
    const w = await bareWorkspace();
    const d = await write(w, "main text", [
      { platform: "x", linked: false, included: true, body: "own x text" },
      { platform: "linkedin", linked: true, included: false },
    ]);
    const before = shape(d);
    const id = await connect(w);
    expect(await p.conns.bindPendingTabs(w.workspaceId, "bluesky", id)).toBe(1);

    const after = await reread(w, d);
    expect(tab(after, "bluesky").connected).toBe(true);
    for (const x of ["x", "linkedin", "threads"]) expect(tab(after, x).connected).toBe(false); // still copy only: nothing to connect yet
    expect(shape(after)).toBe(before);
    expect(after.revision).toBe(d.revision);
    expect(after.main).toBe(d.main);
    const row = (await p.pool.query("select connection_id, pending_platform from post_variants where id = $1", [tab(d, "bluesky").id])).rows[0];
    expect(row).toEqual({ connection_id: id, pending_platform: null });
  });

  it("the round trip ends in a real send: connect, come back, Post now sends Bluesky with the text as written; the rest stay drafts", async () => {
    const w = await bareWorkspace();
    const d = await write(w, "typed before I had connected anything");
    const id = await connect(w);
    await p.conns.bindPendingTabs(w.workspaceId, "bluesky", id);
    const back = await reread(w, d); // what the draft page loads after the redirect
    const r = await p.mts.moveToScheduled({ workspaceId: w.workspaceId, scope: { kind: "post", postId: d.postId }, at: { kind: "now" }, seen: p.seenOfDraft(back) });
    expect(r).toMatchObject({ ok: true });
    const done = await reread(w, d);
    expect(tab(done, "bluesky").status).not.toBe("draft");
    expect(tab(done, "bluesky").body).toBe("typed before I had connected anything");
    for (const x of ["x", "linkedin", "threads"]) expect(tab(done, x).status).toBe("draft"); // never sent
  });

  it("safe to run again: the second call binds nothing", async () => {
    const w = await bareWorkspace();
    await write(w, "again");
    const id = await connect(w);
    expect(await p.conns.bindPendingTabs(w.workspaceId, "bluesky", id)).toBe(1);
    expect(await p.conns.bindPendingTabs(w.workspaceId, "bluesky", id)).toBe(0);
  });

  it("only this workspace: another workspace's pending drafts are not touched", async () => {
    const a = await bareWorkspace();
    const b = await bareWorkspace();
    const da = await write(a, "a's draft");
    const db = await write(b, "b's draft");
    const id = await connect(a);
    await p.conns.bindPendingTabs(a.workspaceId, "bluesky", id);
    expect(tab(await reread(a, da), "bluesky").connected).toBe(true);
    expect(tab(await reread(b, db), "bluesky").connected).toBe(false);
  });

  it("only the platform that was connected: X, LinkedIn and Threads stay pending when Bluesky is bound", async () => {
    const w = await bareWorkspace();
    const d = await write(w, "x stays");
    const id = await connect(w);
    await p.conns.bindPendingTabs(w.workspaceId, "bluesky", id);
    const rows = (await p.pool.query("select pending_platform from post_variants where post_id = $1 and connection_id is null order by pending_platform", [d.postId])).rows;
    expect(rows.map((r) => r.pending_platform)).toEqual(["linkedin", "threads", "x"]);
  });

  it("a tab that already left draft is never rebound: the database refuses a pending tab that is not a draft, and the update only looks at drafts", async () => {
    const w = await bareWorkspace();
    const d = await write(w, "pending tabs cannot leave draft");
    const vid = tab(d, "bluesky").id;
    // the schema's own rule: a tab with no connection cannot be scheduled, cancelled or sent, so there is no history to rebind
    const changed = await p.pool.query("update post_variants set status = 'cancelled' where id = $1", [vid]).then(() => true, () => false);
    expect(changed).toBe(false);
    const id = await connect(w);
    expect(await p.conns.bindPendingTabs(w.workspaceId, "bluesky", id)).toBe(1); // only the draft was there to bind
    const row = (await p.pool.query("select status from post_variants where id = $1", [vid])).rows[0];
    expect(row.status).toBe("draft");
  });
});
