// Shared setup for the A6 "whole stack" tests (M5a slice A6, design section 10): a real Postgres, REAL worker processes (src/worker/index.ts, with its
// real pg-boss queue, sweeper, resolver, alert loop and health job), FakeLinkedIn over HTTP, and a fake Discord endpoint that the workers' alert loop
// really delivers to. The test process only plays the person (drafts, clicks, a clock moved by editing rows); everything that sends is the worker.
// Test-only. Nothing here reaches a real LinkedIn: FakeLinkedIn and the alert endpoint listen on 127.0.0.1.
import { randomUUID } from "node:crypto";
import { FakeAlertEndpoint } from "@/test-support/fake-alert-endpoint";
import { FakeLinkedIn } from "@/test-support/fake-linkedin";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { startWorker, type WorkerProcess } from "@/test-support/worker-process";

export type Stack = Awaited<ReturnType<typeof setupStack>>;

export async function setupStack() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL is not set");
  // No real channel can exist: an alert row is only written when a channel is configured, and the channel is the fake endpoint below.
  delete process.env.NTFY_TOPIC;
  const alerts = new FakeAlertEndpoint();
  await alerts.start();
  process.env.DISCORD_WEBHOOK_URL = alerts.webhookUrl;
  const p: Pipeline = await setupPipeline();
  const li = new FakeLinkedIn();
  await li.start();
  process.env.LINKEDIN_BASE_URL = li.url;
  const token = li.issueToken();

  async function login(over: { hardEndsInMs?: number } = {}) {
    const saved = await p.conns.saveOAuthConnection({
      workspaceId: p.workspaceId,
      userId: p.userId,
      platform: "linkedin",
      credentials: { accessToken: token, refreshToken: "", accountId: li.account.sub, accountLabel: li.account.name },
      tokenExpiresAt: new Date(Date.now() + (over.hardEndsInMs ?? 5_184_000_000)),
      hardExpiresAt: new Date(Date.now() + (over.hardEndsInMs ?? 5_184_000_000)),
      scopes: "openid profile w_member_social",
      refreshTokenOptional: true,
    });
    if (!saved.ok) throw new Error(`connection not saved: ${saved.reason}`);
    return saved.connectionId;
  }
  const liConnection = await login();
  // Real workers deliver EVERY pending alert in the database to the fake endpoint, other test files' leftovers included: close those first, so
  // that "delivered once" is judged on this file's own alerts.
  await p.pool.query("update alerts set status = 'sent' where workspace_id <> $1 and status = 'pending'", [p.workspaceId]);

  const running: WorkerProcess[] = [];
  /** A real worker process. Its alert channel is the fake endpoint and its LinkedIn is FakeLinkedIn. */
  function worker(extraEnv: Record<string, string | undefined> = {}): WorkerProcess {
    const w = startWorker({
      DATABASE_URL: url,
      ENCRYPTION_KEY_VERSION: "1",
      BLUESKY_SERVICE_URL: p.fake.url,
      LINKEDIN_BASE_URL: li.url,
      DISCORD_WEBHOOK_URL: alerts.webhookUrl,
      NTFY_TOPIC: "",
      ...extraEnv,
    });
    running.push(w);
    return w;
  }
  async function killWorkers() {
    while (running.length) await running.pop()!.kill9();
  }
  async function until(what: string, fn: () => Promise<boolean> | boolean, timeoutMs = 45_000) {
    const t0 = Date.now();
    while (!(await fn())) {
      if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for: ${what}`);
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  /** A LinkedIn post due now through the real draft + moveToScheduled path (a pg-boss job is queued). Bluesky is left out of it. */
  async function postNow(text: string, connectionId: string = liConnection) {
    const d = await p.draft(text, [{ platform: "bluesky", linked: true, included: false }]);
    const r = await p.moveDraft(d.postId, { kind: "now" });
    if (!r.ok) throw new Error(`not scheduled: ${JSON.stringify(r)}`);
    return { postId: d.postId, variantId: await variantOf(d.postId, connectionId) };
  }
  async function variantOf(postId: string, connectionId: string = liConnection) {
    const v = await p.pool.query("select id from post_variants where workspace_id = $1 and post_id = $2 and connection_id = $3", [p.workspaceId, postId, connectionId]);
    if (v.rowCount !== 1) throw new Error("no LinkedIn variant");
    return v.rows[0].id as string;
  }
  /** A LinkedIn post booked for `dueInMs` from now (negative = it was due that long ago), through the real scheduler, then the clock is moved by editing the row. */
  async function postDue(text: string, dueInMs: number) {
    const future = new Date(Date.now() + 2 * 3_600_000);
    const d = await p.draft(text, [{ platform: "bluesky", linked: true, included: false }]);
    const r = await p.moveDraft(d.postId, { kind: "local", localDateTime: future.toISOString().slice(0, 16), timeZone: "UTC" });
    if (!r.ok) throw new Error(`not scheduled: ${JSON.stringify(r)}`);
    const variantId = await variantOf(d.postId);
    await p.setDue(variantId, dueInMs);
    return { postId: d.postId, variantId };
  }
  /** Make the attempt `ms` old by the database clock (the human-check gate reads the DATABASE, so this is how time passes). */
  async function age(attemptId: string, ms: number) {
    await p.pool.query("update publish_attempts set started_at = now() - make_interval(secs => $2::double precision), finished_at = now() - make_interval(secs => $3::double precision) where id = $1", [attemptId, (ms + 1000) / 1000, ms / 1000]);
  }
  /** Every message the workers delivered that mentions `needle` (the post's own words, which the alert quotes). */
  const delivered = (needle: string) => alerts.received.filter((m) => JSON.stringify(m.body).includes(needle));
  const alertKinds = async (variantId: string) => (await p.alertRows(variantId)).map((a) => a.kind as string);
  const posts = (text: string) => li.postsWithText(text).length;
  /** Requests FakeLinkedIn got for `/rest/posts` carrying exactly this text. */
  const sentFor = (text: string) => li.requests.filter((r) => r.method === "POST" && r.url.split("?")[0] === "/rest/posts" && r.body.includes(JSON.stringify(text).slice(1, -1))).length;
  const tag = () => randomUUID().slice(0, 8);
  /** Put the workspace back to "one active LinkedIn login, no post, no alert, no queued job", so a test starts from a known state. */
  async function reset() {
    await killWorkers();
    await p.pool.query("delete from pgboss.job where name = 'publish-variant' and data->>'variantId' in (select id::text from post_variants where workspace_id = $1)", [p.workspaceId]);
    await p.pool.query("update post_variants set status = 'cancelled', retry_at = null where workspace_id = $1 and status not in ('draft', 'cancelled')", [p.workspaceId]);
    await p.pool.query("delete from alerts where workspace_id = $1", [p.workspaceId]);
    await login();
    alerts.received.length = 0;
    li.requests.length = 0;
    li.postQueue = [];
    li.hook = null;
  }

  async function cleanup() {
    await killWorkers();
    // a queued job of ours must not outlive the test file (a later file's worker would find it)
    await p.pool.query("delete from pgboss.job where name = 'publish-variant' and data->>'variantId' in (select id::text from post_variants where workspace_id = $1)", [p.workspaceId]);
    delete process.env.DISCORD_WEBHOOK_URL;
    delete process.env.LINKEDIN_BASE_URL;
    await li.stop();
    await alerts.stop();
    await p.cleanup();
  }

  return { p, li, alerts, token, liConnection, login, worker, killWorkers, until, sleep, postNow, postDue, variantOf, age, delivered, alertKinds, posts, sentFor, tag, reset, cleanup };
}
