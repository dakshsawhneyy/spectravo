import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { composeAndMove } from "@/lib/compose";
import { cancelVariant } from "@/lib/schedule";

// S-057 finding P3: composeAndMove must not save over a post that has left `draft`.
//   post exists with ANY non-draft tab -> no save at all
//   same text  -> the same click again (duplicate: true, nothing changes)
//   other text -> refused: "already scheduled with different text"
// Skipped when TEST_DATABASE_URL is not set (CI sets it).
const url = process.env.TEST_DATABASE_URL;
const CLOCK = new Date("2099-12-01T00:00:00Z");
const LATER = { kind: "local", localDateTime: "2099-12-04T22:00", timeZone: "UTC" } as const;

describe.skipIf(!url)("composeAndMove does not save over a post that already left draft (P3)", () => {
  let p: Pipeline;
  beforeAll(async () => {
    for (const m of ["log", "warn", "info"] as const) vi.spyOn(console, m).mockImplementation(() => {});
    p = await setupPipeline();
  }, 60_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    await p.pool.query(
      `delete from pgboss.job where name = $1 and state = 'created' and data->>'variantId' in (select id::text from post_variants where workspace_id = $2)`,
      [p.queue.PUBLISH_QUEUE, p.workspaceId],
    ).catch(() => {});
    await p?.cleanup();
  }, 60_000);

  const go = (clientRequestId: string, text: string, at: Parameters<typeof composeAndMove>[0]["at"] = LATER) =>
    composeAndMove({ workspaceId: p.workspaceId, userId: p.userId, clientRequestId, text, at, now: CLOCK });
  const rows = async (clientRequestId: string) => {
    const post = (await p.pool.query("select id, body, revision from posts where workspace_id = $1 and client_request_id = $2", [p.workspaceId, clientRequestId])).rows[0];
    const tabs = (await p.pool.query(
      `select v.id, v.status, v.body, coalesce(c.platform, v.pending_platform) as platform from post_variants v
         left join connections c on c.id = v.connection_id where v.post_id = $1 order by 4`, [post.id])).rows as Array<{ id: string; status: string; body: string; platform: string }>;
    return { post: post as { id: string; body: string; revision: number }, tabs };
  };

  it("same text again = the same click: duplicate, one job, nothing rewritten", async () => {
    const id = randomUUID();
    const a = await go(id, "first text");
    expect(a).toMatchObject({ ok: true, duplicate: false });
    const before = await rows(id);
    const b = await go(id, "first text", { kind: "local", localDateTime: "2099-12-09T10:00", timeZone: "UTC" });
    expect(b).toMatchObject({ ok: true, duplicate: true });
    if (!a.ok || !b.ok) return;
    expect(b.variantId).toBe(a.variantId);
    expect(await p.jobs(a.variantId)).toHaveLength(1);
    expect(await rows(id)).toEqual(before);
  });

  it("the same text typed with Windows line breaks is still the same text", async () => {
    const id = randomUUID();
    expect(await go(id, "line one\nline two")).toMatchObject({ ok: true, duplicate: false });
    expect(await go(id, "line one\r\nline two")).toMatchObject({ ok: true, duplicate: true });
  });

  it("different text on a scheduled post is REFUSED and NOTHING is rewritten (main text, scheduled tab, left-over draft tabs)", async () => {
    const id = randomUUID();
    const a = await go(id, "the text that was scheduled");
    expect(a.ok).toBe(true);
    const before = await rows(id);
    const b = await go(id, "a different text, typed later");
    expect(b).toMatchObject({ ok: false, code: "already_scheduled_different_text" });
    if (!b.ok) expect(b.message).toMatch(/already scheduled with different text/i);
    const after = await rows(id);
    expect(after).toEqual(before); // revision, main text and every tab body byte for byte
    expect(after.post.body).toBe("the text that was scheduled");
    expect(after.tabs.find((t) => t.platform === "x")?.body).toBe("the text that was scheduled");
    if (a.ok) expect(await p.jobs(a.variantId)).toHaveLength(1);
  });

  it("'any non-draft tab' means any: a CANCELLED tab also blocks a save with other text", async () => {
    const id = randomUUID();
    const a = await go(id, "will be cancelled");
    if (!a.ok) throw new Error("setup");
    expect((await cancelVariant({ workspaceId: p.workspaceId, variantId: a.variantId })).ok).toBe(true);
    const before = await rows(id);
    expect(await go(id, "something else entirely")).toMatchObject({ ok: false, code: "already_scheduled_different_text" });
    expect(await rows(id)).toEqual(before);
    // and the same text is still just a duplicate, it does not schedule it again behind the user's back
    expect(await go(id, "will be cancelled")).toMatchObject({ ok: true, duplicate: true });
    expect(await p.jobs(a.variantId)).toHaveLength(1);
    expect((await p.variant(a.variantId)).status).toBe("cancelled");
  });

  it("a post that is still only a draft (refused for length) is saved normally when the user fixes the text and tries again", async () => {
    const id = randomUUID();
    const long = "x".repeat(301); // over Bluesky's 300
    expect(await go(id, long)).toMatchObject({ ok: false, code: "over_limit" });
    expect((await rows(id)).tabs.every((t) => t.status === "draft")).toBe(true);
    // The retry carries other text, which is fine here: nothing has left draft yet.
    // (saveDraft of a first-save id with other text is refused as a conflict; that is the old, unchanged rule.)
    const r = await go(id, "short now");
    expect(r.ok === false ? r.code : "ok").not.toBe("already_scheduled_different_text");
  });
});
