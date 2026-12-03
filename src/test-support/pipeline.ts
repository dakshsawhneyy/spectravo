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
  const postNowMod = await import("@/lib/post-now");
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

  /** A scheduled variant, due `dueInMs` from now (negative = it was due that long ago). Goes through the real schedulePost. */
  async function scheduled(text = "scheduled post", dueInMs = 3_600_000, opts: { timeZone?: string } = {}) {
    // schedulePost refuses the past, so book it in the future and then move the clock by editing the row.
    const future = new Date(Date.now() + 2 * 3_600_000);
    const local = future.toISOString().slice(0, 16);
    const r = await schedule.schedulePost({
      workspaceId,
      userId,
      connectionId,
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
    queue, conns, schedule, postNow: postNowMod.postNow, publish, sweep, resolve, alerts, dispatch,
    variant, attempts, alertRows, jobs, createRecordCount, scheduled, setDue, setRetryDue, cleanup,
  };
}
