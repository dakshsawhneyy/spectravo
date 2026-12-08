import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { loadPostView, leftoverChips, scheduleSetOf } from "@/lib/post-view";
import { switchToSameEverywhere, textModeOf } from "@/lib/text-mode";
import type { DraftSnapshot, DraftTabInput } from "@/lib/drafts";
import type { MoveResult } from "@/lib/move-to-scheduled";

// M4 slice S3a break tests (work/builder/m4-design.md section 9, row S3a): moveToScheduled, the data rules
// of tabs (linked / included), and the Same everywhere / Fit each switch, on a real Postgres.
// Skipped when TEST_DATABASE_URL is not set (CI sets it).
const url = process.env.TEST_DATABASE_URL;

type W = { workspaceId: string; userId: string; conn: Record<string, string> };
const NOW = { kind: "now" } as const;
const LATER = { kind: "local", localDateTime: "2099-12-04T22:00", timeZone: "UTC" } as const;
const CLOCK = new Date("2099-12-01T00:00:00Z");

describe.skipIf(!url)("moveToScheduled and the tab rules (Postgres + fake Bluesky)", () => {
  let p: Pipeline;
  let main: W; // Bluesky only (X, LinkedIn, Threads tabs are copy-only)
  const extra: string[] = [];

  beforeAll(async () => {
    for (const m of ["log", "warn", "info", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {});
    p = await setupPipeline();
    main = { workspaceId: p.workspaceId, userId: p.userId, conn: { bluesky: p.connectionId } };
  }, 60_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    // Leave no queued jobs behind: they would only make other test files' real-queue test wait behind a backlog.
    await p.pool.query(
      `delete from pgboss.job where name = $1 and state = 'created'
          and data->>'variantId' in (select id::text from post_variants where workspace_id = any($2::uuid[]))`,
      [p.queue.PUBLISH_QUEUE, [main.workspaceId, ...extra]],
    ).catch(() => {});
    for (const id of extra) await p.pool.query("delete from workspaces where id = $1", [id]);
    await p?.cleanup();
  }, 60_000);

  // ---- helpers ---------------------------------------------------------------------------------
  /** A second workspace with its own accounts (so tests can have X CONNECTED without touching the main one). */
  async function newWorkspace(platforms: Array<"bluesky" | "x"> = ["bluesky", "x"]): Promise<W> {
    const ws = await p.pool.query("insert into workspaces (name) values ('s3a extra') returning id");
    const workspaceId = ws.rows[0].id as string;
    extra.push(workspaceId);
    const u = await p.pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [workspaceId, `s3a-${randomUUID()}@example.test`]);
    const userId = u.rows[0].id as string;
    const conn: Record<string, string> = {};
    if (platforms.includes("bluesky")) {
      const login = await (await import("@/providers")).getProvider("bluesky")!.validate({ identifier: p.fake.handle, secret: p.fake.appPassword });
      if (!login.ok) throw new Error("fake login failed");
      conn.bluesky = await p.conns.saveConnection({ workspaceId, userId, platform: "bluesky", credentials: login.credentials });
    }
    if (platforms.includes("x")) {
      conn.x = await p.conns.saveConnection({
        workspaceId, userId, platform: "x",
        credentials: { accessToken: "x-access", refreshToken: "x-refresh", accountId: `x-${randomUUID()}`, accountLabel: "xuser" },
      });
    }
    return { workspaceId, userId, conn };
  }
  const save = async (w: W, text: string, tabs: DraftTabInput[] = []): Promise<DraftSnapshot> => {
    const r = await p.drafts.saveDraft({ workspaceId: w.workspaceId, userId: w.userId, clientRequestId: randomUUID(), baseRevision: null, main: text, tabs });
    if (!r.ok || !r.saved) throw new Error(`draft not saved: ${JSON.stringify(r)}`);
    return r.draft;
  };
  const resave = async (w: W, d: DraftSnapshot, text: string, tabs: DraftTabInput[] = []): Promise<DraftSnapshot> => {
    const r = await p.drafts.saveDraft({ workspaceId: w.workspaceId, userId: w.userId, clientRequestId: d.clientRequestId, baseRevision: d.revision, main: text, tabs });
    if (!r.ok || !r.saved) throw new Error(`draft not re-saved: ${JSON.stringify(r)}`);
    return r.draft;
  };
  const read = async (w: W, postId: string) => (await p.drafts.getDraft(w.workspaceId, { postId }))!;
  const seenOf = (d: DraftSnapshot) => p.seenOfDraft(d);
  type MoveOver = { seen?: ReturnType<typeof seenOf>; now?: Date; testHooks?: Parameters<typeof p.mts.moveToScheduled>[0]["testHooks"] };
  const move = async (w: W, postId: string, at: typeof NOW | typeof LATER, over: MoveOver = {}): Promise<MoveResult> =>
    p.mts.moveToScheduled({
      workspaceId: w.workspaceId, scope: { kind: "post", postId }, at: at as never,
      seen: over.seen ?? seenOf(await read(w, postId)), now: over.now ?? (at.kind === "local" ? CLOCK : undefined), testHooks: over.testHooks,
    });
  const tabOf = (d: DraftSnapshot, platform: string) => d.tabs.find((t) => t.platform === platform)!;
  const statuses = async (w: W, postId: string) => {
    const d = await read(w, postId);
    return Object.fromEntries(d.tabs.map((t) => [t.platform, t.status]));
  };
  const jobsFor = async (variantId: string) => (await p.jobs(variantId)).length;
  const jobsTotal = async () => Number((await p.pool.query("select count(*)::int n from pgboss.job where name = $1", [p.queue.PUBLISH_QUEUE])).rows[0].n);
  const failure = (r: MoveResult) => {
    if (r.ok) throw new Error(`expected a refusal, got ${JSON.stringify(r)}`);
    return r;
  };

  // ---- the rules of tabs: edit one platform never changes another ---------------------------------
  describe("tabs: linked / included (server side of 'editing one platform never changes another')", () => {
    it("editing the X tab gives it its own text and unlinks it; no other tab changes; only a MAIN edit moves the linked drafts", async () => {
      const d1 = await save(main, "main v1");
      const d2 = await resave(main, d1, "main v1", [{ platform: "x", linked: false, included: true, body: "x only" }]);
      expect(tabOf(d2, "x")).toMatchObject({ linked: false, body: "x only" });
      for (const platform of ["bluesky", "linkedin", "threads"]) expect(tabOf(d2, platform)).toMatchObject({ linked: true, body: "main v1" });
      expect(d2.main).toBe("main v1");

      // a second platform edited: X is not touched
      const d3 = await resave(main, d2, "main v1", [
        { platform: "x", linked: false, included: true, body: "x only" },
        { platform: "linkedin", linked: false, included: true, body: "li only" },
      ]);
      expect(tabOf(d3, "x").body).toBe("x only");
      expect(tabOf(d3, "linkedin")).toMatchObject({ linked: false, body: "li only" });
      expect(tabOf(d3, "bluesky").body).toBe("main v1");

      // a request that mentions ONLY the main text: unlinked tabs keep their text, linked drafts follow
      const d4 = await resave(main, d3, "main v2");
      expect(d4.main).toBe("main v2");
      expect(tabOf(d4, "bluesky").body).toBe("main v2");
      expect(tabOf(d4, "threads").body).toBe("main v2");
      expect(tabOf(d4, "x")).toMatchObject({ linked: false, body: "x only" });
      expect(tabOf(d4, "linkedin")).toMatchObject({ linked: false, body: "li only" });
    });

    it("a tab marked 'follows the main text' cannot carry its own text (refused, nothing written): you must unlink it first", async () => {
      const d = await save(main, "main text");
      const r = await p.drafts.saveDraft({
        workspaceId: main.workspaceId, userId: main.userId, clientRequestId: d.clientRequestId, baseRevision: d.revision, main: "main text",
        tabs: [{ platform: "x", linked: true, included: true, body: "sneaky own text" }],
      });
      expect(r).toMatchObject({ ok: false, code: "invalid" });
      const after = await read(main, d.postId);
      expect(after.revision).toBe(d.revision);
      expect(tabOf(after, "x")).toMatchObject({ linked: true, body: "main text" });
    });

    it("a main-text edit never touches a SCHEDULED tab, and the others (still drafts) follow", async () => {
      const w = await newWorkspace(["bluesky"]);
      const d1 = await save(w, "first text");
      expect(await move(w, d1.postId, NOW)).toMatchObject({ ok: true });
      const d2 = await resave(w, await read(w, d1.postId), "second text");
      expect(tabOf(d2, "bluesky")).toMatchObject({ status: "scheduled", body: "first text", linked: true }); // the scheduled text is not rewritten
      expect(tabOf(d2, "x").body).toBe("second text");
      expect(d2.main).toBe("second text");
    });

    it("a tab can be left out ('not today'): a left-out draft is never scheduled and never blocks", async () => {
      const w = await newWorkspace(["bluesky", "x"]);
      const d = await save(w, "a".repeat(290), [{ platform: "x", linked: true, included: false }]); // X over its limit, but left out
      const r = await move(w, d.postId, NOW);
      expect(r).toMatchObject({ ok: true });
      expect(await statuses(w, d.postId)).toMatchObject({ bluesky: "scheduled", x: "draft" });
    });
  });

  // ---- F3 / F7 and the plain behaviour -------------------------------------------------------------
  describe("F3 / F7: one function, all or nothing", () => {
    it("F3: autosave, then Post now = exactly ONE scheduled variant and ONE job", async () => {
      const d = await save(main, "autosaved then posted");
      const jobs0 = await jobsTotal();
      const r = await move(main, d.postId, NOW);
      expect(r).toMatchObject({ ok: true });
      if (!r.ok) return;
      expect(r.moved).toHaveLength(1);
      expect(r.moved[0].platform).toBe("bluesky");
      expect(await statuses(main, d.postId)).toEqual({ bluesky: "scheduled", x: "draft", linkedin: "draft", threads: "draft" });
      expect(await jobsTotal()).toBe(jobs0 + 1);
      expect(await jobsFor(r.moved[0].variantId)).toBe(1);
      const v = await p.variant(r.moved[0].variantId);
      expect(v.scheduled_at).not.toBeNull();
      expect(v.scheduled_timezone).toBeNull();
    });

    it("F3: autosave, then Schedule = exactly ONE scheduled variant, ONE job, starting at the chosen instant", async () => {
      const d = await save(main, "autosaved then scheduled");
      const r = await move(main, d.postId, LATER);
      expect(r).toMatchObject({ ok: true });
      if (!r.ok) return;
      const jobs = await p.jobs(r.moved[0].variantId);
      expect(jobs).toHaveLength(1);
      expect(new Date(jobs[0].start_after).toISOString()).toBe("2099-12-04T22:00:00.000Z");
      const v = await p.variant(r.moved[0].variantId);
      expect(v.status).toBe("scheduled");
      expect(v.scheduled_timezone).toBe("UTC");
    });

    it("F3: the moved tab's text is what a later publish sends (trimmed), and the draft's other tabs are untouched", async () => {
      const d = await save(main, "  posted exactly like this  \r\n");
      const r = await move(main, d.postId, NOW);
      if (!r.ok) throw new Error(r.message);
      await p.setDue(r.moved[0].variantId, -1000);
      p.fake.records.clear();
      await p.publish.publishVariant(r.moved[0].variantId);
      expect([...p.fake.records.values()]).toEqual(["posted exactly like this"]);
      expect((await statuses(main, d.postId)).x).toBe("draft");
    });

    it("F7: a COPY-ONLY X tab over 280 does not block Bluesky", async () => {
      const text = "b".repeat(290); // fine for Bluesky (300), over X (280)
      const d = await save(main, text);
      expect(tabOf(d, "x").connected).toBe(false);
      const r = await move(main, d.postId, NOW);
      expect(r).toMatchObject({ ok: true });
      expect(await statuses(main, d.postId)).toMatchObject({ bluesky: "scheduled", x: "draft" });
    });

    it("a CONNECTED X tab over 280 blocks ALL tabs and names X; nothing is written, no job", async () => {
      const w = await newWorkspace(["bluesky", "x"]);
      const d = await save(w, "c".repeat(290));
      expect(tabOf(d, "x").connected).toBe(true);
      const jobs0 = await jobsTotal();
      const r = failure(await move(w, d.postId, NOW));
      expect(r).toMatchObject({ code: "over_limit", platforms: ["x"], offerFitEach: true });
      expect(r.message).toContain("X");
      expect(await statuses(w, d.postId)).toMatchObject({ bluesky: "draft", x: "draft" });
      expect(await jobsTotal()).toBe(jobs0);
      const after = await read(w, d.postId);
      expect(after.revision).toBe(d.revision);
      expect(tabOf(after, "x").linked).toBe(true);
    });

    it("Fit each: giving X its own short text lets BOTH connected tabs go, each with its own text", async () => {
      const w = await newWorkspace(["bluesky", "x"]);
      const d1 = await save(w, "d".repeat(290));
      expect(await move(w, d1.postId, NOW)).toMatchObject({ ok: false, code: "over_limit" });
      const d2 = await resave(w, d1, "d".repeat(290), [{ platform: "x", linked: false, included: true, body: "short x version" }]);
      const r = await move(w, d2.postId, NOW);
      expect(r).toMatchObject({ ok: true });
      if (!r.ok) return;
      expect(r.moved.map((m) => m.platform).sort()).toEqual(["bluesky", "x"]);
      const after = await read(w, d2.postId);
      expect(tabOf(after, "x")).toMatchObject({ status: "scheduled", body: "short x version", linked: false });
      expect(tabOf(after, "bluesky")).toMatchObject({ status: "scheduled", body: "d".repeat(290), linked: true });
    });

    it("an empty tab text in the set is refused and named (nothing scheduled)", async () => {
      const d = await save(main, "text", [{ platform: "bluesky", linked: false, included: true, body: "   " }]);
      const r = failure(await move(main, d.postId, NOW));
      expect(r).toMatchObject({ code: "empty", platforms: ["bluesky"] });
      expect((await statuses(main, d.postId)).bluesky).toBe("draft");
    });

    it("double Ctrl+Enter: two moves at once = ONE post, ONE job; the second answers 'already scheduled' because it really is", async () => {
      const d = await save(main, "double ctrl enter");
      const jobs0 = await jobsTotal();
      const seen = seenOf(d);
      const results = await Promise.all([move(main, d.postId, NOW, { seen }), move(main, d.postId, NOW, { seen })]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      const loser = failure(results.find((r) => !r.ok)!);
      expect(loser.code).toBe("already_scheduled");
      expect(loser.message).toMatch(/already scheduled/i);
      expect(await jobsTotal()).toBe(jobs0 + 1);
      // and 12 at once
      const d2 = await save(main, "stampede");
      const seen2 = seenOf(d2);
      const many = await Promise.all(Array.from({ length: 12 }, () => move(main, d2.postId, NOW, { seen: seen2 })));
      expect(many.filter((r) => r.ok)).toHaveLength(1);
      expect(many.filter((r) => !r.ok && r.code === "already_scheduled")).toHaveLength(11);
      expect(await jobsTotal()).toBe(jobs0 + 2);
    });

    it("a request for another workspace's post or tab is 'not found'; nothing is written", async () => {
      const d = await save(main, "mine");
      const stranger = randomUUID();
      const jobs0 = await jobsTotal();
      expect(await p.mts.moveToScheduled({ workspaceId: stranger, scope: { kind: "post", postId: d.postId }, at: NOW, seen: seenOf(d) })).toMatchObject({ ok: false, code: "not_found" });
      expect(await p.mts.moveToScheduled({ workspaceId: stranger, scope: { kind: "variant", variantId: tabOf(d, "bluesky").id }, at: NOW, seen: seenOf(d) })).toMatchObject({ ok: false, code: "not_found" });
      const w2 = await newWorkspace(["bluesky"]);
      expect(await p.mts.moveToScheduled({ workspaceId: w2.workspaceId, scope: { kind: "post", postId: d.postId }, at: NOW, seen: seenOf(d) })).toMatchObject({ ok: false, code: "not_found" });
      expect(await statuses(main, d.postId)).toMatchObject({ bluesky: "draft" });
      expect(await jobsTotal()).toBe(jobs0);
    });

    it("garbage input is refused before the database is touched", async () => {
      const d = await save(main, "x");
      const bad = (over: object) => p.mts.moveToScheduled({ workspaceId: main.workspaceId, scope: { kind: "post", postId: d.postId }, at: NOW, seen: seenOf(d), ...over } as never);
      expect(await bad({ scope: { kind: "post", postId: "nope" } })).toMatchObject({ ok: false, code: "bad_request" });
      expect(await bad({ seen: { revision: "1", texts: {} } })).toMatchObject({ ok: false, code: "bad_request" });
      expect(await bad({ choice: "use_main" })).toMatchObject({ ok: false, code: "bad_request" }); // a choice only exists for one tab
      expect(await bad({ choice: "whatever" })).toMatchObject({ ok: false, code: "bad_request" });
      expect(await bad({ at: { kind: "tomorrow" } })).toMatchObject({ ok: false, code: "bad_request" });
      expect(await bad({ at: { kind: "local", localDateTime: "nonsense", timeZone: "UTC" } })).toMatchObject({ ok: false, code: "bad_time" });
      expect((await statuses(main, d.postId)).bluesky).toBe("draft");
    });
  });

  // ---- the text on screen is the text that goes ----------------------------------------------------
  describe("what you saw is what is scheduled", () => {
    it("a stale revision, or a different tab text, is refused and nothing is scheduled", async () => {
      const d1 = await save(main, "version one");
      await resave(main, d1, "version two"); // another browser tab saved newer text
      const jobs0 = await jobsTotal();
      expect(await move(main, d1.postId, NOW, { seen: seenOf(d1) })).toMatchObject({ ok: false, code: "text_changed" });
      // right revision, wrong text on the tab
      const d2 = await read(main, d1.postId);
      const wrong = { ...seenOf(d2), texts: { ...seenOf(d2).texts, [tabOf(d2, "bluesky").id]: "version one" } };
      const r = failure(await move(main, d1.postId, NOW, { seen: wrong }));
      expect(r).toMatchObject({ code: "text_changed", platforms: ["bluesky"] });
      // a tab with NO text shown at all is refused too (a request that forgot it cannot sneak it in)
      const none = { revision: d2.revision, texts: {}, mainText: d2.main };
      expect(await move(main, d1.postId, NOW, { seen: none })).toMatchObject({ ok: false, code: "text_changed" });
      expect((await statuses(main, d1.postId)).bluesky).toBe("draft");
      expect(await jobsTotal()).toBe(jobs0);
      // the revision alone is enough to refuse: another tab changed something else (here: left LinkedIn out) and the
      // text of the tab we are moving is the same, but the screen is out of date
      const d4 = await save(main, "same text, newer revision");
      await resave(main, d4, "same text, newer revision", [{ platform: "linkedin", linked: true, included: false }]);
      const staleOnly = failure(await move(main, d4.postId, NOW, { seen: seenOf(d4) }));
      expect(staleOnly.code).toBe("text_changed");
      expect(staleOnly.message).toMatch(/changed somewhere else/);
      expect((await statuses(main, d4.postId)).bluesky).toBe("draft");
      // the right thing works, and a browser's CRLF line breaks do not matter
      const d3 = await save(main, "line one\nline two");
      const crlf = { ...seenOf(d3), texts: { ...seenOf(d3).texts, [tabOf(d3, "bluesky").id]: "line one\r\nline two" } };
      expect(await move(main, d3.postId, NOW, { seen: crlf })).toMatchObject({ ok: true });
    });

    it("F2: Schedule again on a LINKED tab whose text is older than the main text asks first; nothing moves until the user chooses", async () => {
      const w = await newWorkspace(["bluesky"]);
      const d1 = await save(w, "old main text");
      const first = await move(w, d1.postId, LATER);
      if (!first.ok) throw new Error(first.message);
      const variantId = first.moved[0].variantId;
      expect((await p.schedule.cancelVariant({ workspaceId: w.workspaceId, variantId })).ok).toBe(true);
      // the user edits the main text; the cancelled tab is not rewritten (it is not a draft)
      const d2 = await resave(w, await read(w, d1.postId), "NEW main text");
      expect(tabOf(d2, "bluesky")).toMatchObject({ status: "cancelled", body: "old main text", linked: true });
      const jobs0 = await jobsTotal();

      const asked = failure(await p.reschedule({ workspaceId: w.workspaceId, variantId, at: NOW }));
      expect(asked).toMatchObject({ code: "text_differs", differs: { variantId, platform: "bluesky", tabText: "old main text", mainText: "NEW main text" } });
      expect((await p.variant(variantId)).status).toBe("cancelled");
      expect(await jobsTotal()).toBe(jobs0);

      // "Keep this text": goes out with the OLD text, and the tab stops following main
      const kept = await p.reschedule({ workspaceId: w.workspaceId, variantId, at: LATER, now: CLOCK, choice: "keep" });
      expect(kept).toMatchObject({ ok: true });
      expect(await p.variant(variantId)).toMatchObject({ status: "scheduled", body: "old main text", linked: false });
    });

    it("F2: 'Use main text' posts the main text (the rules run on it); it needs the main text you SAW, and a refused move changes nothing", async () => {
      const w = await newWorkspace(["bluesky"]);
      const d1 = await save(w, "old text");
      const first = await move(w, d1.postId, LATER);
      if (!first.ok) throw new Error(first.message);
      const variantId = first.moved[0].variantId;
      await p.schedule.cancelVariant({ workspaceId: w.workspaceId, variantId });
      await resave(w, await read(w, d1.postId), "main text now");

      // wrong main text on screen -> refused, nothing changed
      const seen = await p.seenFor(variantId, w.workspaceId);
      expect(await p.reschedule({ workspaceId: w.workspaceId, variantId, at: NOW, choice: "use_main", seen: { ...seen, mainText: "something else" } })).toMatchObject({ ok: false, code: "text_changed" });
      expect(await p.variant(variantId)).toMatchObject({ status: "cancelled", body: "old text", linked: true });

      // main text over the limit -> refused by the rules, body NOT changed
      const long = await resave(w, await read(w, d1.postId), "m".repeat(301));
      const seenLong = await p.seenFor(variantId, w.workspaceId);
      expect(await p.reschedule({ workspaceId: w.workspaceId, variantId, at: NOW, choice: "use_main", seen: seenLong })).toMatchObject({ ok: false, code: "over_limit" });
      expect(await p.variant(variantId)).toMatchObject({ status: "cancelled", body: "old text" });

      // good main text -> body := main, scheduled, still linked
      await resave(w, long, "main text now");
      const ok = await p.reschedule({ workspaceId: w.workspaceId, variantId, at: NOW, choice: "use_main" });
      expect(ok).toMatchObject({ ok: true });
      expect(await p.variant(variantId)).toMatchObject({ status: "scheduled", body: "main text now", linked: true });
      p.fake.records.clear();
      expect(await p.publish.publishVariant(variantId)).toBe("claimed-and-finished");
      expect([...p.fake.records.values()]).toEqual(["main text now"]);
    });

    it("F4: 'Use main text' is refused inside the compare-and-set when an attempt may be live (frozen); 'Keep' and a plain move still work", async () => {
      const w = await newWorkspace(["bluesky"]);
      const d1 = await save(w, "was sent maybe");
      const first = await move(w, d1.postId, LATER);
      if (!first.ok) throw new Error(first.message);
      const variantId = first.moved[0].variantId;
      await p.schedule.cancelVariant({ workspaceId: w.workspaceId, variantId });
      await resave(w, await read(w, d1.postId), "different main");
      await p.pool.query(
        `insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, finished_at, error_code)
         values ($1, $2::uuid, 1, $2::uuid::text || ':1', 'failed', now(), 'not_found_after_unknown')`,
        [w.workspaceId, variantId],
      );
      const r = await p.reschedule({ workspaceId: w.workspaceId, variantId, at: NOW, choice: "use_main" });
      expect(r).toMatchObject({ ok: false, code: "frozen" });
      expect(await p.variant(variantId)).toMatchObject({ status: "cancelled", body: "was sent maybe" });
      expect(await p.reschedule({ workspaceId: w.workspaceId, variantId, at: NOW, choice: "keep" })).toMatchObject({ ok: true });
    });

    it("'Use main text' on a tab with its OWN text is refused (re-linking is a separate, explicit act)", async () => {
      const w = await newWorkspace(["bluesky"]);
      const d1 = await save(w, "main", [{ platform: "bluesky", linked: false, included: true, body: "own bluesky text" }]);
      const first = await move(w, d1.postId, LATER);
      if (!first.ok) throw new Error(first.message);
      const variantId = first.moved[0].variantId;
      await p.schedule.cancelVariant({ workspaceId: w.workspaceId, variantId });
      expect(await p.reschedule({ workspaceId: w.workspaceId, variantId, at: NOW, choice: "use_main" })).toMatchObject({ ok: false, code: "bad_request" });
      // and a plain Schedule again needs no question: it posts its own text
      expect(await p.reschedule({ workspaceId: w.workspaceId, variantId, at: NOW })).toMatchObject({ ok: true });
      expect((await p.variant(variantId)).body).toBe("own bluesky text");
    });
  });

  // ---- N1 ----------------------------------------------------------------------------------------
  describe("N1: scope (the whole post, or exactly one tab)", () => {
    it("a post with two cancelled tabs: Schedule again on ONE leaves the other cancelled; exactly one new job", async () => {
      const w = await newWorkspace(["bluesky", "x"]);
      const d = await save(w, "two accounts");
      const first = await move(w, d.postId, NOW);
      if (!first.ok) throw new Error(first.message);
      expect(first.moved).toHaveLength(2);
      const [a, b] = first.moved;
      for (const m of first.moved) expect((await p.schedule.cancelVariant({ workspaceId: w.workspaceId, variantId: m.variantId })).ok).toBe(true);
      const jobsA = await jobsFor(a.variantId);
      const jobsB = await jobsFor(b.variantId);
      expect(await p.reschedule({ workspaceId: w.workspaceId, variantId: a.variantId, at: NOW })).toMatchObject({ ok: true });
      expect((await p.variant(a.variantId)).status).toBe("scheduled");
      expect((await p.variant(b.variantId)).status).toBe("cancelled");
      expect(await jobsFor(a.variantId)).toBe(jobsA + 1);
      expect(await jobsFor(b.variantId)).toBe(jobsB);
    });

    it("a post-scope Schedule moves only DRAFT tabs: cancelled / failed tabs of the same post are never touched", async () => {
      const w = await newWorkspace(["bluesky", "x"]);
      const d1 = await save(w, "mixed post", [{ platform: "x", linked: true, included: false }]);
      const first = await move(w, d1.postId, NOW);
      if (!first.ok) throw new Error(first.message);
      expect(first.moved.map((m) => m.platform)).toEqual(["bluesky"]);
      await p.schedule.cancelVariant({ workspaceId: w.workspaceId, variantId: first.moved[0].variantId });
      // now X is switched on: a draft next to a cancelled Bluesky tab
      const d2 = await resave(w, await read(w, d1.postId), "mixed post", [{ platform: "x", linked: true, included: true }]);
      const jobsBluesky = await jobsFor(first.moved[0].variantId);
      const r = await move(w, d2.postId, NOW);
      expect(r).toMatchObject({ ok: true });
      if (!r.ok) return;
      expect(r.moved.map((m) => m.platform)).toEqual(["x"]);
      expect(await statuses(w, d1.postId)).toMatchObject({ bluesky: "cancelled", x: "scheduled" });
      expect(await jobsFor(first.moved[0].variantId)).toBe(jobsBluesky);
      // a failed tab is left alone too
      await p.pool.query("update post_variants set status = 'failed', retry_at = null where id = $1", [r.moved[0].variantId]);
      const again = failure(await move(w, d1.postId, NOW));
      expect(again.code).not.toBe("already_scheduled");
      expect(await statuses(w, d1.postId)).toMatchObject({ bluesky: "cancelled", x: "failed" });
    });

    it("changing the time of a SCHEDULED tab keeps it scheduled and queues one new job; the old job stays harmless", async () => {
      const { variantId } = await p.scheduled("move me", 3_600_000);
      const before = await jobsFor(variantId);
      const r = await p.reschedule({ workspaceId: p.workspaceId, variantId, at: LATER, now: CLOCK });
      expect(r).toMatchObject({ ok: true });
      expect(await p.variant(variantId)).toMatchObject({ status: "scheduled" });
      expect(await jobsFor(variantId)).toBe(before + 1);
    });
  });

  // ---- N2 ----------------------------------------------------------------------------------------
  describe("N2: zero or too few rows", () => {
    it("only tabs that cannot be sent or are switched off: Post now is refused with 'Nothing to schedule', 0 jobs, every tab still a draft", async () => {
      const d = await save(main, "nothing connected here", [{ platform: "bluesky", linked: true, included: false }]);
      const jobs0 = await jobsTotal();
      const r = failure(await move(main, d.postId, NOW));
      expect(r.code).toBe("nothing_to_schedule");
      expect(r.message).toMatch(/Nothing to schedule/);
      expect(r.message).not.toMatch(/copy.only|left out/i); // S-099: plain words, same as the screens
      expect(r.message).not.toMatch(/already scheduled/i);
      expect(await jobsTotal()).toBe(jobs0);
      expect(Object.values(await statuses(main, d.postId))).toEqual(["draft", "draft", "draft", "draft"]);
    });

    it("'already scheduled' is only said when every tab in the schedule set really is scheduled; otherwise the real states are named", async () => {
      const w = await newWorkspace(["bluesky", "x"]);
      const d = await save(w, "state words");
      const first = await move(w, d.postId, NOW);
      if (!first.ok) throw new Error(first.message);
      expect(failure(await move(w, d.postId, NOW))).toMatchObject({ code: "already_scheduled" });
      // one cancelled, one scheduled: NOT "already scheduled"
      await p.schedule.cancelVariant({ workspaceId: w.workspaceId, variantId: first.moved.find((m) => m.platform === "x")!.variantId });
      const mixed = failure(await move(w, d.postId, NOW));
      expect(mixed.code).toBe("state_changed");
      expect(mixed.message).toContain("X: cancelled, use Schedule again");
      expect(mixed.message).toContain("Bluesky: already scheduled");
      // both cancelled
      await p.schedule.cancelVariant({ workspaceId: w.workspaceId, variantId: first.moved.find((m) => m.platform === "bluesky")!.variantId });
      const cancelled = failure(await move(w, d.postId, NOW));
      expect(cancelled.code).toBe("state_changed");
      expect(cancelled.message).not.toMatch(/already scheduled/i);
      expect(cancelled.message).toContain("cancelled, use Schedule again");
    });

    it("a tab forced out of 'draft' between the read and the CAS: count mismatch, ROLLBACK, 0 jobs, nothing changed by us", async () => {
      const w = await newWorkspace(["bluesky", "x"]);
      const d = await save(w, "race me");
      const jobs0 = await jobsTotal();
      const r = failure(
        await move(w, d.postId, NOW, {
          testHooks: {
            beforeCas: async () => {
              // another request (own connection, committed) takes the X tab out of 'draft' right before our CAS
              await p.pool.query("update post_variants set status = 'cancelled' where id = $1", [tabOf(d, "x").id]);
            },
          },
        }),
      );
      expect(r.code).toBe("state_changed");
      expect(r.message).toContain("X: cancelled");
      expect(await jobsTotal()).toBe(jobs0);
      expect(await statuses(w, d.postId)).toMatchObject({ bluesky: "draft", x: "cancelled" }); // Bluesky was NOT half-moved
      const bsky = await p.variant(tabOf(d, "bluesky").id);
      expect(bsky.scheduled_at).toBeNull();
      expect(bsky.linked).toBe(true);
    });

    it("the worker's claim winning the race against a time change: refused, nothing changed, no extra job", async () => {
      const { variantId } = await p.scheduled("claim wins", -1000);
      const jobs0 = await jobsFor(variantId);
      // the worker claims it while the request is between its read and its compare-and-set
      const r = await p.mts.moveToScheduled({
        workspaceId: p.workspaceId, scope: { kind: "variant", variantId }, at: LATER, now: CLOCK, seen: await p.seenFor(variantId),
        testHooks: { beforeCas: async () => void (await p.pool.query("update post_variants set status = 'publishing', retry_at = null where id = $1", [variantId])) },
      });
      expect(r).toMatchObject({ ok: false, code: "already_sending" });
      expect((await p.variant(variantId)).status).toBe("publishing");
      expect(await jobsFor(variantId)).toBe(jobs0);
    });
  });

  // ---- N3 ----------------------------------------------------------------------------------------
  describe("N3: a connection that is not active", () => {
    it("Schedule, Post now and Schedule again are all refused; 0 jobs; the message names the platform; other tabs untouched", async () => {
      const w = await newWorkspace(["bluesky", "x"]);
      const ok = await save(w, "fine until the account breaks");
      const first = await move(w, ok.postId, NOW);
      if (!first.ok) throw new Error(first.message);
      for (const m of first.moved) await p.schedule.cancelVariant({ workspaceId: w.workspaceId, variantId: m.variantId });

      await p.pool.query("update connections set status = 'expired' where id = $1", [w.conn.bluesky]);
      const jobs0 = await jobsTotal();
      const d = await save(w, "new draft while Bluesky is expired");
      const now = failure(await move(w, d.postId, NOW));
      expect(now).toMatchObject({ code: "connection_inactive", platforms: ["bluesky"] });
      expect(now.message).toContain("Bluesky");
      expect(failure(await move(w, d.postId, LATER))).toMatchObject({ code: "connection_inactive", platforms: ["bluesky"] });
      // X is fine, but the whole call is refused: nothing half-moved
      expect(await statuses(w, d.postId)).toMatchObject({ bluesky: "draft", x: "draft" });
      // Schedule again on the cancelled Bluesky tab
      const bluesky = first.moved.find((m) => m.platform === "bluesky")!.variantId;
      const again = failure(await p.reschedule({ workspaceId: w.workspaceId, variantId: bluesky, at: NOW }));
      expect(again).toMatchObject({ code: "connection_inactive", platforms: ["bluesky"] });
      expect(again.message).toContain("Bluesky");
      expect((await p.variant(bluesky)).status).toBe("cancelled");
      expect(await jobsTotal()).toBe(jobs0);
      // the other account is still fine on its own tab
      const x = first.moved.find((m) => m.platform === "x")!.variantId;
      expect(await p.reschedule({ workspaceId: w.workspaceId, variantId: x, at: NOW })).toMatchObject({ ok: true });
    });

    it("a dead X account refuses a post that also has a healthy Bluesky tab, and names X", async () => {
      const w = await newWorkspace(["bluesky", "x"]);
      await p.pool.query("update connections set status = 'revoked' where id = $1", [w.conn.x]);
      const d = await save(w, "x is revoked");
      const r = failure(await move(w, d.postId, NOW));
      expect(r).toMatchObject({ code: "connection_inactive", platforms: ["x"] });
      expect(r.message).toContain("X");
      expect(await statuses(w, d.postId)).toMatchObject({ bluesky: "draft", x: "draft" });
    });

    it("the dead account is reported BEFORE a counter problem (it is not hidden behind 'too long')", async () => {
      const w = await newWorkspace(["bluesky", "x"]);
      await p.pool.query("update connections set status = 'expired' where id = $1", [w.conn.x]);
      const d = await save(w, "e".repeat(290)); // also over X's limit
      expect(failure(await move(w, d.postId, NOW)).code).toBe("connection_inactive");
    });
  });

  // ---- R1 ----------------------------------------------------------------------------------------
  describe("R1: a time change on a tab that is waiting on a retry", () => {
    it("retry_at is cleared, nothing goes out at the old retry time, and exactly one post goes out at the new time", async () => {
      const { variantId } = await p.scheduled("rate limited once", -1000);
      // a 429-style failed attempt, proven not posted, and the retry time has come
      await p.pool.query(
        `insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, finished_at, error_code)
         values ($1, $2::uuid, 1, $2::uuid::text || ':1', 'failed', now(), 'rate_limited')`,
        [p.workspaceId, variantId],
      );
      await p.pool.query("update post_variants set retry_at = now() - interval '1 second' where id = $1", [variantId]);
      expect((await p.variant(variantId)).retry_at).not.toBeNull();

      const r = await p.reschedule({ workspaceId: p.workspaceId, variantId, at: LATER, now: CLOCK });
      expect(r).toMatchObject({ ok: true });
      const v = await p.variant(variantId);
      expect(v.retry_at).toBeNull();
      expect(v.attempts_at_schedule).toBe(1); // a fresh retry budget counted from here
      expect(new Date(v.scheduled_at).toISOString()).toBe("2099-12-04T22:00:00.000Z");

      // the old retry time passes: the sweeper and a stray job find nothing due for THIS tab
      await p.sweep.sweepDue();
      expect(await p.publish.publishVariant(variantId)).toBe("skipped");
      expect(await p.attempts(variantId)).toHaveLength(1); // still only the old failed attempt
      expect((await p.variant(variantId)).status).toBe("scheduled");
      // the new time arrives: one post
      await p.setDue(variantId, -1000);
      await Promise.all([p.publish.publishVariant(variantId), p.publish.publishVariant(variantId)]);
      const made = await p.attempts(variantId);
      expect(made).toHaveLength(2);
      expect(made.filter((a) => a.status === "succeeded")).toHaveLength(1);
      expect((await p.variant(variantId)).status).toBe("published");
    });
  });

  // ---- mixed posts, joins, connect X -----------------------------------------------------------------
  describe("mixed posts and tabs without an account", () => {
    it("a mixed post shows 'X: coming soon, not sent' and 'LinkedIn: switched off'; its state comes from the schedule set only", async () => {
      const d = await save(main, "mixed", [{ platform: "linkedin", linked: true, included: false }]);
      const r = await move(main, d.postId, NOW);
      expect(r).toMatchObject({ ok: true });
      const view = (await loadPostView(main.workspaceId, d.postId))!;
      expect(view.tabs.map((t) => t.platform)).toEqual(["bluesky", "x", "linkedin", "threads"]); // LEFT JOIN: pending tabs are kept
      expect(scheduleSetOf(view.tabs).map((t) => t.platform)).toEqual(["bluesky"]);
      expect(scheduleSetOf(view.tabs)[0].status).toBe("scheduled");
      expect(leftoverChips(view.tabs)).toEqual(["X: coming soon, not sent", "LinkedIn: switched off", "Threads: coming soon, not sent"]);
      expect(view.tabs.find((t) => t.platform === "x")).toMatchObject({ connected: false, status: "draft" });
      expect(await loadPostView(main.workspaceId, randomUUID())).toBeNull();
      expect(await loadPostView(randomUUID(), d.postId)).toBeNull();
    });

    it("pending rows break nothing in the places that join connections: worker publish, resolver, alert dispatcher, page query", async () => {
      const d = await save(main, "published next to three pending tabs");
      const r = await move(main, d.postId, NOW);
      if (!r.ok) throw new Error(r.message);
      const variantId = r.moved[0].variantId;
      expect(await p.publish.publishVariant(variantId)).toBe("claimed-and-finished");
      await p.resolve.resolveUnknownAttempts();
      const summary = await p.dispatch.dispatchAlerts(async () => ({ ok: true }) as never);
      expect(summary).toBeDefined();
      await p.sweep.sweepDue(async () => "skipped");
      const view = (await loadPostView(main.workspaceId, d.postId))!;
      expect(scheduleSetOf(view.tabs)[0]).toMatchObject({ status: "published", platform: "bluesky" });
      expect(Object.values(await statuses(main, d.postId)).sort()).toEqual(["draft", "draft", "draft", "published"]);
    });

    it("simulated 'connect X' binds the pending row with one UPDATE and keeps what the user typed for it", async () => {
      const w = await newWorkspace(["bluesky"]);
      const d = await save(w, "main for everyone", [{ platform: "x", linked: false, included: true, body: "my own X text" }]);
      expect(tabOf(d, "x")).toMatchObject({ connected: false, linked: false, body: "my own X text" });
      // M5 will do exactly this when the account is connected
      const xConn = await p.conns.saveConnection({
        workspaceId: w.workspaceId, userId: w.userId, platform: "x",
        credentials: { accessToken: "t", refreshToken: "r", accountId: `x-${randomUUID()}`, accountLabel: "later" },
      });
      const bound = await p.pool.query(
        "update post_variants set connection_id = $1, pending_platform = null where workspace_id = $2 and post_id = $3 and pending_platform = 'x' returning id",
        [xConn, w.workspaceId, d.postId],
      );
      expect(bound.rowCount).toBe(1);
      expect(bound.rows[0].id).toBe(tabOf(d, "x").id); // the same row, same id
      const after = await read(w, d.postId);
      expect(tabOf(after, "x")).toMatchObject({ connected: true, linked: false, body: "my own X text", status: "draft" });
      const r = await move(w, d.postId, NOW);
      expect(r).toMatchObject({ ok: true });
      if (!r.ok) return;
      expect(r.moved.map((m) => m.platform).sort()).toEqual(["bluesky", "x"]);
      expect((await p.variant(tabOf(d, "x").id)).body).toBe("my own X text");
      expect((await p.variant(tabOf(d, "bluesky").id)).body).toBe("main for everyone");
    });
  });

  // ---- Same everywhere / Fit each ---------------------------------------------------------------------
  describe("Same everywhere / Fit each", () => {
    const own: DraftTabInput[] = [
      { platform: "x", linked: false, included: true, body: "x own" },
      { platform: "linkedin", linked: false, included: true, body: "li own" },
    ];

    it("the mode is derived from the tabs: Fit each while an included draft tab has its own text, else Same everywhere", async () => {
      const same = await save(main, "m");
      expect(textModeOf(same)).toBe("same");
      const fit = await save(main, "m", own);
      expect(textModeOf(fit)).toBe("fit");
      // an unlinked tab whose text equals main is not "own text"; a left-out tab with own text does not count
      const equal = await save(main, "m", [{ platform: "x", linked: false, included: true, body: "m" }]);
      expect(textModeOf(equal)).toBe("same");
      const parked = await save(main, "m", [{ platform: "x", linked: false, included: false, body: "parked" }]);
      expect(textModeOf(parked)).toBe("same");
    });

    it("Fit each -> Same everywhere with edited tabs ASKS first and changes nothing", async () => {
      const d = await save(main, "the main text", own);
      const r = await switchToSameEverywhere({ workspaceId: main.workspaceId, postId: d.postId, seenRevision: d.revision });
      expect(r).toMatchObject({ ok: false, code: "confirm_replace", message: "2 tabs have their own text. Replace with the main text?" });
      if (!r.ok && r.code === "confirm_replace") expect(r.tabs.sort()).toEqual(["linkedin", "x"]);
      const after = await read(main, d.postId);
      expect(after.revision).toBe(d.revision);
      expect(tabOf(after, "x")).toMatchObject({ linked: false, body: "x own" });
      expect(tabOf(after, "linkedin")).toMatchObject({ linked: false, body: "li own" });
      // one tab: singular wording
      const one = await save(main, "m", [own[0]]);
      const r1 = await switchToSameEverywhere({ workspaceId: main.workspaceId, postId: one.postId, seenRevision: one.revision });
      expect(r1).toMatchObject({ ok: false, code: "confirm_replace", message: "1 tab has its own text. Replace with the main text?" });
    });

    it("confirmed: draft tabs follow the main text again, the revision moves (another browser tab is refused), mode is 'same'", async () => {
      const d = await save(main, "the main text", own);
      const r = await switchToSameEverywhere({ workspaceId: main.workspaceId, postId: d.postId, seenRevision: d.revision, confirmReplace: true });
      expect(r).toMatchObject({ ok: true, changed: 2 });
      if (!r.ok) return;
      expect(r.draft.revision).toBe(d.revision + 1);
      expect(r.draft.tabs.every((t) => t.linked && t.body === "the main text")).toBe(true);
      expect(textModeOf(r.draft)).toBe("same");
      // a second browser tab still on the old revision is refused (it would overwrite the switch)
      const stale = await p.drafts.saveDraft({ workspaceId: main.workspaceId, userId: main.userId, clientRequestId: d.clientRequestId, baseRevision: d.revision, main: "the main text", tabs: own });
      expect(stale).toMatchObject({ ok: false, code: "conflict" });
      // switching again does nothing and does not burn a revision
      const again = await switchToSameEverywhere({ workspaceId: main.workspaceId, postId: d.postId, seenRevision: d.revision + 1 });
      expect(again).toMatchObject({ ok: true, changed: 0 });
      expect((await read(main, d.postId)).revision).toBe(d.revision + 1);
    });

    it("nothing to ask when no tab really has its own text; a stale revision or another workspace is refused", async () => {
      const d = await save(main, "m", [{ platform: "x", linked: false, included: true, body: "m" }]);
      expect(await switchToSameEverywhere({ workspaceId: main.workspaceId, postId: d.postId, seenRevision: d.revision })).toMatchObject({ ok: true });
      const d2 = await save(main, "m2", own);
      expect(await switchToSameEverywhere({ workspaceId: main.workspaceId, postId: d2.postId, seenRevision: d2.revision + 5, confirmReplace: true })).toMatchObject({ ok: false, code: "conflict" });
      expect(await switchToSameEverywhere({ workspaceId: randomUUID(), postId: d2.postId, seenRevision: d2.revision, confirmReplace: true })).toMatchObject({ ok: false, code: "not_found" });
      expect(await switchToSameEverywhere({ workspaceId: main.workspaceId, postId: "nope", seenRevision: 1 })).toMatchObject({ ok: false, code: "invalid" });
      expect(tabOf(await read(main, d2.postId), "x")).toMatchObject({ linked: false, body: "x own" });
    });

    it("switching never changes tabs that are scheduled (text, flag, time) nor left-out tabs", async () => {
      // Bluesky is the only connected tab; give it its OWN text, schedule it, then switch with X / LinkedIn edited.
      const w = await newWorkspace(["bluesky"]);
      const d1 = await save(w, "main text", [
        { platform: "bluesky", linked: false, included: true, body: "bluesky own text" },
        { platform: "x", linked: false, included: true, body: "x own" },
        { platform: "linkedin", linked: false, included: false, body: "parked on purpose" },
      ]);
      const moved = await move(w, d1.postId, LATER);
      if (!moved.ok) throw new Error(moved.message);
      const bsky = tabOf(d1, "bluesky").id;
      const before = await p.variant(bsky);
      const jobs0 = await jobsTotal();
      const r = await switchToSameEverywhere({ workspaceId: w.workspaceId, postId: d1.postId, seenRevision: d1.revision, confirmReplace: true });
      expect(r).toMatchObject({ ok: true, changed: 1 }); // only X changes: Threads already follows main, Bluesky is scheduled, LinkedIn is left out
      const after = await p.variant(bsky);
      expect(after).toMatchObject({ status: "scheduled", body: "bluesky own text", linked: false });
      expect(new Date(after.scheduled_at).toISOString()).toBe(new Date(before.scheduled_at).toISOString());
      const d2 = await read(w, d1.postId);
      expect(tabOf(d2, "x")).toMatchObject({ linked: true, body: "main text" });
      expect(tabOf(d2, "linkedin")).toMatchObject({ linked: false, included: false, body: "parked on purpose" });
      expect(await jobsTotal()).toBe(jobs0);
    });

    it("Same everywhere + a connected X over 280: blocks, names X and offers 'Switch to Fit each'; Fit each lets it through", async () => {
      const w = await newWorkspace(["bluesky", "x"]);
      const d = await save(w, "s".repeat(285));
      expect(textModeOf(d)).toBe("same");
      const r = failure(await move(w, d.postId, NOW));
      expect(r).toMatchObject({ code: "over_limit", platforms: ["x"], offerFitEach: true });
      expect(await statuses(w, d.postId)).toMatchObject({ bluesky: "draft", x: "draft" });
      // "Switch to Fit each" = the user edits the X tab (it unlinks itself); nothing else changes
      const fit = await resave(w, d, "s".repeat(285), [{ platform: "x", linked: false, included: true, body: "s".repeat(100) }]);
      expect(textModeOf(fit)).toBe("fit");
      expect(await move(w, d.postId, NOW)).toMatchObject({ ok: true });
    });
  });
});
