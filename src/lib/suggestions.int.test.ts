import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { SUGGESTION_CAP, contentHash, recordSuggestion, resolveSuggestion, suggestionFor } from "@/lib/suggestions";
import { discardDraft, saveDraft } from "@/lib/drafts";
import { fit, splitThread } from "@/platforms/rules/fit";

// M4 S5b: the suggestion log on a real Postgres (m4-design 7b). Skipped when TEST_DATABASE_URL is not set (CI sets it).
const url = process.env.TEST_DATABASE_URL;

const SENTENCE = "This is a sentence about shipping the composer today.";
const LONG = Array.from({ length: 10 }, () => SENTENCE).join(" "); // over X (280): a fit suggestion and a thread exist

describe.skipIf(!url)("suggestion log (Postgres)", () => {
  let p: Pipeline;
  beforeAll(async () => {
    for (const m of ["log", "warn", "info", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {});
    p = await setupPipeline();
  }, 60_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    await p?.cleanup();
  }, 60_000);

  const rows = async (postId: string, platform?: string) =>
    (
      await p.pool.query(
        `select s.* from variant_suggestions s join post_variants v on v.workspace_id = s.workspace_id and v.id = s.post_variant_id
          where v.post_id = $1 and ($2::text is null or coalesce(v.pending_platform, 'bluesky') = $2) order by s.created_at, s.id`,
        [postId, platform ?? null],
      )
    ).rows as Array<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const rec = (postId: string, kind: "fit" | "thread" = "fit", text = LONG, platform = "x") => recordSuggestion({ workspaceId: p.workspaceId, postId, platform, kind, baseText: text });

  it("opening a suggestion writes ONE row with the text and what the rules suggested; opening it again adds none (reopening the panel)", async () => {
    const d = await p.draft(LONG);
    const a = await rec(d.postId);
    expect(a).toMatchObject({ ok: true, created: true, status: "shown" });
    const b = await rec(d.postId);
    expect(b).toMatchObject({ ok: true, created: false });
    expect(b.ok && a.ok && b.id).toBe(a.ok && a.id);
    const r = await rows(d.postId);
    expect(r).toHaveLength(1);
    const want = fit(LONG, "x");
    expect(want.kind).toBe("suggestion");
    expect(r[0]).toMatchObject({ source: "rules", producer: "fit@1", base_text: LONG, status: "shown", resolved_at: null, suggested_parts: null });
    expect(r[0].suggested_text).toBe(want.kind === "suggestion" ? want.text : "");
  });

  it("two presses at the same moment are still ONE row", async () => {
    const d = await p.draft(LONG);
    const [a, b] = await Promise.all([rec(d.postId), rec(d.postId)]);
    expect(a.ok && b.ok).toBe(true);
    expect(await rows(d.postId)).toHaveLength(1);
  });

  it("Accept and Dismiss change that row (resolved_at set); Undo puts it back to 'shown'; still ONE row; the answer is the latest one", async () => {
    const d = await p.draft(LONG);
    const a = await rec(d.postId);
    if (!a.ok) throw new Error("no row");
    expect(await resolveSuggestion({ workspaceId: p.workspaceId, id: a.id, status: "accepted" })).toEqual({ ok: true, status: "accepted" });
    let r = await rows(d.postId);
    expect(r).toHaveLength(1);
    expect(r[0].status).toBe("accepted");
    expect(r[0].resolved_at).not.toBeNull();
    await resolveSuggestion({ workspaceId: p.workspaceId, id: a.id, status: "shown" }); // Undo
    r = await rows(d.postId);
    expect(r[0]).toMatchObject({ status: "shown", resolved_at: null });
    await resolveSuggestion({ workspaceId: p.workspaceId, id: a.id, status: "dismissed" });
    expect((await rows(d.postId))[0].status).toBe("dismissed");
    // opening the same suggestion again after a dismiss: no new row, it reports the row that is there
    const again = await rec(d.postId);
    expect(again).toMatchObject({ ok: true, created: false, status: "dismissed" });
    expect(await rows(d.postId)).toHaveLength(1);
  });

  it("the thread preview is logged as thread_split@1 with its parts, dismissed the same way", async () => {
    const d = await p.draft(LONG);
    const t = await rec(d.postId, "thread");
    if (!t.ok) throw new Error(JSON.stringify(t));
    const want = splitThread(LONG, "x");
    if (want.kind !== "thread") throw new Error("no thread");
    const r = await rows(d.postId);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ producer: "thread_split@1", source: "rules", status: "shown" });
    expect(r[0].suggested_parts).toEqual(want.parts.map((x) => x.text));
    await resolveSuggestion({ workspaceId: p.workspaceId, id: t.id, status: "dismissed" });
    expect((await rows(d.postId))[0].status).toBe("dismissed");
    // a fit suggestion and a thread suggestion for the same text are two different rows
    await rec(d.postId, "fit");
    expect(await rows(d.postId)).toHaveLength(2);
  });

  it("the SERVER makes the suggestion again: text that has nothing to suggest writes nothing, and a browser cannot put its own words in the log", async () => {
    const d = await p.draft("Short and tidy.");
    expect(await rec(d.postId, "fit", "Short and tidy.")).toMatchObject({ ok: false, code: "nothing_to_suggest" });
    expect(await rec(d.postId, "thread", "Short and tidy.")).toMatchObject({ ok: false, code: "nothing_to_suggest" });
    expect(await rows(d.postId)).toHaveLength(0);
    // what is stored is what fit() returns for the text, never anything the caller sent besides the text and the platform
    expect(suggestionFor("fit", "x", LONG)?.suggested).toBe((fit(LONG, "x") as { text: string }).text);
  });

  it("only this workspace: another workspace's request for my draft is 'not found' and writes nothing; it cannot resolve my row either", async () => {
    const d = await p.draft(LONG);
    const mine = await rec(d.postId);
    if (!mine.ok) throw new Error("no row");
    const ws2 = (await p.pool.query("insert into workspaces (name) values ('other') returning id")).rows[0].id as string;
    try {
      expect(await recordSuggestion({ workspaceId: ws2, postId: d.postId, platform: "x", kind: "fit", baseText: LONG })).toMatchObject({ ok: false, code: "not_found" });
      expect(await resolveSuggestion({ workspaceId: ws2, id: mine.id, status: "accepted" })).toMatchObject({ ok: false, code: "not_found" });
      expect((await rows(d.postId))[0].status).toBe("shown");
    } finally {
      await p.pool.query("delete from workspaces where id = $1", [ws2]);
    }
  });

  it("bad input is refused, nothing written", async () => {
    const d = await p.draft(LONG);
    expect(await rec(d.postId, "fit", LONG, "myspace")).toMatchObject({ ok: false, code: "invalid" });
    expect(await recordSuggestion({ workspaceId: p.workspaceId, postId: "not-a-uuid", platform: "x", kind: "fit", baseText: LONG })).toMatchObject({ ok: false, code: "invalid" });
    expect(await recordSuggestion({ workspaceId: p.workspaceId, postId: d.postId, platform: "x", kind: "ai", baseText: LONG })).toMatchObject({ ok: false, code: "invalid" });
    expect(await rec(d.postId, "fit", "a".repeat(20_001))).toMatchObject({ ok: false, code: "invalid" });
    expect(await resolveSuggestion({ workspaceId: p.workspaceId, id: randomUUID(), status: "accepted" })).toMatchObject({ ok: false, code: "not_found" });
    expect(await resolveSuggestion({ workspaceId: p.workspaceId, id: randomUUID(), status: "deleted" })).toMatchObject({ ok: false, code: "invalid" });
    expect(await rows(d.postId)).toHaveLength(0);
  });

  it("the Skeptic's adversarial text (\"a.\" x 10,000) costs the server almost nothing, on every platform and both kinds: nothing to suggest, nothing written (S-128 F7: it was 7.6 s of CPU per request)", async () => {
    const d = await p.draft(LONG);
    const heavy = "a.".repeat(10_000);
    for (const platform of ["x", "bluesky", "threads"]) {
      for (const kind of ["fit", "thread"] as const) {
        const t0 = performance.now();
        const r = await rec(d.postId, kind, heavy, platform);
        expect(performance.now() - t0, `${platform}/${kind}`).toBeLessThan(750);
        expect(r, `${platform}/${kind}`).toMatchObject({ ok: false, code: "nothing_to_suggest" });
      }
    }
    expect(await rows(d.postId)).toHaveLength(0);
  }, 60_000);

  it("a tab that already left the composer gets no row", async () => {
    const d = await p.draft(LONG);
    await p.pool.query("update post_variants set status = 'cancelled' where post_id = $1 and connection_id is not null", [d.postId]); // only a connected tab can leave `draft` (a pending tab cannot, by a CHECK)
    expect(await rec(d.postId, "fit", LONG, "bluesky")).toMatchObject({ ok: false, code: "not_draft" });
    expect(await rows(d.postId)).toHaveLength(0);
  });

  it("autosave never touches the log: typing on (saves) keeps the rows and the same tab ids", async () => {
    const d = await p.draft(LONG);
    await rec(d.postId);
    const before = (await p.pool.query("select id from post_variants where post_id = $1 order by id", [d.postId])).rows.map((x) => x.id);
    let rev = d.revision;
    for (let i = 0; i < 5; i++) {
      const r = await saveDraft({ workspaceId: p.workspaceId, userId: p.userId, clientRequestId: d.clientRequestId, baseRevision: rev, main: `${LONG} edit ${i}`, tabs: [] });
      if (!r.ok || !r.saved) throw new Error(JSON.stringify(r));
      rev = r.draft.revision;
    }
    expect((await p.pool.query("select id from post_variants where post_id = $1 order by id", [d.postId])).rows.map((x) => x.id)).toEqual(before);
    expect(await rows(d.postId)).toHaveLength(1);
  });

  it("at most 50 rows per tab: the oldest dismissed go first, then shown; the newest is never the one dropped", async () => {
    const d = await p.draft(LONG);
    const ids: string[] = [];
    for (let i = 0; i < SUGGESTION_CAP + 5; i++) {
      const r = await rec(d.postId, "fit", `${LONG} extra sentence number ${i}.`);
      if (!r.ok) throw new Error(JSON.stringify(r));
      ids.push(r.id);
      if (i < 3) await resolveSuggestion({ workspaceId: p.workspaceId, id: r.id, status: "dismissed" });
      if (i === 3) await resolveSuggestion({ workspaceId: p.workspaceId, id: r.id, status: "accepted" });
    }
    const left = (await rows(d.postId)).map((x) => x.id as string);
    expect(left).toHaveLength(SUGGESTION_CAP);
    expect(left).toContain(ids[ids.length - 1]);
    for (const dismissed of ids.slice(0, 3)) expect(left, "dismissed went first").not.toContain(dismissed);
    expect(left, "an accepted one is kept the longest").toContain(ids[3]);
  }, 60_000);

  it("the 50-row cap holds when many are opened AT THE SAME TIME on one tab (S-128 F8: 20 at once used to leave 53)", async () => {
    const d = await p.draft(LONG);
    for (let i = 0; i < SUGGESTION_CAP; i++) {
      const r = await rec(d.postId, "fit", `${LONG} filler number ${i}.`);
      if (!r.ok) throw new Error(JSON.stringify(r));
    }
    expect(await rows(d.postId)).toHaveLength(SUGGESTION_CAP);
    // 20 different suggestions, all in flight together, each one a new row that needs room
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => rec(d.postId, "fit", `${LONG} racing sentence number ${i}.`)));
    expect(results.every((r) => r.ok)).toBe(true);
    const left = await rows(d.postId);
    expect(left, "never more than the cap once they have all finished").toHaveLength(SUGGESTION_CAP);
    // the 20 newest all stayed (the oldest went), and nothing was lost for another tab
    for (const r of results) if (r.ok) expect(left.map((x) => x.id)).toContain(r.id);
  }, 60_000);

  it("deleted with the post (discard): rows go with the draft; nothing is left behind", async () => {
    const d = await p.draft(LONG);
    await rec(d.postId);
    expect(await rows(d.postId)).toHaveLength(1);
    expect(await discardDraft({ workspaceId: p.workspaceId, postId: d.postId })).toEqual({ ok: true });
    expect(Number((await p.pool.query("select count(*)::int n from variant_suggestions where workspace_id = $1 and base_text = $2 and post_variant_id not in (select id from post_variants)", [p.workspaceId, LONG])).rows[0].n)).toBe(0);
  });

  it("no PII: a row holds the text and the suggestion and nothing about the person (no user, no email, no address, no device)", async () => {
    const cols = (await p.pool.query("select column_name from information_schema.columns where table_name = 'variant_suggestions' order by column_name")).rows.map((x) => x.column_name);
    expect(cols).toEqual(["base_text", "content_hash", "created_at", "id", "post_variant_id", "producer", "resolved_at", "source", "status", "suggested_parts", "suggested_text", "workspace_id"]);
  });

  it("the hash is stable and tells apart different suggestions", () => {
    const h = contentHash("fit@1", "a", "b", null);
    expect(h).toBe(contentHash("fit@1", "a", "b", null));
    expect(h).not.toBe(contentHash("fit@1", "a", "c", null));
    expect(h).not.toBe(contentHash("thread_split@1", "a", "b", null));
    expect(h).not.toBe(contentHash("fit@1", "a", "b", ["b"]));
  });
});
