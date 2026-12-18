import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { adoptBrowserTimeZone, saveTimeZone } from "@/lib/settings-save";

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

  // S-157 (Daksh approved 18 Dec): the first sign-in takes the browser's zone, once, only for an account that has never saved one.
  // A brand new account, as the installer creates it: schema default, nothing saved. (They live in the "other" workspace, which is deleted after.)
  const fresh = async () => {
    const u = await p.pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [otherWs, `m6adopt-${randomUUID()}@example.test`]);
    return { userId: u.rows[0].id as string, workspaceId: otherWs };
  };

  it("a new account (schema default, never saved) takes the browser's zone", async () => {
    const who = await fresh();
    expect(await tzOf(who.userId)).toBe("UTC");
    expect(await adoptBrowserTimeZone(who, "Asia/Kolkata")).toBe(true);
    expect(await tzOf(who.userId)).toBe("Asia/Kolkata");
  });
  it("shows an old spelling the browser may report under its current name", async () => {
    const who = await fresh();
    expect(await adoptBrowserTimeZone(who, "Asia/Calcutta")).toBe(true);
    expect(await tzOf(who.userId)).toBe("Asia/Kolkata");
  });
  it("never overwrites a zone the person chose in Settings (not another zone, and not even UTC)", async () => {
    const a = await fresh();
    expect(await saveTimeZone(a, "Europe/London")).toBe(true);
    expect(await adoptBrowserTimeZone(a, "Asia/Kolkata")).toBe(false);
    expect(await tzOf(a.userId)).toBe("Europe/London");
    const b = await fresh();
    expect(await saveTimeZone(b, "UTC")).toBe(true); // chose UTC on purpose
    expect(await adoptBrowserTimeZone(b, "Asia/Kolkata")).toBe(false);
    expect(await tzOf(b.userId)).toBe("UTC");
  });
  it("takes the zone only once: a second offer from another browser changes nothing", async () => {
    const who = await fresh();
    expect(await adoptBrowserTimeZone(who, "Asia/Kolkata")).toBe(true);
    expect(await adoptBrowserTimeZone(who, "America/New_York")).toBe(false);
    expect(await tzOf(who.userId)).toBe("Asia/Kolkata");
  });
  it("a name that is not a zone is ignored, and so are UTC and an abbreviation", async () => {
    const who = await fresh();
    for (const bad of ["Mars/Olympus", "", "IST", "EST", "'; update users set timezone = 'x' --", null, undefined, 42, "UTC", "a".repeat(200)]) {
      expect(await adoptBrowserTimeZone(who, bad), String(bad)).toBe(false);
    }
    expect(await tzOf(who.userId)).toBe("UTC");
    // and the account can still take a good one afterwards (a bad value did not use up the chance)
    expect(await adoptBrowserTimeZone(who, "Asia/Tokyo")).toBe(true);
  });
  it("cannot change anyone else's row: the workspace has to match too", async () => {
    const who = await fresh();
    expect(await adoptBrowserTimeZone({ userId: who.userId, workspaceId: p.workspaceId }, "Asia/Kolkata")).toBe(false);
    expect(await tzOf(who.userId)).toBe("UTC");
  });
  it("taking the browser's zone does not count as saving: Settings can still be saved, and a later offer after that is refused", async () => {
    const who = await fresh();
    expect(await adoptBrowserTimeZone(who, "Asia/Kolkata")).toBe(true);
    expect(await saveTimeZone(who, "Europe/Paris")).toBe(true);
    expect(await adoptBrowserTimeZone(who, "Asia/Kolkata")).toBe(false);
    expect(await tzOf(who.userId)).toBe("Europe/Paris");
  });
});
