// S-188: the one extra read of the calendar, the date a login ends (Postgres). Skipped when TEST_DATABASE_URL is not set (CI sets it).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { loadLoginEnds } from "@/lib/week-view-load";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("the login-end date the calendar reads (Postgres)", () => {
  let p: Pipeline;
  let otherWs = "";

  beforeAll(async () => {
    for (const m of ["log", "warn", "info"] as const) vi.spyOn(console, m).mockImplementation(() => {});
    p = await setupPipeline();
    const add = (ws: string, user: string, platform: string, hard: Date | null, status = "active") =>
      p.pool.query(
        `insert into connections (workspace_id, user_id, platform, external_account_id, account_label, access_token_enc, key_version, status, hard_expires_at)
         values ($1, $2, $3, $4, 'demo', 'FIXTURE-NOT-A-TOKEN', 1, $5, $6)`,
        [ws, user, platform, `demo-${randomUUID()}`, status, hard],
      );
    await add(p.workspaceId, p.userId, "linkedin", new Date("2026-12-19T08:30:00Z"));
    await add(p.workspaceId, p.userId, "x", new Date("2026-12-25T08:30:00Z")); // X has no date a person must act on: it is not read
    const o = await p.pool.query("insert into workspaces (name) values ('s188 other') returning id");
    otherWs = o.rows[0].id as string;
    const u = await p.pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [otherWs, `o-${randomUUID()}@example.test`]);
    await add(otherWs, u.rows[0].id as string, "linkedin", new Date("2026-12-01T00:00:00Z"), "expired");
  }, 60_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    if (otherWs) await p.pool.query("delete from workspaces where id = $1", [otherWs]);
    await p?.cleanup();
  }, 60_000);

  it("returns the LinkedIn login of THIS workspace: platform, status and the date, nothing else (never a token)", async () => {
    const ends = await loadLoginEnds(p.workspaceId);
    expect(ends).toEqual([{ platform: "linkedin", status: "active", hardExpiresAt: new Date("2026-12-19T08:30:00Z") }]);
    expect(Object.keys(ends[0]).sort()).toEqual(["hardExpiresAt", "platform", "status"]);
  });

  it("another workspace's login is never returned (and ours is never returned to it)", async () => {
    const theirs = await loadLoginEnds(otherWs);
    expect(theirs).toEqual([{ platform: "linkedin", status: "expired", hardExpiresAt: new Date("2026-12-01T00:00:00Z") }]);
    expect(await loadLoginEnds(randomUUID())).toEqual([]);
  });

  it("a login with no stored date comes back with a null date (the calendar then shows nothing: it never invents one)", async () => {
    await p.pool.query("update connections set hard_expires_at = null where workspace_id = $1 and platform = 'linkedin'", [p.workspaceId]);
    expect(await loadLoginEnds(p.workspaceId)).toEqual([{ platform: "linkedin", status: "active", hardExpiresAt: null }]);
  });
});
