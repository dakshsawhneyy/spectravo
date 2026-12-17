import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { FROZEN_ERROR_CODES, FROZEN_SQL, NOT_FROZEN_ERROR_CODES } from "@/lib/move-to-scheduled";
import { ABSENT_BY_USER_CODE, NOT_SEEN_CODE, settleNotSeenAsAbsent } from "@/lib/absent-by-user";

// Test 39, second half (design 6d; S-135 F6): a person's "It is not there" rewrites EVERY earlier `x_not_seen` attempt of the variant to
// `confirmed_absent_by_user` in the caller's transaction, so the tab stops being frozen. Before this existed an X tab that ended
// `x_not_seen` had no way out. Real Postgres (TEST_DATABASE_URL); the screen that calls it is A5/B1 and is not built yet.
const url = process.env.TEST_DATABASE_URL;

describe("the two codes it uses are the ones the freeze rule knows", () => {
  it("x_not_seen freezes, confirmed_absent_by_user does not", () => {
    expect((FROZEN_ERROR_CODES as readonly string[]).includes(NOT_SEEN_CODE)).toBe(true);
    expect((NOT_FROZEN_ERROR_CODES as readonly string[]).includes(ABSENT_BY_USER_CODE)).toBe(true);
  });
});

describe.skipIf(!url)("settleNotSeenAsAbsent on a real database", () => {
  let pool: Pool;
  let ws: string;
  let otherWs: string;

  type Seed = { variantId: string };
  async function newWorkspace(): Promise<{ id: string; user: string; conn: string }> {
    const id = (await pool.query("insert into workspaces (name) values ('t39b') returning id")).rows[0].id as string;
    const user = (await pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [id, `${randomUUID()}@example.test`])).rows[0].id as string;
    const conn = (
      await pool.query(
        `insert into connections (workspace_id, user_id, platform, external_account_id, account_label, access_token_enc, key_version)
         values ($1, $2, 'x', 'ext', 'lbl', 'c', 1) returning id`,
        [id, user],
      )
    ).rows[0].id as string;
    return { id, user, conn };
  }
  let a: { id: string; user: string; conn: string };
  let b: { id: string; user: string; conn: string };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.ENCRYPTION_KEY ||= randomBytes(32).toString("base64");
    process.env.ENCRYPTION_KEY_VERSION ||= "1";
    pool = (await import("@/lib/db")).getPool();
    a = await newWorkspace();
    b = await newWorkspace();
    ws = a.id;
    otherWs = b.id;
  });
  afterAll(async () => {
    await pool.query("delete from workspaces where id = any($1)", [[a.id, b.id]]);
  });

  async function seed(w: { id: string; user: string; conn: string }, codes: Array<{ status?: "failed" | "unknown"; code: string }>): Promise<Seed> {
    const post = (await pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, gen_random_uuid(), 'p') returning id", [w.id, w.user])).rows[0].id as string;
    const v = (await pool.query("insert into post_variants (workspace_id, post_id, connection_id, body, status) values ($1, $2, $3, 'p', 'failed') returning id", [w.id, post, w.conn])).rows[0].id as string;
    let n = 0;
    for (const c of codes) {
      n += 1;
      await pool.query("insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, error_code) values ($1, $2, $3, $4, $5, $6)", [w.id, v, n, `${v}:${n}`, c.status ?? "failed", c.code]);
    }
    return { variantId: v };
  }
  const codesOf = async (variantId: string) => (await pool.query("select error_code from publish_attempts where post_variant_id = $1 order by attempt_number", [variantId])).rows.map((r) => r.error_code as string);
  const frozen = async (variantId: string) => (await pool.query(`select ${FROZEN_SQL} as f from post_variants v where v.id = $1`, [variantId])).rows[0].f as boolean;

  async function settle(workspaceId: string, variantId: string): Promise<number> {
    const client = await pool.connect();
    try {
      await client.query("begin");
      const n = await settleNotSeenAsAbsent(client, { workspaceId, variantId });
      await client.query("commit");
      return n;
    } finally {
      client.release();
    }
  }

  it("every earlier x_not_seen attempt of the variant is rewritten, a later unrelated failure is left alone, and the tab is no longer frozen", async () => {
    const s = await seed(a, [{ code: "x_not_seen" }, { code: "credits_depleted" }, { code: "x_not_seen" }]);
    expect(await frozen(s.variantId)).toBe(true);
    expect(await settle(a.id, s.variantId)).toBe(2);
    expect(await codesOf(s.variantId)).toEqual(["confirmed_absent_by_user", "credits_depleted", "confirmed_absent_by_user"]);
    expect(await frozen(s.variantId)).toBe(false);
  });

  it("only that variant: another variant in the same workspace stays frozen with its x_not_seen", async () => {
    const mine = await seed(a, [{ code: "x_not_seen" }]);
    const neighbour = await seed(a, [{ code: "x_not_seen" }, { code: "x_not_seen" }]);
    expect(await settle(a.id, mine.variantId)).toBe(1);
    expect(await codesOf(neighbour.variantId)).toEqual(["x_not_seen", "x_not_seen"]);
    expect(await frozen(neighbour.variantId)).toBe(true);
  });

  it("only that workspace: the right variant id with another workspace's id changes nothing", async () => {
    const s = await seed(a, [{ code: "x_not_seen" }]);
    expect(await settle(otherWs, s.variantId)).toBe(0);
    expect(await codesOf(s.variantId)).toEqual(["x_not_seen"]);
    expect(await frozen(s.variantId)).toBe(true);
    // and another workspace's own variants are not reached by a call for this workspace
    const theirs = await seed(b, [{ code: "x_not_seen" }]);
    expect(await settle(ws, theirs.variantId)).toBe(0);
    expect(await codesOf(theirs.variantId)).toEqual(["x_not_seen"]);
  });

  it("only x_not_seen is rewritten: other codes, and an attempt that is still unknown, are untouched", async () => {
    const s = await seed(a, [{ code: "not_found_after_unknown" }, { code: "duplicate_of_earlier" }, { status: "unknown", code: "x_not_seen" }]);
    expect(await settle(a.id, s.variantId)).toBe(0);
    expect(await codesOf(s.variantId)).toEqual(["not_found_after_unknown", "duplicate_of_earlier", "x_not_seen"]);
  });

  it("it joins the caller's transaction: a rollback puts the attempts back", async () => {
    const s = await seed(a, [{ code: "x_not_seen" }]);
    const client = await pool.connect();
    try {
      await client.query("begin");
      expect(await settleNotSeenAsAbsent(client, { workspaceId: a.id, variantId: s.variantId })).toBe(1);
      await client.query("rollback");
    } finally {
      client.release();
    }
    expect(await codesOf(s.variantId)).toEqual(["x_not_seen"]);
    expect(await frozen(s.variantId)).toBe(true);
  });

  it("run twice it is harmless (the second time there is nothing left to rewrite)", async () => {
    const s = await seed(a, [{ code: "x_not_seen" }]);
    expect(await settle(a.id, s.variantId)).toBe(1);
    expect(await settle(a.id, s.variantId)).toBe(0);
    expect(await codesOf(s.variantId)).toEqual(["confirmed_absent_by_user"]);
  });
});
