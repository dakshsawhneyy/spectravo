import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { FIELD_MAX_CHARS, discardDraft, getDraft, listDrafts, saveDraft, type DraftSnapshot, type DraftTabInput, type SaveDraftResult } from "@/lib/drafts";

// M4 slice S2 break tests: drafts + autosave on a real Postgres (design section 9, row S2).
// Skipped when TEST_DATABASE_URL is not set (CI sets it).
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("drafts and autosave (Postgres)", () => {
  let p: Pipeline;

  beforeAll(async () => {
    for (const m of ["log", "warn", "info", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {});
    p = await setupPipeline();
  }, 60_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    await p?.cleanup();
  }, 60_000);

  const save = (clientRequestId: string, over: { baseRevision?: number | null; main?: string; tabs?: DraftTabInput[] } = {}) =>
    saveDraft({
      workspaceId: p.workspaceId,
      userId: p.userId,
      clientRequestId,
      baseRevision: over.baseRevision === undefined ? null : over.baseRevision,
      main: over.main ?? "hello world",
      tabs: over.tabs ?? [],
    });
  const draftOf = (r: SaveDraftResult): DraftSnapshot => {
    if (!r.ok || !r.saved) throw new Error(`expected a saved draft, got ${JSON.stringify(r)}`);
    return r.draft;
  };
  const tab = (d: DraftSnapshot, platform: string) => d.tabs.find((t) => t.platform === platform)!;
  const countPosts = async (clientRequestId: string) =>
    Number((await p.pool.query("select count(*)::int n from posts where workspace_id = $1 and client_request_id = $2", [p.workspaceId, clientRequestId])).rows[0].n);
  const dbPost = async (postId: string) => (await p.pool.query("select * from posts where id = $1", [postId])).rows[0] as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const jobCount = async () => Number((await p.pool.query("select count(*)::int n from pgboss.job where name = $1", [p.queue.PUBLISH_QUEUE])).rows[0].n);

  // ---- creating ------------------------------------------------------------------------------------
  describe("the first save", () => {
    it("creates ONE post and one draft tab per platform: Bluesky bound to the connection, the rest pending (copy only)", async () => {
      const id = randomUUID();
      const jobs0 = await jobCount();
      const d = draftOf(await save(id, { main: "Shipped the thing.\r\nSecond line." }));
      expect(d.revision).toBe(1);
      expect(d.main).toBe("Shipped the thing.\nSecond line."); // CRLF stored as LF
      expect(d.tabs.map((t) => t.platform)).toEqual(["bluesky", "x", "linkedin", "threads"]);
      for (const t of d.tabs) {
        expect(t).toMatchObject({ status: "draft", linked: true, included: true, body: d.main, threadPosition: 0 });
      }
      expect(tab(d, "bluesky").connected).toBe(true);
      for (const platform of ["x", "linkedin", "threads"]) expect(tab(d, platform).connected).toBe(false);
      const rows = (await p.pool.query("select connection_id, pending_platform from post_variants where post_id = $1", [d.postId])).rows;
      expect(rows.filter((r) => r.connection_id === p.connectionId && r.pending_platform === null)).toHaveLength(1);
      expect(rows.filter((r) => r.connection_id === null).map((r) => r.pending_platform).sort()).toEqual(["linkedin", "threads", "x"]);
      // a draft is not scheduled: no job was queued for it
      expect(await jobCount()).toBe(jobs0);
    });

    it("keeps the per-tab text the user typed and the 'left out' flag", async () => {
      const id = randomUUID();
      const d = draftOf(
        await save(id, {
          main: "main text",
          tabs: [
            { platform: "x", linked: false, included: true, body: "short x text" },
            { platform: "linkedin", linked: true, included: false },
          ],
        }),
      );
      expect(tab(d, "x")).toMatchObject({ linked: false, body: "short x text", included: true });
      expect(tab(d, "linkedin")).toMatchObject({ linked: true, included: false, body: "main text" });
      expect(tab(d, "bluesky")).toMatchObject({ linked: true, body: "main text" });
    });

    it("EMPTY text = no row: nothing is created (whitespace only too)", async () => {
      const before = Number((await p.pool.query("select count(*)::int n from posts where workspace_id = $1", [p.workspaceId])).rows[0].n);
      for (const main of ["", "   \r\n\t "]) {
        const id = randomUUID();
        const r = await save(id, { main, tabs: [{ platform: "x", linked: false, included: true, body: "  " }] });
        expect(r).toEqual({ ok: true, saved: false, reason: "empty" });
        expect(await countPosts(id)).toBe(0);
      }
      const after = Number((await p.pool.query("select count(*)::int n from posts where workspace_id = $1", [p.workspaceId])).rows[0].n);
      expect(after).toBe(before);
      expect(await getDraft(p.workspaceId, { clientRequestId: randomUUID() })).toBeNull();
    });

    it("text only in a tab (main empty) IS text: it is saved", async () => {
      const id = randomUUID();
      const d = draftOf(await save(id, { main: "", tabs: [{ platform: "x", linked: false, included: true, body: "only here" }] }));
      expect(tab(d, "x").body).toBe("only here");
    });

    it("a draft that already exists and is then cleared stays (clearing is an edit, not a discard)", async () => {
      const id = randomUUID();
      const d1 = draftOf(await save(id, { main: "something" }));
      const d2 = draftOf(await save(id, { baseRevision: 1, main: "" }));
      expect(d2.revision).toBe(2);
      expect(d2.postId).toBe(d1.postId);
      expect(d2.main).toBe("");
    });

    it("a never-saved browser claiming a revision for a draft that does not exist is told so (it was discarded elsewhere)", async () => {
      const r = await save(randomUUID(), { baseRevision: 3, main: "text" });
      expect(r).toMatchObject({ ok: false, code: "not_found" });
    });

    it("the SAME first save sent twice at once creates ONE post and four rows (a retried request cannot make two)", async () => {
      const id = randomUUID();
      const results = await Promise.all([save(id, { main: "double send" }), save(id, { main: "double send" })]);
      for (const r of results) expect(r.ok).toBe(true);
      expect(await countPosts(id)).toBe(1);
      const d = (await getDraft(p.workspaceId, { clientRequestId: id }))!;
      expect(d.tabs).toHaveLength(4);
      expect(d.revision).toBe(1);
    });
  });

  // ---- limits and bad input --------------------------------------------------------------------------
  describe("limits", () => {
    it("OVERSIZE is refused and nothing is written: main, a tab, and on a later save too", async () => {
      const id = randomUUID();
      const big = "a".repeat(FIELD_MAX_CHARS + 1);
      expect(await save(id, { main: big })).toMatchObject({ ok: false, code: "too_long" });
      expect(await save(id, { main: "ok", tabs: [{ platform: "x", linked: false, included: true, body: big }] })).toMatchObject({ ok: false, code: "too_long" });
      expect(await countPosts(id)).toBe(0);
      // exactly at the cap is fine, one more is not (also after the draft exists)
      const d = draftOf(await save(id, { main: "a".repeat(FIELD_MAX_CHARS) }));
      expect(d.main).toHaveLength(FIELD_MAX_CHARS);
      expect(await save(id, { baseRevision: 1, main: big })).toMatchObject({ ok: false, code: "too_long" });
      expect((await dbPost(d.postId)).revision).toBe(1);
      expect((await dbPost(d.postId)).body).toHaveLength(FIELD_MAX_CHARS);
    });

    it("refuses nonsense without touching the database", async () => {
      const id = randomUUID();
      const bad: Array<[string, Parameters<typeof save>[1]]> = [
        ["unknown platform", { tabs: [{ platform: "myspace" as never, linked: true, included: true }] }],
        ["duplicate platform", { tabs: [{ platform: "x", linked: true, included: true }, { platform: "x", linked: true, included: true }] }],
        ["unlinked tab without text", { tabs: [{ platform: "x", linked: false, included: true }] }],
        ["linked tab carrying different text", { tabs: [{ platform: "x", linked: true, included: true, body: "something else" }] }],
        ["NUL character", { main: "bad\u0000text" }],
        ["revision 0", { baseRevision: 0 }],
        ["revision 1.5", { baseRevision: 1.5 }],
      ];
      for (const [name, over] of bad) expect(await save(id, over), name).toMatchObject({ ok: false, code: "invalid" });
      expect(await save("not-a-uuid")).toMatchObject({ ok: false, code: "invalid" });
      expect(await countPosts(id)).toBe(0);
    });
  });

  // ---- two tabs, parallel saves ------------------------------------------------------------------------
  describe("two browser tabs on one draft", () => {
    it("the stale one is REFUSED with the server's copy; nothing is lost; 'Keep mine' works after reloading the revision", async () => {
      const id = randomUUID();
      draftOf(await save(id, { main: "version 1" }));
      // tab A and tab B both opened the draft at revision 1
      const a = await save(id, { baseRevision: 1, main: "version 2 from tab A" });
      expect(draftOf(a).revision).toBe(2);
      const b = await save(id, { baseRevision: 1, main: "version 2 from tab B", tabs: [{ platform: "x", linked: false, included: true, body: "B's own x text" }] });
      expect(b.ok).toBe(false);
      if (b.ok || b.code !== "conflict") throw new Error("expected a conflict");
      expect(b.message).toMatch(/changed somewhere else/);
      expect(b.server.revision).toBe(2);
      expect(b.server.main).toBe("version 2 from tab A"); // B can show "Load that version"
      // nothing of B was written, nothing of A was lost
      const now = (await getDraft(p.workspaceId, { clientRequestId: id }))!;
      expect(now.main).toBe("version 2 from tab A");
      expect(tab(now, "x")).toMatchObject({ linked: true, body: "version 2 from tab A" });
      expect(now.revision).toBe(2);
      // "Keep mine": B re-sends its version on top of the revision the server told it about
      const keep = await save(id, { baseRevision: b.server.revision, main: "version 2 from tab B", tabs: [{ platform: "x", linked: false, included: true, body: "B's own x text" }] });
      expect(draftOf(keep).revision).toBe(3);
      expect(tab(draftOf(keep), "x").body).toBe("B's own x text");
    });

    it("two PARALLEL saves from the same revision: exactly one wins, the revision moves by exactly one", async () => {
      for (let round = 0; round < 5; round++) {
        const id = randomUUID();
        draftOf(await save(id, { main: "start" }));
        const [r1, r2] = await Promise.all([save(id, { baseRevision: 1, main: `left ${round}` }), save(id, { baseRevision: 1, main: `right ${round}` })]);
        const wins = [r1, r2].filter((r) => r.ok);
        const conflicts = [r1, r2].filter((r) => !r.ok && r.code === "conflict");
        expect(wins, `round ${round}`).toHaveLength(1);
        expect(conflicts, `round ${round}`).toHaveLength(1);
        const d = (await getDraft(p.workspaceId, { clientRequestId: id }))!;
        expect(d.revision).toBe(2);
        expect(d.main).toBe(draftOf(wins[0]).main);
        // the loser got the winner's text back, so nothing is lost
        const loser = conflicts[0];
        if (loser.ok || loser.code !== "conflict") throw new Error("unreachable");
        expect(loser.server.main).toBe(d.main);
      }
    });

    it("8 parallel saves from the same revision: one winner, seven conflicts, revision +1", async () => {
      const id = randomUUID();
      draftOf(await save(id, { main: "start" }));
      const results = await Promise.all(Array.from({ length: 8 }, (_, i) => save(id, { baseRevision: 1, main: `racer ${i}` })));
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok && r.code === "conflict")).toHaveLength(7);
      expect((await getDraft(p.workspaceId, { clientRequestId: id }))!.revision).toBe(2);
    });

    it("an identical retry whose answer was lost is success (unchanged), not a false 'changed elsewhere'", async () => {
      const id = randomUUID();
      draftOf(await save(id, { main: "v1" }));
      const first = await save(id, { baseRevision: 1, main: "v2" });
      expect(draftOf(first).revision).toBe(2);
      const retry = await save(id, { baseRevision: 1, main: "v2" }); // browser never saw the answer
      expect(retry).toMatchObject({ ok: true, saved: true, unchanged: true });
      expect(draftOf(retry).revision).toBe(2); // not burned
    });
  });

  // ---- the database dies mid-save --------------------------------------------------------------------
  describe("the database dies mid-save", () => {
    it("the connection is killed after the post row was updated: 'unavailable', NOTHING half-written, and the next save works", async () => {
      const id = randomUUID();
      const d0 = draftOf(await save(id, { main: "before the crash", tabs: [{ platform: "x", linked: false, included: true, body: "x before" }] }));
      // A trigger that kills ITS OWN connection when the X tab is updated to a marker text. The post UPDATE
      // (revision + 1) has already run by then, in the same transaction, so this is the nasty half-way case.
      await p.pool.query(`
        create or replace function m4_test_kill_self() returns trigger language plpgsql as $$
        begin
          if new.body = 'KILL THE CONNECTION' then perform pg_terminate_backend(pg_backend_pid()); perform pg_sleep(2); end if;
          return new;
        end $$`);
      await p.pool.query("create trigger m4_test_kill_self_trg before update on post_variants for each row execute function m4_test_kill_self()");
      try {
        const r = await save(id, {
          baseRevision: 1,
          main: "after the crash",
          tabs: [{ platform: "x", linked: false, included: true, body: "KILL THE CONNECTION" }],
        });
        expect(r).toMatchObject({ ok: false, code: "unavailable" });
        if (!r.ok) expect(r.message).toMatch(/Not saved/);
      } finally {
        await p.pool.query("drop trigger if exists m4_test_kill_self_trg on post_variants");
        await p.pool.query("drop function if exists m4_test_kill_self()");
      }
      // nothing half-written: revision, main and every tab are exactly what they were
      const now = (await getDraft(p.workspaceId, { clientRequestId: id }))!;
      expect(now.revision).toBe(1);
      expect(now.main).toBe("before the crash");
      expect(now.tabs).toEqual(d0.tabs);
      // and the pool is healthy: the retry (what the "Not saved, retrying" badge does) goes through
      const retry = await save(id, { baseRevision: 1, main: "after the crash", tabs: [{ platform: "x", linked: false, included: true, body: "x after" }] });
      expect(draftOf(retry).revision).toBe(2);
      expect(tab(draftOf(retry), "x").body).toBe("x after");
    }, 30_000);

    it("a crash during the FIRST save leaves no post and no half-made tabs", async () => {
      const id = randomUUID();
      await p.pool.query(`
        create or replace function m4_test_kill_self2() returns trigger language plpgsql as $$
        begin
          if new.pending_platform = 'linkedin' then perform pg_terminate_backend(pg_backend_pid()); perform pg_sleep(2); end if;
          return new;
        end $$`);
      await p.pool.query("create trigger m4_test_kill_self2_trg before insert on post_variants for each row execute function m4_test_kill_self2()");
      try {
        expect(await save(id, { main: "first save that dies" })).toMatchObject({ ok: false, code: "unavailable" });
      } finally {
        await p.pool.query("drop trigger if exists m4_test_kill_self2_trg on post_variants");
        await p.pool.query("drop function if exists m4_test_kill_self2()");
      }
      expect(await countPosts(id)).toBe(0);
      const orphan = await p.pool.query(
        "select count(*)::int n from post_variants v where v.workspace_id = $1 and not exists (select 1 from posts p where p.id = v.post_id)",
        [p.workspaceId],
      );
      expect(orphan.rows[0].n).toBe(0);
      expect(draftOf(await save(id, { main: "first save that dies" })).revision).toBe(1);
    }, 30_000);
  });

  // ---- autosave is in place -----------------------------------------------------------------------------
  describe("autosave updates in place (F8)", () => {
    it("100 autosaves: the same variant ids, suggestion and copy rows intact, revision = 101", async () => {
      const id = randomUUID();
      const d0 = draftOf(await save(id, { main: "draft 0" }));
      const ids = d0.tabs.map((t) => t.id).sort();
      expect(ids).toHaveLength(4);
      // a suggestion on X and on Bluesky, and a 'copied' snapshot on X (the tables from the S2 migration)
      const sugg = async (variantId: string, hash: string) =>
        (await p.pool.query(
          `insert into variant_suggestions (workspace_id, post_variant_id, source, producer, base_text, suggested_text, content_hash)
           values ($1, $2, 'rules', 'fit@1', 'a', 'b', $3) returning id`,
          [p.workspaceId, variantId, hash],
        )).rows[0].id as string;
      const s1 = await sugg(tab(d0, "x").id, "h-x");
      const s2 = await sugg(tab(d0, "bluesky").id, "h-bsky");
      const c1 = (await p.pool.query("insert into variant_copies (workspace_id, post_variant_id, text) values ($1, $2, 'copied once') returning id", [p.workspaceId, tab(d0, "x").id])).rows[0].id as string;

      let rev = 1;
      for (let i = 1; i <= 100; i++) {
        const r = await save(id, {
          baseRevision: rev,
          main: `draft ${i}`,
          tabs: [
            { platform: "x", linked: i % 2 === 0, included: i % 3 !== 0, ...(i % 2 === 0 ? {} : { body: `x own ${i}` }) },
            { platform: "linkedin", linked: true, included: true },
          ],
        });
        const d = draftOf(r);
        expect(d.revision).toBe(rev + 1);
        rev = d.revision;
        if (i % 25 === 0) expect(d.tabs.map((t) => t.id).sort(), `after save ${i}`).toEqual(ids);
      }
      const final = (await getDraft(p.workspaceId, { clientRequestId: id }))!;
      expect(final.revision).toBe(101);
      expect(final.tabs.map((t) => t.id).sort()).toEqual(ids);
      // rows that were NOT touched
      const sugRows = (await p.pool.query("select id from variant_suggestions where post_variant_id = any($1) order by id", [ids])).rows.map((r) => r.id).sort();
      expect(sugRows).toEqual([s1, s2].sort());
      const copyRows = (await p.pool.query("select id from variant_copies where post_variant_id = any($1)", [ids])).rows.map((r) => r.id);
      expect(copyRows).toEqual([c1]);
      // the very last state is what was last sent
      expect(final.main).toBe("draft 100");
      expect(tab(final, "x")).toMatchObject({ linked: true, body: "draft 100", included: true }); // i = 100: even => linked; 100 % 3 = 1 => included
      expect(tab(final, "threads")).toMatchObject({ linked: true, body: "draft 100" }); // never mentioned, follows main
    }, 120_000);

    it("editing main moves only LINKED draft tabs; an unlinked tab keeps its own text", async () => {
      const id = randomUUID();
      const d = draftOf(await save(id, { main: "one", tabs: [{ platform: "x", linked: false, included: true, body: "my own x" }] }));
      const d2 = draftOf(await save(id, { baseRevision: d.revision, main: "two", tabs: [{ platform: "x", linked: false, included: true, body: "my own x" }] }));
      expect(tab(d2, "x")).toMatchObject({ linked: false, body: "my own x" });
      expect(tab(d2, "linkedin")).toMatchObject({ linked: true, body: "two" });
      expect(tab(d2, "bluesky").body).toBe("two");
      // linked again = 'Re-link': body follows main from now on
      const d3 = draftOf(await save(id, { baseRevision: d2.revision, main: "three", tabs: [{ platform: "x", linked: true, included: true }] }));
      expect(tab(d3, "x")).toMatchObject({ linked: true, body: "three" });
    });

    it("autosave never writes a tab that is not a draft (here: a cancelled one), but still saves the draft tabs", async () => {
      const id = randomUUID();
      const d = draftOf(await save(id, { main: "one" }));
      // make the Bluesky tab look like a cancelled variant of a scheduled-then-cancelled post
      await p.pool.query("update post_variants set status = 'cancelled' where id = $1", [tab(d, "bluesky").id]);
      const d2 = draftOf(await save(id, { baseRevision: 1, main: "two", tabs: [{ platform: "bluesky", linked: true, included: true }, { platform: "x", linked: true, included: true }] }));
      expect(tab(d2, "bluesky")).toMatchObject({ status: "cancelled", body: "one" });
      expect(tab(d2, "x")).toMatchObject({ status: "draft", body: "two" });
      expect(d2.main).toBe("two");
      // and it is no longer in the drafts list (not ALL tabs are drafts)
      expect((await listDrafts(p.workspaceId)).map((x) => x.postId)).not.toContain(d.postId);
    });
  });

  // ---- thread_position ----------------------------------------------------------------------------------------
  describe("thread_position and the widened unique index", () => {
    it("every row autosave makes is at position 0 (nothing in M4 writes anything else)", async () => {
      const d = draftOf(await save(randomUUID(), { main: "positions" }));
      const rows = (await p.pool.query("select distinct thread_position from post_variants where post_id = $1", [d.postId])).rows;
      expect(rows).toEqual([{ thread_position: 0 }]);
    });

    it("a second row on one connection at position 1 is allowed; a duplicate at the same position is not", async () => {
      const d = draftOf(await save(randomUUID(), { main: "thread" }));
      const insert = (pos: number, conn: string | null, pending: string | null) =>
        p.pool.query(
          `insert into post_variants (workspace_id, post_id, connection_id, pending_platform, body, thread_position) values ($1, $2, $3, $4, 'part', $5)`,
          [p.workspaceId, d.postId, conn, pending, pos],
        );
      await insert(1, p.connectionId, null); // the chained second part on Bluesky
      await insert(2, p.connectionId, null);
      await expect(insert(1, p.connectionId, null)).rejects.toMatchObject({ code: "23505", constraint: "post_variants_post_connection_position_unique" });
      await expect(insert(0, p.connectionId, null)).rejects.toMatchObject({ code: "23505", constraint: "post_variants_post_connection_position_unique" });
      // and for a platform that is not connected yet
      await insert(1, null, "x");
      await expect(insert(1, null, "x")).rejects.toMatchObject({ code: "23505", constraint: "post_variants_post_pending_position_unique" });
    });
  });

  // ---- the list, isolation, discard -------------------------------------------------------------------------------
  describe("list, workspaces, discard", () => {
    it("listDrafts shows drafts, most recently edited first", async () => {
      const a = draftOf(await save(randomUUID(), { main: "list A" }));
      const b = draftOf(await save(randomUUID(), { main: "list B" }));
      await save(a.clientRequestId, { baseRevision: 1, main: "list A edited" }); // A is now the newest
      const list = await listDrafts(p.workspaceId, 200);
      const pos = (postId: string) => list.findIndex((x) => x.postId === postId);
      expect(pos(a.postId)).toBeGreaterThanOrEqual(0);
      expect(pos(a.postId)).toBeLessThan(pos(b.postId));
      expect(list[pos(a.postId)].preview).toBe("list A edited");
    });

    it("another workspace cannot read, overwrite or discard a draft, and may reuse the same draft id", async () => {
      const id = randomUUID();
      const mine = draftOf(await save(id, { main: "mine" }));
      const ws2 = (await p.pool.query("insert into workspaces (name) values ('other') returning id")).rows[0].id as string;
      try {
        const u2 = (await p.pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [ws2, `o-${randomUUID()}@example.test`])).rows[0].id as string;
        expect(await getDraft(ws2, { postId: mine.postId })).toBeNull();
        expect(await getDraft(ws2, { clientRequestId: id })).toBeNull();
        expect(await discardDraft({ workspaceId: ws2, postId: mine.postId })).toMatchObject({ ok: false, code: "not_found" });
        const theirs = await saveDraft({ workspaceId: ws2, userId: u2, clientRequestId: id, baseRevision: null, main: "theirs", tabs: [] });
        expect(draftOf(theirs).postId).not.toBe(mine.postId);
        expect((await getDraft(p.workspaceId, { postId: mine.postId }))!.main).toBe("mine");
        expect((await listDrafts(ws2)).map((x) => x.postId)).toEqual([draftOf(theirs).postId]);
      } finally {
        await p.pool.query("delete from workspaces where id = $1", [ws2]);
      }
    });

    it("discard deletes a pure draft with its tabs, suggestions and copies", async () => {
      const d = draftOf(await save(randomUUID(), { main: "to discard" }));
      await p.pool.query(
        `insert into variant_suggestions (workspace_id, post_variant_id, source, producer, base_text, suggested_text, content_hash) values ($1, $2, 'rules', 'fit@1', 'a', 'b', 'hh')`,
        [p.workspaceId, tab(d, "x").id],
      );
      expect(await discardDraft({ workspaceId: p.workspaceId, postId: d.postId, revision: d.revision })).toEqual({ ok: true });
      expect(await getDraft(p.workspaceId, { postId: d.postId })).toBeNull();
      const left = await p.pool.query(
        "select (select count(*) from post_variants where post_id = $1)::int + (select count(*) from variant_suggestions where post_variant_id = $2)::int n",
        [d.postId, tab(d, "x").id],
      );
      expect(left.rows[0].n).toBe(0);
      expect(await discardDraft({ workspaceId: p.workspaceId, postId: d.postId })).toMatchObject({ ok: false, code: "not_found" });
    });

    it("discard is REFUSED once any tab has a publish attempt, or is not a draft; and when another tab saved newer text", async () => {
      // 1. an attempt exists (even though the tab status was put back to 'draft')
      const d1 = draftOf(await save(randomUUID(), { main: "had an attempt" }));
      await p.pool.query(
        `insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, finished_at, error_code)
         values ($1, $2::uuid, 1, $2::uuid::text || ':1', 'failed', now(), 'x')`,
        [p.workspaceId, tab(d1, "bluesky").id],
      );
      expect(await discardDraft({ workspaceId: p.workspaceId, postId: d1.postId })).toMatchObject({ ok: false, code: "not_discardable" });
      expect(await getDraft(p.workspaceId, { postId: d1.postId })).not.toBeNull();
      // 2. a tab that is scheduled
      const d2 = draftOf(await save(randomUUID(), { main: "scheduled one" }));
      await p.pool.query("update post_variants set status = 'scheduled', scheduled_at = now() + interval '1 day' where id = $1", [tab(d2, "bluesky").id]);
      expect(await discardDraft({ workspaceId: p.workspaceId, postId: d2.postId })).toMatchObject({ ok: false, code: "not_discardable" });
      expect(await getDraft(p.workspaceId, { postId: d2.postId })).not.toBeNull();
      // 3. stale revision
      const d3 = draftOf(await save(randomUUID(), { main: "v1" }));
      await save(d3.clientRequestId, { baseRevision: 1, main: "v2" });
      expect(await discardDraft({ workspaceId: p.workspaceId, postId: d3.postId, revision: 1 })).toMatchObject({ ok: false, code: "conflict" });
      expect((await getDraft(p.workspaceId, { postId: d3.postId }))!.main).toBe("v2");
      expect(await discardDraft({ workspaceId: p.workspaceId, postId: "nope" })).toMatchObject({ ok: false, code: "invalid" });
    });
  });

  // ---- the old one-button paths (F3) and the worker ---------------------------------------------------------------
  describe("old paths and the worker with drafts around", () => {
    it("postNow and schedulePost with the id of an autosaved draft are REFUSED (no silent 'duplicate' no-post); nothing queued, draft untouched", async () => {
      const id = randomUUID();
      const d = draftOf(await save(id, { main: "autosaved text" }));
      const jobs0 = await jobCount();
      const now = await p.postNow({ workspaceId: p.workspaceId, userId: p.userId, connectionId: p.connectionId, clientRequestId: id, text: "autosaved text" });
      expect(now).toMatchObject({ ok: false, code: "is_draft" });
      const later = await p.schedule.schedulePost({
        workspaceId: p.workspaceId, userId: p.userId, connectionId: p.connectionId, clientRequestId: id, text: "autosaved text",
        localDateTime: "2099-12-04T22:00", timeZone: "UTC", now: new Date("2099-12-01T00:00:00Z"),
      });
      expect(later).toMatchObject({ ok: false, code: "is_draft" });
      expect(await jobCount()).toBe(jobs0);
      const after = (await getDraft(p.workspaceId, { postId: d.postId }))!;
      expect(after.tabs.every((t) => t.status === "draft")).toBe(true);
      expect(after.revision).toBe(1);
    });

    it("a real duplicate double-click on the OLD path still answers 'duplicate: true' as before", async () => {
      const id = randomUUID();
      const input = { workspaceId: p.workspaceId, userId: p.userId, connectionId: p.connectionId, clientRequestId: id, text: "old path post" };
      const first = await p.postNow(input);
      const second = await p.postNow(input);
      expect(first).toMatchObject({ ok: true, duplicate: false });
      expect(second).toMatchObject({ ok: true, duplicate: true });
    });

    it("the sweeper, the resolver and the alert dispatcher run fine with drafts and pending tabs in the database, and leave them alone", async () => {
      const d = draftOf(await save(randomUUID(), { main: "left alone by the worker" }));
      await p.sweep.sweepDue(async () => "skipped");
      await p.resolve.resolveUnknownAttempts();
      await p.dispatch.dispatchAlerts(async () => ({ ok: true }) as never);
      const after = (await getDraft(p.workspaceId, { postId: d.postId }))!;
      expect(after.tabs.map((t) => t.status)).toEqual(["draft", "draft", "draft", "draft"]);
      expect(after.revision).toBe(1);
    });
  });
});
