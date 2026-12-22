// The one-by-one resolver guard (S-161 finding 4).
//
// resolve-unknown.ts step 1 SELECTS the stale `started` attempts, then marks each one `unknown` with its own UPDATE. Between the select and
// that update a worker can finish the post (attempt `succeeded`, variant `published`). The only thing that stops the resolver from turning a
// finished, published post into an `unknown` one is `and status = 'started'` in the update. Before S-160 that condition was the only WHERE
// of one big update, so it could not go missing unnoticed; now it is a second, easy-to-delete line, so this test pins it.
//
// How the race is made deterministic: the update's first parameter is the attempt id; right before the resolver's own update for OUR attempt
// goes to the database, this test finishes that attempt the way a worker does. Skipped when TEST_DATABASE_URL is not set (CI sets it).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { getProvider } from "@/providers";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("resolver: a worker that finishes between the select and the update is never overwritten (Postgres)", () => {
  let p: Pipeline;
  beforeAll(async () => {
    delete process.env.DISCORD_WEBHOOK_URL;
    delete process.env.NTFY_TOPIC;
    p = await setupPipeline();
  }, 60_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    await p?.cleanup();
  }, 60_000);

  /** A scheduled Bluesky post whose worker "died" mid-publish: a `started` attempt 10 minutes old, the variant `publishing`. */
  async function staleStarted(text: string) {
    const made = await p.scheduled(text, -1000);
    const r = await p.pool.query("select id from post_variants where workspace_id = $1 and post_id = $2 and connection_id = $3", [p.workspaceId, made.postId, p.connectionId]);
    const variantId = r.rows[0].id as string;
    await p.pool.query("update post_variants set status = 'publishing' where id = $1", [variantId]);
    const a = await p.pool.query(
      `insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, platform_key, started_at)
       values ($1, $2, 1, $3, 'started', $4, now() - interval '10 minutes') returning id`,
      [p.workspaceId, variantId, `${variantId}:1`, "3kzzzzzzzzzzg"],
    );
    return { variantId, attemptId: a.rows[0].id as string };
  }
  const attemptOf = async (attemptId: string) => (await p.pool.query("select status, error_code, error_message, external_post_id from publish_attempts where id = $1", [attemptId])).rows[0];

  /** Runs `beforeUpdate` right before the resolver's own per-row update of THIS attempt is sent, then lets the update go. */
  async function resolveWith(attemptId: string, beforeUpdate: (() => Promise<void>) | null) {
    const real = p.pool.query.bind(p.pool) as (...a: unknown[]) => Promise<unknown>;
    let fired = 0;
    const spy = vi.spyOn(p.pool, "query").mockImplementation(((...args: unknown[]) => {
      const first = args[0] as string | { text?: string };
      const text = typeof first === "string" ? first : (first?.text ?? "");
      const params = args[1] as unknown[] | undefined;
      if (beforeUpdate && /update publish_attempts\s+set status = 'unknown'/.test(text) && params?.[0] === attemptId) {
        fired += 1;
        return beforeUpdate().then(() => real(...args));
      }
      return real(...args);
    }) as never);
    try {
      // Bluesky "cannot tell": step 2 of the resolver would otherwise settle the row it just marked in the same call, and the sentence step 1 wrote could not be read
      const cannotTell = (platform: string) => {
        const real = getProvider(platform);
        return real ? { ...real, getStatus: async () => ({ state: "indeterminate" as const, message: "cannot tell" }) } : real;
      };
      const summary = await p.resolve.resolveUnknownAttempts(cannotTell);
      return { summary, fired };
    } finally {
      spy.mockRestore();
    }
  }

  it("control: a stale `started` attempt nobody finishes IS marked unknown (so the test below sets up a real race)", async () => {
    const { variantId, attemptId } = await staleStarted("stale, nobody finishes it");
    const { summary, fired } = await resolveWith(attemptId, null);
    expect(fired).toBe(0);
    expect(summary.markedUnknown).toBeGreaterThanOrEqual(1);
    expect(await attemptOf(attemptId)).toMatchObject({ status: "unknown", error_code: "interrupted" });
    expect((await p.variant(variantId)).status).toBe("publishing");
  });

  it("a worker finishes between the select and the update: the attempt stays `succeeded` and the variant stays `published`", async () => {
    const { variantId, attemptId } = await staleStarted("finished while the resolver was looking");
    const { fired } = await resolveWith(attemptId, async () => {
      // exactly what settle.ts does for a success: the attempt succeeds, then the variant is published
      await p.pool.query("update publish_attempts set status = 'succeeded', finished_at = now(), external_post_id = 'at://done/app.bsky.feed.post/3kzzzzzzzzzzg' where id = $1", [attemptId]);
      await p.pool.query("update post_variants set status = 'published', external_url = 'https://bsky.app/profile/x/post/3kzzzzzzzzzzg' where id = $1", [variantId]);
    });
    expect(fired).toBe(1); // the race really happened: the select had returned it and the worker finished before the update
    const a = await attemptOf(attemptId);
    expect(a).toMatchObject({ status: "succeeded", error_code: null, error_message: null });
    expect(a.external_post_id).toBe("at://done/app.bsky.feed.post/3kzzzzzzzzzzg");
    expect((await p.variant(variantId)).status).toBe("published");
  });

  it("the same race, as a failure: a worker that FAILED the attempt in between is not turned into `unknown` either", async () => {
    const { variantId, attemptId } = await staleStarted("failed while the resolver was looking");
    const { fired } = await resolveWith(attemptId, async () => {
      await p.pool.query("update publish_attempts set status = 'failed', finished_at = now(), error_code = 'rate_limited', error_message = 'x' where id = $1", [attemptId]);
    });
    expect(fired).toBe(1);
    expect(await attemptOf(attemptId)).toMatchObject({ status: "failed", error_code: "rate_limited" });
    expect((await p.variant(variantId)).status).toBe("publishing");
  });
});
