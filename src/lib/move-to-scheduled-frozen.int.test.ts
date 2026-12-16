import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { FROZEN_ERROR_CODES, FROZEN_SQL, NOT_FROZEN_ERROR_CODES } from "@/lib/move-to-scheduled";

// Test 39 (design 6d, rev 2 R2c): which attempts freeze a tab's text. Every row of the table is asserted through the REAL FROZEN_SQL on a real
// Postgres. The rule is an allowlist: a code nobody decided is NOT frozen, and this file fails on a code that is in neither list.
const url = process.env.TEST_DATABASE_URL;

describe("the two code lists (no database)", () => {
  it("are disjoint, and the codes frozen on purpose are exactly the two the design decided", () => {
    expect([...FROZEN_ERROR_CODES].sort()).toEqual(["not_found_after_unknown", "x_not_seen"]);
    expect(FROZEN_ERROR_CODES.filter((c) => (NOT_FROZEN_ERROR_CODES as readonly string[]).includes(c))).toEqual([]);
  });

  it("every code the M5 design names in table 6d is decided in one of the lists", () => {
    const decided = new Set<string>([...FROZEN_ERROR_CODES, ...NOT_FROZEN_ERROR_CODES]);
    for (const c of ["not_found_after_unknown", "x_not_seen", "confirmed_absent_by_user", "duplicate_of_earlier", "connection_expired", "auth_rejected", "auth_refreshed_resent", "refresh_unavailable_after_401"]) {
      expect(decided.has(c), c).toBe(true);
    }
  });

  it("the SQL names exactly the frozen codes", () => {
    for (const c of FROZEN_ERROR_CODES) expect(FROZEN_SQL).toContain(`'${c}'`);
    for (const c of NOT_FROZEN_ERROR_CODES) expect(FROZEN_SQL).not.toContain(`'${c}'`);
  });
});

describe.skipIf(!url)("FROZEN_SQL on a real database", () => {
  let pool: Pool;
  let ws: string;
  let user: string;
  let conn: string;
  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.ENCRYPTION_KEY ||= randomBytes(32).toString("base64");
    process.env.ENCRYPTION_KEY_VERSION ||= "1";
    pool = (await import("@/lib/db")).getPool();
    ws = (await pool.query("insert into workspaces (name) values ('t39') returning id")).rows[0].id as string;
    user = (await pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [ws, `${randomUUID()}@example.test`])).rows[0].id as string;
    conn = (
      await pool.query(
        `insert into connections (workspace_id, user_id, platform, external_account_id, account_label, access_token_enc, key_version)
         values ($1, $2, 'x', 'ext', 'lbl', 'c', 1) returning id`,
        [ws, user],
      )
    ).rows[0].id as string;
  });
  afterAll(async () => {
    await pool.query("delete from workspaces where id = $1", [ws]);
  });

  /** A fresh variant with the given attempts (in order); returns whether FROZEN_SQL says frozen. */
  async function frozenWith(attempts: Array<{ status: "started" | "succeeded" | "failed" | "unknown"; code?: string | null }>): Promise<boolean> {
    const post = (await pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, gen_random_uuid(), 'p') returning id", [ws, user])).rows[0].id as string;
    const v = (await pool.query("insert into post_variants (workspace_id, post_id, connection_id, body, status) values ($1, $2, $3, 'p', 'failed') returning id", [ws, post, conn])).rows[0].id as string;
    let n = 0;
    for (const a of attempts) {
      n += 1;
      await pool.query(
        "insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, error_code, external_post_id) values ($1, $2, $3, $4, $5, $6, $7)",
        [ws, v, n, `${v}:${n}`, a.status, a.code ?? null, a.status === "succeeded" ? "ext-post-id" : null],
      );
    }
    const r = await pool.query(`select ${FROZEN_SQL} as frozen from post_variants v where v.id = $1`, [v]);
    return r.rows[0].frozen as boolean;
  }

  it("a variant with no attempt is not frozen", async () => {
    expect(await frozenWith([])).toBe(false);
  });

  it.each(["started", "unknown", "succeeded"] as const)("an attempt with status %s freezes (it may be live)", async (status) => {
    expect(await frozenWith([{ status }])).toBe(true);
  });

  it.each([...FROZEN_ERROR_CODES])("a failed attempt with the code %s freezes", async (code) => {
    expect(await frozenWith([{ status: "failed", code }])).toBe(true);
  });

  it.each([...NOT_FROZEN_ERROR_CODES])("a failed attempt with the code %s does NOT freeze", async (code) => {
    expect(await frozenWith([{ status: "failed", code }])).toBe(false);
  });

  it.each(["unknown_timeout", "duplicate_content", "unknown_5xx"])("an unknown attempt with the code %s freezes (by its status)", async (code) => {
    expect(await frozenWith([{ status: "unknown", code }])).toBe(true);
  });

  it.each(["credits_depleted", "rate_limited", "validation", "totally_new_code_nobody_decided"])("an ordinary or never-decided failure code (%s) does not freeze", async (code) => {
    expect(await frozenWith([{ status: "failed", code }])).toBe(false);
  });

  it("an unrelated LATER failure (402 credits) leaves an earlier x_not_seen frozen", async () => {
    expect(
      await frozenWith([
        { status: "failed", code: "x_not_seen" },
        { status: "failed", code: "credits_depleted" },
      ]),
    ).toBe(true);
  });

  it("x_not_seen settled by a person (rewritten to confirmed_absent_by_user) is not frozen, and an earlier one rewritten too leaves a later x_not_seen frozen", async () => {
    expect(await frozenWith([{ status: "failed", code: "confirmed_absent_by_user" }])).toBe(false);
    expect(
      await frozenWith([
        { status: "failed", code: "confirmed_absent_by_user" },
        { status: "failed", code: "x_not_seen" },
      ]),
    ).toBe(true);
  });
});
