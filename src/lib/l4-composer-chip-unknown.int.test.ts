// S-174 L4 (Skeptic S-170, his mutant Z6 survived): Bluesky's composer chip must not change. A Bluesky tab whose newest attempt is `unknown` is looked up by the
// worker itself, so the composer still says "Sending now" for it (never "Not sure yet", which is only for a platform nobody can look up: LinkedIn).
// Dropping the `isStuckUnknown` check in drafts.ts changed that word for Bluesky (D8) and no test failed. This is the pin.
// Postgres. Skipped when TEST_DATABASE_URL is not set (CI sets it).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { getDraft } from "@/lib/drafts";
import { toWire } from "@/lib/composer-wire";
import { modelFromDraft } from "@/lib/composer-model";
import { statusWord, connectionChip, STATUS_WORDS } from "@/lib/composer-v3";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("L4: the composer chip of an UNKNOWN Bluesky tab is unchanged: 'Sending now' (Postgres)", () => {
  let p: Pipeline;
  let n = 0;
  beforeAll(async () => {
    delete process.env.NTFY_TOPIC;
    delete process.env.DISCORD_WEBHOOK_URL;
    for (const m of ["log", "error", "warn", "info"] as const) vi.spyOn(console, m).mockImplementation(() => {});
    p = await setupPipeline();
  }, 60_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    await p?.cleanup();
  }, 60_000);

  async function blueskyUnknown(label: string, attemptStatus: "unknown" | "started") {
    const d = await p.draft(`L4 ${label} ${++n}`, []);
    const r = await p.moveDraft(d.postId, { kind: "now" });
    if (!r.ok) throw new Error(JSON.stringify(r));
    const v = (await p.pool.query("select id from post_variants where workspace_id = $1 and post_id = $2 and connection_id = $3", [p.workspaceId, d.postId, p.connectionId])).rows[0].id as string;
    await p.pool.query("update post_variants set status = 'publishing' where id = $1", [v]);
    await p.pool.query(
      "insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, platform_key, finished_at) values ($1, $2, 1, $3, $4, 'k', $5)",
      [p.workspaceId, v, `${v}:1`, attemptStatus, attemptStatus === "unknown" ? new Date(Date.now() - 2 * 3_600_000) : null],
    );
    return d.postId;
  }

  it("a Bluesky tab that is publishing with an `unknown` attempt: no `unsure` flag anywhere, and the chip says 'Sending now'", async () => {
    const postId = await blueskyUnknown("unknown", "unknown");
    const draft = (await getDraft(p.workspaceId, { postId }))!;
    const tab = draft.tabs.find((t) => t.platform === "bluesky")!;
    expect(tab.status).toBe("publishing");
    expect("unsure" in tab).toBe(false);
    const wire = toWire(draft);
    expect(wire.tabs.every((t) => !("unsure" in t))).toBe(true);
    const model = modelFromDraft(wire, { bluesky: true, x: false, linkedin: false, threads: false });
    expect(model.tabs.bluesky.unsure).toBeUndefined();
    const chip = connectionChip(model, { bluesky: { label: "me.test", active: true }, x: null, linkedin: null, threads: null }, "bluesky", STATUS_WORDS);
    expect(chip.text).toBe("Sending now");
    expect(statusWord({ status: "publishing", unsure: undefined })).toBe("Sending now");
  });

  it("control: a Bluesky tab really being sent (attempt `started`) says the same words", async () => {
    const postId = await blueskyUnknown("started", "started");
    const draft = (await getDraft(p.workspaceId, { postId }))!;
    const model = modelFromDraft(toWire(draft), { bluesky: true, x: false, linkedin: false, threads: false });
    expect(connectionChip(model, { bluesky: { label: "me.test", active: true }, x: null, linkedin: null, threads: null }, "bluesky", STATUS_WORDS).text).toBe("Sending now");
  });
});
