import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { Provider, PublishOutcome } from "@/providers/types";

// B3 on a real database (TEST_DATABASE_URL, migrated): the estimate is stored with the attempt when it succeeds (publish.ts, costFor), is NULL for every
// other platform and for attempts that did not succeed, and the monthly tile sums only this workspace's succeeded X attempts of this month.
// The "provider" below is a TEST DOUBLE that answers what it is told: it is not the X provider (which is NOT built), so nothing here says anything about X.
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("the stored estimate and the monthly tile (Postgres)", () => {
  let pool: Pool;
  let publishVariant: typeof import("@/worker/jobs/publish").publishVariant;
  let getXMonthSpend: typeof import("@/lib/x-spend").getXMonthSpend;
  type W = { id: string; user: string; xConn: string; bConn: string };
  let a: W;
  let b: W;
  let n = 0;
  let saveConnection: typeof import("@/lib/connections").saveConnection;

  async function newWorkspace(): Promise<W> {
    const id = (await pool.query("insert into workspaces (name) values ('b3') returning id")).rows[0].id as string;
    const user = (await pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [id, `${randomUUID()}@example.test`])).rows[0].id as string;
    const creds = { accessToken: "test-access", refreshToken: "test-refresh", accountId: `acct-${randomUUID()}`, accountLabel: "lbl" };
    const save = (platform: string) => saveConnection({ workspaceId: id, userId: user, platform, credentials: { ...creds, accountId: `${platform}-${randomUUID()}` } });
    return { id, user, xConn: await save("x"), bConn: await save("bluesky") };
  }

  const stub = (platform: string, outcome: PublishOutcome): Provider =>
    ({ platform, newPlatformKey: () => `k${++n}`, publish: async () => outcome, getStatus: async () => ({ state: "indeterminate", message: "test double" }), refresh: async () => ({ ok: false, code: "x", message: "x" }), validate: async () => ({ ok: false, code: "x", message: "x" }) }) as unknown as Provider;
  const ok = (): PublishOutcome => ({ outcome: "succeeded", externalPostId: `id${++n}`, externalUrl: `https://example.test/${n}` });

  /** A due variant on the given connection, published through the REAL worker path with a test-double provider. */
  async function run(w: W, conn: string, platform: string, text: string, outcome: PublishOutcome): Promise<{ variantId: string; attempt: Record<string, unknown> }> {
    const post = (await pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, gen_random_uuid(), $3) returning id", [w.id, w.user, text])).rows[0].id as string;
    const v = (await pool.query(
      "insert into post_variants (workspace_id, post_id, connection_id, body, status, scheduled_at, scheduled_timezone) values ($1, $2, $3, $4, 'scheduled', now() - interval '1 minute', 'UTC') returning id",
      [w.id, post, conn, text],
    )).rows[0].id as string;
    expect(await publishVariant(v, () => stub(platform, outcome))).toBe("claimed-and-finished");
    const attempt = (await pool.query("select * from publish_attempts where post_variant_id = $1 order by attempt_number desc limit 1", [v])).rows[0];
    return { variantId: v, attempt };
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.ENCRYPTION_KEY ||= randomBytes(32).toString("base64");
    process.env.ENCRYPTION_KEY_VERSION ||= "1";
    pool = (await import("@/lib/db")).getPool();
    saveConnection = (await import("@/lib/connections")).saveConnection;
    publishVariant = (await import("@/worker/jobs/publish")).publishVariant;
    getXMonthSpend = (await import("@/lib/x-spend")).getXMonthSpend;
    a = await newWorkspace();
    b = await newWorkspace();
  });
  afterAll(async () => {
    await pool.query("delete from workspaces where id = any($1)", [[a.id, b.id]]);
  });

  it("an X attempt that succeeds stores 15000 for plain text and 200000 for a link, each with its basis (rate@price day)", async () => {
    const plain = await run(a, a.xConn, "x", "Shipped the installer today.", ok());
    expect(plain.attempt).toMatchObject({ status: "succeeded", est_cost_micro_usd: 15000, cost_basis: "x_plain@2026-12-07" });
    const link = await run(a, a.xConn, "x", "read https://example.com/a", ok());
    expect(link.attempt).toMatchObject({ status: "succeeded", est_cost_micro_usd: 200000, cost_basis: "x_with_url@2026-12-07" });
  });
  it("Bluesky rows are written exactly as before: no estimate, no basis", async () => {
    const r = await run(a, a.bConn, "bluesky", "hello https://example.com", ok());
    expect(r.attempt).toMatchObject({ status: "succeeded", est_cost_micro_usd: null, cost_basis: null });
  });
  it("an X attempt that failed or is unknown has no estimate (X may or may not have billed it: not counted)", async () => {
    const f = await run(a, a.xConn, "x", "failing text", { outcome: "failed", code: "rejected", message: "no", retryable: false });
    expect(f.attempt).toMatchObject({ status: "failed", est_cost_micro_usd: null, cost_basis: null });
    const u = await run(a, a.xConn, "x", "unknown text", { outcome: "unknown", code: "timeout", message: "maybe" });
    expect(u.attempt).toMatchObject({ status: "unknown", est_cost_micro_usd: null, cost_basis: null });
  });
  it("the tile counts this workspace's succeeded X attempts of this month: 2 posts, 1 with a link, $0.215; another workspace and last month are not in it", async () => {
    await run(b, b.xConn, "x", "someone else's post", ok());
    const old = await run(a, a.xConn, "x", "an old post", ok());
    await pool.query("update publish_attempts set finished_at = now() - interval '40 days' where post_variant_id = $1", [old.variantId]);
    const t = await getXMonthSpend(a.id);
    expect(t).toMatchObject({ posts: 2, withLinks: 1, microUsd: 215000 });
    expect(t.sinceLabel).toMatch(/^1 [A-Z][a-z]{2}$/);
    expect(await getXMonthSpend(b.id)).toMatchObject({ posts: 1, withLinks: 0, microUsd: 15000 });
    const none = await newWorkspace();
    expect(await getXMonthSpend(none.id)).toMatchObject({ posts: 0, withLinks: 0, microUsd: 0 });
    await pool.query("delete from workspaces where id = $1", [none.id]);
  });
  it("the database itself refuses an estimate without its basis, a basis without an estimate, and a negative estimate", async () => {
    const r = await run(a, a.xConn, "x", "constraint probe", ok());
    const bad = (set: string) => pool.query(`update publish_attempts set ${set} where post_variant_id = $1`, [r.variantId]);
    await expect(bad("cost_basis = null")).rejects.toThrow(/publish_attempts_cost_pair/);
    await expect(bad("est_cost_micro_usd = null")).rejects.toThrow(/publish_attempts_cost_pair/);
    await expect(bad("est_cost_micro_usd = -1")).rejects.toThrow(/publish_attempts_cost_pair/);
    await expect(bad("est_cost_micro_usd = 0")).resolves.toBeDefined();
  });
});
