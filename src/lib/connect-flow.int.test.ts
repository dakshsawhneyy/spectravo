import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import type { DraftSnapshot } from "@/lib/drafts";

// S-099 (Skeptic S-094 F2): the connect action's own wiring, on a real Postgres + the fake Bluesky.
// connect-return.int.test.ts calls bindPendingTabs by itself; this file goes through connectAndReturn (the whole connect step) and
// through the real Server Action, so deleting the bind, or dropping `next` from a redirect, makes a test here fail.
// Skipped when TEST_DATABASE_URL is not set (CI sets it).
const url = process.env.TEST_DATABASE_URL;

// The action asks for the signed-in user (cookies) and redirects by throwing. Both are replaced; nothing else is.
let signedIn: { userId: string; workspaceId: string } | null = null;
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentUser: async () => signedIn }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));

describe.skipIf(!url)("connect Bluesky: the action, the redirect target and the draft re-binding (Postgres + fake Bluesky)", () => {
  let p: Pipeline;
  let flow: typeof import("@/lib/connect-flow");
  const extra: string[] = [];

  beforeAll(async () => {
    for (const m of ["log", "warn", "info", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {});
    p = await setupPipeline();
    flow = await import("@/lib/connect-flow");
  }, 60_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    signedIn = null;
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
    const ws = (await p.pool.query("insert into workspaces (name) values ('s099 bare') returning id")).rows[0].id as string;
    extra.push(ws);
    const user = (await p.pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [ws, `s099-${randomUUID()}@example.test`])).rows[0].id as string;
    return { workspaceId: ws, userId: user };
  }
  const write = async (w: { workspaceId: string; userId: string }, main: string) => {
    const r = await p.drafts.saveDraft({ workspaceId: w.workspaceId, userId: w.userId, clientRequestId: randomUUID(), baseRevision: null, main, tabs: [] });
    if (!r.ok || !r.saved) throw new Error(`draft not saved: ${JSON.stringify(r)}`);
    return r.draft;
  };
  const reread = async (w: { workspaceId: string }, d: DraftSnapshot) => (await p.drafts.getDraft(w.workspaceId, { postId: d.postId }))!;
  const tab = (d: DraftSnapshot, platform: string) => d.tabs.find((t) => t.platform === platform)!;
  const connections = async (ws: string) => Number((await p.pool.query("select count(*) from connections where workspace_id = $1", [ws])).rows[0].count);
  const good = () => ({ handle: p.fake.handle, appPassword: p.fake.appPassword });
  /** What the action does to the browser: it redirects, which the mock above turns into a throw. */
  const runAction = async (fields: Record<string, string>) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    const { connectBlueskyAction } = await import("@/app/actions");
    try {
      await connectBlueskyAction(form);
    } catch (e) {
      const m = /^REDIRECT (.*)$/.exec((e as Error).message);
      if (m) return m[1];
      throw e;
    }
    throw new Error("the action did not redirect");
  };

  it("(a) wrong app password: goes back to the connect screen with the error AND the return path; nothing is saved or bound", async () => {
    const w = await bareWorkspace();
    const d = await write(w, "typed before connecting");
    const to = await flow.connectAndReturn(w, { handle: p.fake.handle, appPassword: "definitely-not-it", next: `/compose/${d.postId}` });
    expect(to).toBe(`/?c=bad_credentials&next=${encodeURIComponent(`/compose/${d.postId}`)}`);
    expect(await connections(w.workspaceId)).toBe(0);
    expect(tab(await reread(w, d), "bluesky").connected).toBe(false);
  });

  it("(b) empty fields: goes back with the error AND the return path; the fake Bluesky is not even asked", async () => {
    const w = await bareWorkspace();
    const d = await write(w, "typed before connecting");
    const next = `/compose/${d.postId}`;
    expect(await flow.connectAndReturn(w, { handle: "", appPassword: "", next })).toBe(`/?c=empty&next=${encodeURIComponent(next)}`);
    expect(await flow.connectAndReturn(w, { handle: p.fake.handle, appPassword: "   ", next })).toBe(`/?c=empty&next=${encodeURIComponent(next)}`);
    expect(await flow.connectAndReturn(w, { handle: null, appPassword: undefined, next })).toBe(`/?c=empty&next=${encodeURIComponent(next)}`);
    expect(await connections(w.workspaceId)).toBe(0);
  });

  it("(c) success: the draft's Bluesky tab becomes the connected one, text/switches/revision are unchanged, and the target is the draft with ?c=connected", async () => {
    const w = await bareWorkspace();
    const d = await write(w, "typed before I had connected anything");
    expect(tab(d, "bluesky").connected).toBe(false);
    const to = await flow.connectAndReturn(w, { ...good(), next: `/compose/${d.postId}` });
    expect(to).toBe(`/compose/${d.postId}?c=connected`);
    expect(await connections(w.workspaceId)).toBe(1);

    const after = await reread(w, d);
    expect(tab(after, "bluesky").connected).toBe(true); // THE re-binding: remove bindPendingTabs and this fails
    for (const x of ["x", "linkedin", "threads"]) expect(tab(after, x).connected).toBe(false); // nothing to connect yet
    expect(after.revision).toBe(d.revision);
    expect(after.main).toBe(d.main);
    expect(after.tabs.map((t) => [t.platform, t.body, t.linked, t.included])).toEqual(d.tabs.map((t) => [t.platform, t.body, t.linked, t.included]));
    const row = (await p.pool.query("select connection_id, pending_platform from post_variants where id = $1", [tab(d, "bluesky").id])).rows[0];
    expect(row.connection_id).not.toBeNull();
    expect(row.pending_platform).toBeNull();
  });

  it("(d) a bad `next` is dropped: the user lands on the Posts page, and the drafts are STILL bound", async () => {
    for (const bad of ["//evil.example", "https://evil.example/compose", "/compose/../posts", "/posts", null, undefined, 42]) {
      const w = await bareWorkspace();
      const d = await write(w, "typed before connecting");
      expect(await flow.connectAndReturn(w, { ...good(), next: bad })).toBe("/?c=connected");
      expect(tab(await reread(w, d), "bluesky").connected).toBe(true);
    }
  });

  it("(d2) a bad `next` on an error redirect is dropped too (it is never echoed back into the URL)", async () => {
    const w = await bareWorkspace();
    expect(await flow.connectAndReturn(w, { handle: "", appPassword: "", next: "//evil.example" })).toBe("/?c=empty");
  });

  it("(e) no draft yet (a bare /compose return): the target is /compose?c=connected", async () => {
    const w = await bareWorkspace();
    expect(await flow.connectAndReturn(w, { ...good(), next: "/compose" })).toBe("/compose?c=connected");
  });

  it("(f) the real Server Action: success binds the draft and redirects to it; errors keep `next`; no session means no connect", async () => {
    const w = await bareWorkspace();
    const d = await write(w, "through the action");
    const next = `/compose/${d.postId}`;
    signedIn = w;

    expect(await runAction({ handle: "", appPassword: "", next })).toBe(`/?c=empty&next=${encodeURIComponent(next)}`);
    expect(await runAction({ handle: p.fake.handle, appPassword: "nope", next })).toBe(`/?c=bad_credentials&next=${encodeURIComponent(next)}`);
    expect(await connections(w.workspaceId)).toBe(0);

    expect(await runAction({ handle: p.fake.handle, appPassword: p.fake.appPassword, next })).toBe(`${next}?c=connected`);
    expect(tab(await reread(w, d), "bluesky").connected).toBe(true);

    signedIn = null;
    const w2 = await bareWorkspace();
    const d2 = await write(w2, "no session");
    expect(await runAction({ handle: p.fake.handle, appPassword: p.fake.appPassword, next: `/compose/${d2.postId}` })).toBe("/");
    expect(await connections(w2.workspaceId)).toBe(0);
  });

  it("(g) the app password is not kept anywhere in the connection row", async () => {
    const w = await bareWorkspace();
    await flow.connectAndReturn(w, { ...good(), next: null });
    const rows = (await p.pool.query("select * from connections where workspace_id = $1", [w.workspaceId])).rows;
    expect(JSON.stringify(rows)).not.toContain(p.fake.appPassword);
  });
});
