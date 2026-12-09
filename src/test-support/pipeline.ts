// Shared setup for the integration tests: a real Postgres (TEST_DATABASE_URL, already migrated),
// a fake Bluesky over real HTTP, one workspace + user + connected account.
//
// Everything is created fresh per test file under its own workspace and deleted afterwards, so
// test files can run side by side against the same database.
import { randomBytes, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { FakeBluesky } from "@/test-support/fake-bluesky";

export type Pipeline = Awaited<ReturnType<typeof setupPipeline>>;

export async function setupPipeline() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL is not set");
  process.env.DATABASE_URL = url;
  process.env.ENCRYPTION_KEY ||= randomBytes(32).toString("base64");
  process.env.ENCRYPTION_KEY_VERSION ||= "1";
  const fake = new FakeBluesky();
  await fake.start();
  process.env.BLUESKY_SERVICE_URL = fake.url;

  const { getPool } = await import("@/lib/db");
  const queue = await import("@/lib/queue");
  const conns = await import("@/lib/connections");
  const schedule = await import("@/lib/schedule");
  const mts = await import("@/lib/move-to-scheduled");
  const composeMod = await import("@/lib/compose");
  const draftsMod = await import("@/lib/drafts");
  const publish = await import("@/worker/jobs/publish");
  const sweep = await import("@/worker/jobs/sweep-due");
  const resolve = await import("@/worker/jobs/resolve-unknown");
  const alerts = await import("@/lib/alerts");
  const dispatch = await import("@/worker/jobs/send-alerts");
  const providers = await import("@/providers");

  const pool: Pool = getPool();
  const ws = await pool.query("insert into workspaces (name) values ('m3 test') returning id");
  const workspaceId: string = ws.rows[0].id;
  const u = await pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [
    workspaceId,
    `m3-${randomUUID()}@example.test`,
  ]);
  const userId: string = u.rows[0].id;
  const login = await providers.getProvider("bluesky")!.validate({ identifier: fake.handle, secret: fake.appPassword });
  if (!login.ok) throw new Error("fake login failed");
  const connectionId = await conns.saveConnection({ workspaceId, userId, platform: "bluesky", credentials: login.credentials });

  const variant = async (id: string) =>
    (await pool.query("select * from post_variants where id = $1", [id])).rows[0] as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const attempts = async (id: string) =>
    (await pool.query("select * from publish_attempts where post_variant_id = $1 order by attempt_number", [id])).rows as Array<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const alertRows = async (variantId: string) =>
    (await pool.query("select * from alerts where post_variant_id = $1 order by created_at, kind", [variantId])).rows as Array<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const jobs = async (variantId: string) =>
    (await pool.query("select id, start_after, state from pgboss.job where name = $1 and data->>'variantId' = $2 order by created_on", [
      queue.PUBLISH_QUEUE,
      variantId,
    ])).rows as Array<{ id: string; start_after: Date; state: string }>;
  const createRecordCount = () => fake.count("/xrpc/com.atproto.repo.createRecord");

  // ---- the scheduling helpers the tests use (all thin wrappers over the REAL functions) ----
  type At = { kind: "now" } | { kind: "local"; localDateTime: string; timeZone: string };

  /** "Post now" the way the home-page form does it: autosave the text as a draft, then moveToScheduled. */
  function postNow(input: { workspaceId: string; userId: string; connectionId?: string; clientRequestId: string; text: string }) {
    return composeMod.composeAndMove({ workspaceId: input.workspaceId, userId: input.userId, clientRequestId: input.clientRequestId, text: input.text, at: { kind: "now" } });
  }
  /** "Schedule" the same way (the connection is chosen by saveDraft, so `connectionId` is accepted but unused). */
  function schedulePost(input: {
    workspaceId: string; userId: string; connectionId?: string; clientRequestId: string; text: string;
    localDateTime: string; timeZone: string; now?: Date;
  }) {
    return composeMod.composeAndMove({
      workspaceId: input.workspaceId, userId: input.userId, clientRequestId: input.clientRequestId, text: input.text,
      at: { kind: "local", localDateTime: input.localDateTime, timeZone: input.timeZone }, now: input.now,
    });
  }
  /** Exactly what a screen showing this variant (and its post) would carry back to the server. */
  async function seenFor(variantId: string, ws: string = workspaceId) {
    const r = await pool.query(
      `select p.revision, p.body as main, v.body from post_variants v join posts p on p.workspace_id = v.workspace_id and p.id = v.post_id
        where v.id = $1 and v.workspace_id = $2`, [variantId, ws]);
    const row = r.rows[0] as { revision: number; main: string; body: string } | undefined;
    return { revision: row?.revision ?? -1, texts: { [variantId]: row?.body ?? "" }, mainText: row?.main };
  }
  /** "Schedule again" / "Post it now" / "change time" on ONE tab, as the post page does it. */
  async function reschedule(input: { workspaceId: string; variantId: string; at: At; now?: Date; choice?: "use_main" | "keep"; seen?: Awaited<ReturnType<typeof seenFor>> }) {
    return mts.moveToScheduled({
      workspaceId: input.workspaceId, scope: { kind: "variant", variantId: input.variantId }, at: input.at, now: input.now, choice: input.choice,
      seen: input.seen ?? (await seenFor(input.variantId, input.workspaceId)),
    });
  }
  /** A saved draft (all four tabs, Bluesky bound to the connection). */
  async function draft(main: string, tabs: Array<{ platform: "bluesky" | "x" | "linkedin" | "threads"; linked: boolean; included: boolean; body?: string }> = []) {
    const r = await draftsMod.saveDraft({ workspaceId, userId, clientRequestId: randomUUID(), baseRevision: null, main, tabs });
    if (!r.ok || !r.saved) throw new Error(`draft not saved: ${JSON.stringify(r)}`);
    return r.draft;
  }
  /** What the screen showing this draft carries: its revision and every tab's exact text. */
  const seenOfDraft = (d: { revision: number; main: string; tabs: Array<{ id: string; body: string }> }) => ({
    revision: d.revision, texts: Object.fromEntries(d.tabs.map((t) => [t.id, t.body])), mainText: d.main,
  });
  /** Post scope: Schedule / Post now on a draft. Reads the draft fresh unless `seen` is given. */
  async function moveDraft(postId: string, at: At, over: { seen?: ReturnType<typeof seenOfDraft>; now?: Date; testHooks?: Parameters<typeof mts.moveToScheduled>[0]["testHooks"] } = {}) {
    let seen = over.seen;
    if (!seen) {
      const d = await draftsMod.getDraft(workspaceId, { postId });
      if (!d) throw new Error("no such draft");
      seen = seenOfDraft(d);
    }
    return mts.moveToScheduled({ workspaceId, scope: { kind: "post", postId }, at, seen, now: over.now, testHooks: over.testHooks });
  }

  /** A scheduled variant, due `dueInMs` from now (negative = it was due that long ago). Goes through the real moveToScheduled. */
  async function scheduled(text = "scheduled post", dueInMs = 3_600_000, opts: { timeZone?: string } = {}) {
    // The scheduler refuses the past, so book it in the future and then move the clock by editing the row.
    const future = new Date(Date.now() + 2 * 3_600_000);
    const local = future.toISOString().slice(0, 16);
    const r = await schedulePost({
      workspaceId,
      userId,
      clientRequestId: randomUUID(),
      text,
      localDateTime: local,
      timeZone: opts.timeZone ?? "UTC",
    });
    if (!r.ok) throw new Error(r.message);
    await setDue(r.variantId, dueInMs);
    return { postId: r.postId, variantId: r.variantId };
  }
  /** Move a scheduled variant's due time to now + ms (simulates the clock moving, without waiting). */
  async function setDue(variantId: string, ms: number) {
    await pool.query("update post_variants set scheduled_at = now() + make_interval(secs => $2::double precision), retry_at = null where id = $1", [
      variantId,
      ms / 1000,
    ]);
  }
  async function setRetryDue(variantId: string, ms: number) {
    await pool.query("update post_variants set retry_at = now() + make_interval(secs => $2::double precision) where id = $1", [variantId, ms / 1000]);
  }

  async function cleanup() {
    await pool.query("delete from workspaces where id = $1", [workspaceId]);
    await fake.stop();
    await (await queue.getQueueSender()).stop({ graceful: true });
    await pool.end();
  }

  return {
    fake, pool, workspaceId, userId, connectionId,
    queue, conns, schedule, mts, drafts: draftsMod, postNow, schedulePost, reschedule, seenFor, draft, seenOfDraft, moveDraft,
    publish, sweep, resolve, alerts, dispatch,
    variant, attempts, alertRows, jobs, createRecordCount, scheduled, setDue, setRetryDue, cleanup,
  };
}
