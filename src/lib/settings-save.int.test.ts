import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { saveTimeZone } from "@/lib/settings-save";

// M6 (S-146): saving the time zone on a real database. Skipped when TEST_DATABASE_URL is not set (CI sets it).
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("saving the time zone (Postgres)", () => {
  let p: Pipeline;
  let otherWs: string;
  let otherUser: string;
  beforeAll(async () => {
    for (const m of ["log", "warn", "info"] as const) vi.spyOn(console, m).mockImplementation(() => {});
    p = await setupPipeline();
    const o = await p.pool.query("insert into workspaces (name) values ('m6 tz other') returning id");
    otherWs = o.rows[0].id as string;
    const u = await p.pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [otherWs, `m6tz-${randomUUID()}@example.test`]);
    otherUser = u.rows[0].id as string;
  }, 60_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    if (otherWs) await p.pool.query("delete from workspaces where id = $1", [otherWs]);
    await p?.cleanup();
  }, 60_000);

  const tzOf = async (id: string) => (await p.pool.query("select timezone from users where id = $1", [id])).rows[0].timezone as string;
  const me = () => ({ userId: p.userId, workspaceId: p.workspaceId });

  it("saves a real zone for the signed-in user (the column the composer falls back to and the Week screen reads)", async () => {
    expect(await tzOf(p.userId)).toBe("UTC");
    expect(await saveTimeZone(me(), "Asia/Kolkata")).toBe(true);
    expect(await tzOf(p.userId)).toBe("Asia/Kolkata");
  });
  it("refuses a name that is not a zone and changes nothing", async () => {
    for (const bad of ["Mars/Olympus", "", "IST", "'; update users set timezone = 'x' --", null]) expect(await saveTimeZone(me(), bad)).toBe(false);
    expect(await tzOf(p.userId)).toBe("Asia/Kolkata");
  });
  it("cannot change anyone else's row, even with their user id (the workspace has to match too)", async () => {
    expect(await saveTimeZone({ userId: otherUser, workspaceId: p.workspaceId }, "Europe/London")).toBe(false);
    expect(await tzOf(otherUser)).toBe("UTC");
    expect(await saveTimeZone({ userId: p.userId, workspaceId: otherWs }, "Europe/London")).toBe(false);
    expect(await tzOf(p.userId)).toBe("Asia/Kolkata");
  });
  it("does not touch the zone a post was already scheduled in", async () => {
    const post = await p.pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, $3, 'tz test') returning id", [p.workspaceId, p.userId, randomUUID()]);
    const v = await p.pool.query(
      "insert into post_variants (workspace_id, post_id, connection_id, body, status, scheduled_at, scheduled_timezone) values ($1, $2, $3, 'tz test', 'scheduled', now() + interval '2 days', 'America/New_York') returning id",
      [p.workspaceId, post.rows[0].id, p.connectionId],
    );
    expect(await saveTimeZone(me(), "Europe/London")).toBe(true);
    expect((await p.pool.query("select scheduled_timezone from post_variants where id = $1", [v.rows[0].id])).rows[0].scheduled_timezone).toBe("America/New_York");
  });
});
