import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { saveDraft } from "@/lib/drafts";
import { counterState } from "@/platforms/rules/counter";

// S-051, Skeptic S-046 R2: "OK" in the composer must mean the provider accepts it.
// Chain under test: the browser's text -> saveDraft (stores the body UNTRIMMED) -> counter -> the REAL worker
// (claims the variant, reads variant.body) -> Bluesky provider -> a fake PDS over real HTTP.
// Skipped when TEST_DATABASE_URL is not set (CI sets it).
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("counter, stored body and publish path agree (Postgres)", () => {
  let p: Pipeline;
  beforeAll(async () => {
    for (const m of ["log", "warn", "info", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {});
    p = await setupPipeline();
  }, 60_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    await p?.cleanup();
  }, 60_000);

  /** Save a draft, then FORCE the Bluesky tab to scheduled by hand (bypassing moveToScheduled), so the worker's own check is tested as the last line of defence. */
  async function draftThenSend(main: string) {
    const r = await saveDraft({ workspaceId: p.workspaceId, userId: p.userId, clientRequestId: randomUUID(), baseRevision: null, main, tabs: [] });
    if (!r.ok || !r.saved) throw new Error(`save failed: ${JSON.stringify(r)}`);
    const tab = r.draft.tabs.find((t) => t.platform === "bluesky")!;
    await p.pool.query(
      "update post_variants set status = 'scheduled', scheduled_at = now(), scheduled_timezone = 'UTC' where id = $1 and status = 'draft'",
      [tab.id],
    );
    const result = await p.publish.publishVariant(tab.id);
    return { draft: r.draft, tab, result, variant: await p.variant(tab.id) };
  }

  it("300 graphemes + a trailing newline: the counter says OK, the draft keeps the newline, and the PDS receives exactly the 300", async () => {
    const main = "a".repeat(300) + "\n";
    const counter = counterState("bluesky", main);
    expect(counter).toMatchObject({ ok: true, used: 300, label: "300 / 300" });

    p.fake.records.clear();
    const { draft, tab, result, variant } = await draftThenSend(main);
    expect(draft.main).toBe(main); // autosave must not eat what the person typed
    expect(tab.body).toBe(main); // the stored tab body is untrimmed: 301 graphemes
    expect(result).toBe("claimed-and-finished");
    expect(variant.status).toBe("published");
    expect([...p.fake.records.values()]).toEqual(["a".repeat(300)]); // trimmed, 300 graphemes, nothing refused
  });

  it("the same with CRLF line endings and trailing blank lines (what a Windows browser sends)", async () => {
    p.fake.records.clear();
    const { variant } = await draftThenSend("first line\r\nsecond line\r\n\r\n");
    expect(variant.status).toBe("published");
    expect([...p.fake.records.values()]).toEqual(["first line\nsecond line"]);
  });

  it("R1 through the real worker: 300 Devanagari conjuncts show a byte error in the counter AND are refused before the PDS is called", async () => {
    const main = "क्षि".repeat(300);
    const counter = counterState("bluesky", main);
    expect(counter.ok).toBe(false);
    expect(counter.problems.map((x) => x.code)).toEqual(["too_long_bytes"]);

    p.fake.records.clear();
    const before = p.createRecordCount();
    const { variant } = await draftThenSend(main);
    expect(variant.status).toBe("failed");
    expect(p.createRecordCount()).toBe(before); // refused locally: not one request reached the PDS
    expect(p.fake.records.size).toBe(0);
  });

  it("moveToScheduled runs the SAME rules on the SAME trimmed text (S3a): 300 + newline / lone CR are accepted, 301 and the byte case are refused", async () => {
    const schedule = async (main: string) => {
      const d = await p.draft(main);
      return { d, r: await p.moveDraft(d.postId, { kind: "now" }) };
    };
    const fine = await schedule("a".repeat(300) + "\r\n");
    expect(fine.r).toMatchObject({ ok: true });
    const lone = await schedule("a\rb");
    expect(lone.r).toMatchObject({ ok: true });
    expect((await p.drafts.getDraft(p.workspaceId, { postId: lone.d.postId }))!.main).toBe("a\nb"); // stored LF, never a lone CR
    await expect(p.draft("  \n")).rejects.toThrow(); // whitespace only: autosave keeps no row, so there is nothing to move
  });
  it("moveToScheduled: 301 graphemes, and 300 Devanagari conjuncts (3,000-byte limit), are refused with the counter's own words; nothing queued", async () => {
    const jobs = async () => Number((await p.pool.query("select count(*)::int n from pgboss.job where name = $1", [p.queue.PUBLISH_QUEUE])).rows[0].n);
    const jobs0 = await jobs();
    const d1 = await p.draft("a".repeat(301));
    const r1 = await p.moveDraft(d1.postId, { kind: "now" });
    expect(r1).toMatchObject({ ok: false, code: "over_limit", platforms: ["bluesky"] });
    if (!r1.ok) expect(r1.message).toContain("Bluesky allows 300 characters per post. This one is 301.");
    const d2 = await p.draft("क्षि".repeat(300));
    const r2 = await p.moveDraft(d2.postId, { kind: "now" });
    expect(r2).toMatchObject({ ok: false, code: "over_limit" });
    if (!r2.ok) expect(r2.message).toContain("3,000 bytes");
    expect(await jobs()).toBe(jobs0);
    for (const d of [d1, d2]) {
      const after = (await p.drafts.getDraft(p.workspaceId, { postId: d.postId }))!;
      expect(after.tabs.every((t) => t.status === "draft")).toBe(true);
    }
  });

  it("301 graphemes (+ newline) is refused by the counter AND by the worker: both say no", async () => {
    const main = "a".repeat(301) + "\n";
    expect(counterState("bluesky", main).ok).toBe(false);
    p.fake.records.clear();
    const { variant } = await draftThenSend(main);
    expect(variant.status).toBe("failed");
    expect(p.fake.records.size).toBe(0);
  });
});
