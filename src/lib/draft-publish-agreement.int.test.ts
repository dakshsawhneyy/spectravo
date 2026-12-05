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

  /** Save a draft, then do by hand what S3a's schedule step will do to the Bluesky tab (draft -> scheduled, due now). */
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

  it("the old Post now / Schedule forms use the same check and the same trimmed text", async () => {
    const { checkText } = await import("@/lib/post-now");
    expect(checkText("a".repeat(300) + "\r\n")).toEqual({ ok: true, text: "a".repeat(300) });
    expect(checkText("a\rb")).toEqual({ ok: true, text: "a\nb" }); // a lone CR too (the old code only fixed CRLF)
    expect(checkText("  \n")).toMatchObject({ ok: false, code: "empty" });
    expect(checkText("a".repeat(301))).toMatchObject({ ok: false, code: "too_long", message: "Bluesky allows 300 characters per post. This one is 301." });
    const bytes = checkText("क्षि".repeat(300));
    expect(bytes).toMatchObject({ ok: false, code: "too_long" });
    if (!bytes.ok) expect(bytes.message).toContain("3,000 bytes");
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
