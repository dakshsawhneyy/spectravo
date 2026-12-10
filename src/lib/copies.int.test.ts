import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { COPY_CAP, recordCopy } from "@/lib/copies";
import { discardDraft } from "@/lib/drafts";

// S-130 D: the "copied" log on a real Postgres (m4-design 7b "Final text"). Skipped when TEST_DATABASE_URL is not set (CI sets it).
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("copied log (Postgres)", () => {
  let p: Pipeline;
  beforeAll(async () => {
    for (const m of ["log", "warn", "info", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {});
    p = await setupPipeline();
  }, 60_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    await p?.cleanup();
  }, 60_000);

  const rows = async (postId: string, platform = "x") =>
    (
      await p.pool.query(
        `select c.* from variant_copies c join post_variants v on v.workspace_id = c.workspace_id and v.id = c.post_variant_id
          where v.post_id = $1 and v.pending_platform = $2 order by c.copied_at, c.id`,
        [postId, platform],
      )
    ).rows as Array<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const rec = (postId: string, text: string, platform = "x", workspaceId = p.workspaceId) => recordCopy({ workspaceId, postId, platform, text });

  it("copying the text of a platform that cannot be sent to writes ONE row: the text exactly as copied, a time, nothing else", async () => {
    const d = await p.draft("hello copy");
    expect(await rec(d.postId, "hello copy")).toEqual({ ok: true, recorded: true });
    const r = await rows(d.postId);
    expect(r).toHaveLength(1);
    expect(r[0].text).toBe("hello copy");
    expect(r[0].copied_at).toBeInstanceOf(Date);
    const cols = (await p.pool.query("select column_name from information_schema.columns where table_name = 'variant_copies' order by column_name")).rows.map((x) => x.column_name);
    expect(cols).toEqual(["copied_at", "id", "post_variant_id", "text", "workspace_id"]); // no user, no device, no address
  });

  it("the text is kept exactly (line breaks, trailing space, emoji, CJK): it says what was copied, not a tidied version", async () => {
    const d = await p.draft("x");
    const t = "line one \r\nline two 😀 日本語  ";
    await rec(d.postId, t);
    expect((await rows(d.postId))[0].text).toBe(t);
  });

  it("the same text copied again in a row is NOT a new row; a different text is; going back to the first text is (the log says what was copied, not how many presses)", async () => {
    const d = await p.draft("a");
    expect(await rec(d.postId, "first")).toMatchObject({ recorded: true });
    expect(await rec(d.postId, "first")).toEqual({ ok: true, recorded: false });
    expect(await rec(d.postId, "second")).toMatchObject({ recorded: true });
    expect(await rec(d.postId, "first")).toMatchObject({ recorded: true });
    expect((await rows(d.postId)).map((r) => r.text)).toEqual(["first", "second", "first"]);
  });

  it("two presses at the same moment: ONE row", async () => {
    const d = await p.draft("a");
    const [a, b] = await Promise.all([rec(d.postId, "same"), rec(d.postId, "same")]);
    expect(a.ok && b.ok).toBe(true);
    expect(await rows(d.postId)).toHaveLength(1);
  });

  it(`at most ${COPY_CAP} rows per tab: the oldest go first, the newest stays (also when 30 presses come at once)`, async () => {
    const d = await p.draft("a");
    for (let i = 0; i < COPY_CAP + 5; i++) await rec(d.postId, `copy ${i}`);
    let r = await rows(d.postId);
    expect(r).toHaveLength(COPY_CAP);
    expect(r[0].text).toBe("copy 5");
    expect(r[COPY_CAP - 1].text).toBe(`copy ${COPY_CAP + 4}`);
    await Promise.all(Array.from({ length: 30 }, (_, i) => rec(d.postId, `burst ${i}`)));
    r = await rows(d.postId);
    expect(r.length).toBeLessThanOrEqual(COPY_CAP);
    expect(r.length).toBeGreaterThan(0);
  });

  it("a tab Spectravo CAN send to (an account is bound), or one that already left, is not logged: nothing written", async () => {
    const d = await p.draft("hello bluesky");
    expect(await rec(d.postId, "hello bluesky", "bluesky")).toMatchObject({ ok: false, code: "not_copy_only" });
    const bsky = await p.pool.query("select id from post_variants where post_id = $1 and connection_id is not null", [d.postId]);
    expect(Number((await p.pool.query("select count(*)::int n from variant_copies where post_variant_id = $1", [bsky.rows[0].id])).rows[0].n)).toBe(0);
  });

  it("a copy-only tab can only ever be a draft (the database refuses anything else), which is why recordCopy's 'status is draft' check is a second lock, not the only one", async () => {
    const d = await p.draft("x");
    await expect(
      p.pool.query("update post_variants set status = 'scheduled', scheduled_at = now() where post_id = $1 and pending_platform = 'x'", [d.postId]),
    ).rejects.toThrow(/post_variants_pending_only_draft|violates check constraint/);
  });

  it("only this workspace: another workspace cannot log a copy on my draft", async () => {
    const d = await p.draft("mine");
    const ws2 = (await p.pool.query("insert into workspaces (name) values ('other') returning id")).rows[0].id as string;
    try {
      expect(await rec(d.postId, "stolen", "x", ws2)).toMatchObject({ ok: false, code: "not_found" });
      expect(await rows(d.postId)).toHaveLength(0);
    } finally {
      await p.pool.query("delete from workspaces where id = $1", [ws2]);
    }
  });

  it("bad input is refused and nothing is written: not a post id, an unknown platform, empty or blank text, a text over 20,000 characters, a text that is not text", async () => {
    const d = await p.draft("a");
    expect(await rec("not-a-uuid", "t")).toMatchObject({ ok: false, code: "invalid" });
    expect(await rec(d.postId, "t", "myspace")).toMatchObject({ ok: false, code: "invalid" });
    expect(await rec(d.postId, "")).toMatchObject({ ok: false, code: "invalid" });
    expect(await rec(d.postId, "   \n ")).toMatchObject({ ok: false, code: "invalid" });
    expect(await rec(d.postId, "a".repeat(20_001))).toMatchObject({ ok: false, code: "invalid" });
    expect(await recordCopy({ workspaceId: p.workspaceId, postId: d.postId, platform: "x", text: 42 as unknown as string })).toMatchObject({ ok: false, code: "invalid" });
    expect(await rec(randomUUID(), "t")).toMatchObject({ ok: false, code: "not_found" });
    expect(await rows(d.postId)).toHaveLength(0);
  });

  it("deleted with the post (discard): nothing is left behind", async () => {
    const d = await p.draft("bye");
    await rec(d.postId, "bye");
    expect(await rows(d.postId)).toHaveLength(1);
    expect(await discardDraft({ workspaceId: p.workspaceId, postId: d.postId })).toEqual({ ok: true });
    expect(Number((await p.pool.query("select count(*)::int n from variant_copies c where c.workspace_id = $1 and c.text = 'bye'", [p.workspaceId])).rows[0].n)).toBe(0);
  });
});
