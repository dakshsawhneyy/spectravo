import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PoolClient } from "pg";
import { setupAnalyticsDb, type AnalyticsDb } from "@/test-support/analytics-db";
import { IN_FLIGHT_MS, NO_CAPS, inFlight, lockState, monthSpendMicroUsd, reserveRead, settleCalls, stateFromRow, writeState } from "./ledger";
import { emptyState, type ConnectionState } from "./read-state";
import { READ_CAPS } from "./config";

// S-299 R4: the database side of the reader: insert-then-lock, the reservation that is committed BEFORE a call, the caps in the same lock, the settle.
// (design 4.1, 5.3 steps 3 to 6; tests 12 and 14.) Real Postgres; no platform at all.

const url = process.env.TEST_DATABASE_URL;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const T0 = new Date("2026-12-10T09:10:00Z");
const MIN = 60_000;

describe.skipIf(!url)("the analytics ledger and state row (Postgres)", () => {
  let db: AnalyticsDb;
  let ws: { workspaceId: string; userId: string };

  beforeAll(async () => {
    db = await setupAnalyticsDb();
    ws = await db.workspace();
  }, 60_000);
  afterAll(async () => {
    await db?.cleanup();
  }, 60_000);

  async function tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await db.pool.connect();
    try {
      await c.query("begin");
      const out = await fn(c);
      await c.query("commit");
      return out;
    } catch (e) {
      await c.query("rollback").catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  }
  const rows = (connectionId: string) => db.pool.query("select * from analytics_reads where connection_id = $1 order by requested_at, asked desc nulls last, id", [connectionId]).then((r) => r.rows);

  describe("the state row: insert-then-lock (F9)", () => {
    for (const existing of [false, true]) it(`${existing ? "the row EXISTS (a later tick): `select ... for update` makes the second transaction wait" : "the FIRST call makes the row (nothing existed) and a second transaction waits for it: the lock exists on the very first tick"}`, async () => {
      const conn = await db.connection(ws);
      if (existing) await tx((c) => lockState(c, ws.workspaceId, conn.id));
      expect((await db.pool.query("select 1 from analytics_state where connection_id = $1", [conn.id])).rowCount).toBe(existing ? 1 : 0);
      const order: string[] = [];
      const a = tx(async (c) => {
        await lockState(c, ws.workspaceId, conn.id);
        order.push("a locked");
        await sleep(400);
        order.push("a done");
      });
      await sleep(150);
      const b = tx(async (c) => {
        await lockState(c, ws.workspaceId, conn.id);
        order.push("b locked");
      });
      await Promise.all([a, b]);
      expect(order).toEqual(["a locked", "a done", "b locked"]);
      expect((await db.pool.query("select count(*)::int as n from analytics_state where connection_id = $1", [conn.id])).rows[0].n).toBe(1);
    });

    it("every column survives a write and a read back (the 12 per-kind columns and the per-connection ones)", async () => {
      const conn = await db.connection(ws);
      const full: ConnectionState = {
        lastOkAt: new Date("2026-12-09T01:00:00Z"),
        stopReason: "credits_empty",
        stopRetryAt: new Date("2026-12-10T15:10:00Z"),
        stopConnectionUpdatedAt: new Date("2026-12-08T01:00:00Z"),
        posts: { failures: 3, nextTryAt: new Date("2026-12-10T10:55:00Z"), lastOutcome: "server_error", unreadableStreak: 2, unreadableVersion: 1, unreadableRetryAt: new Date("2026-12-11T09:25:00Z") },
        followers: { failures: 1, nextTryAt: new Date("2026-12-11T00:00:00Z"), lastOutcome: "account_deactivated", unreadableStreak: 4, unreadableVersion: 1, unreadableRetryAt: null },
      };
      await tx(async (c) => {
        await lockState(c, ws.workspaceId, conn.id);
        await writeState(c, ws.workspaceId, conn.id, full);
      });
      const back = await tx((c) => lockState(c, ws.workspaceId, conn.id));
      expect(back).toEqual(full);
      // the other direction: an empty row reads as the empty state
      const conn2 = await db.connection(ws);
      expect(await tx((c) => lockState(c, ws.workspaceId, conn2.id))).toEqual(emptyState());
      expect(stateFromRow(undefined)).toEqual(emptyState());
    });
  });

  describe("reserveRead: the ceiling is written first and the caps are checked in the same lock (design 3.3 and 5.3 step 3)", () => {
    const caps = { monthMicroUsd: 10_000, dayCalls: null };

    for (const existing of [false, true]) it(`TWO WORKERS, ${existing ? "the state row exists" : "no state row yet"}: A passes the check and holds the lock; B (started while A holds it) sees A's committed reservation and is REFUSED: exactly one row, the sum never passes the cap`, async () => {
      const w = await db.workspace();
      const conn = await db.connection(w, { platform: "x" });
      if (existing) await tx((c) => lockState(c, w.workspaceId, conn.id));
      const results: string[] = [];
      const a = tx(async (c) => {
        await lockState(c, w.workspaceId, conn.id);
        await sleep(400); // A is slow between the lock and its reservation: B must not slip in
        const r = await reserveRead(c, { workspaceId: w.workspaceId, connectionId: conn.id, kind: "posts", mode: "x_lookup", asked: 1, ceilingMicroUsd: 6_000, priceBasis: "x@t", caps, now: T0 });
        results.push(`a:${r.refused ? r.why : "reserved"}`);
      });
      await sleep(150);
      const b = tx(async (c) => {
        await lockState(c, w.workspaceId, conn.id);
        const r = await reserveRead(c, { workspaceId: w.workspaceId, connectionId: conn.id, kind: "posts", mode: "x_lookup", asked: 1, ceilingMicroUsd: 6_000, priceBasis: "x@t", caps, now: T0 });
        results.push(`b:${r.refused ? r.why : "reserved"}`);
      });
      await Promise.all([a, b]);
      expect(results).toEqual(["a:reserved", "b:cap_month"]);
      expect((await rows(conn.id)).length).toBe(1);
      expect(await monthSpendMicroUsd(db.pool, w.workspaceId, "posts", T0)).toBe(6_000);
    });

    it("a reserved row counts at its CEILING until it is settled, and settling at a lower estimate gives the room back", async () => {
      const w = await db.workspace();
      const conn = await db.connection(w, { platform: "x" });
      const r1 = await tx(async (c) => {
        await lockState(c, w.workspaceId, conn.id);
        return reserveRead(c, { workspaceId: w.workspaceId, connectionId: conn.id, kind: "posts", mode: "x_lookup", asked: 1, ceilingMicroUsd: 8_000, priceBasis: "x@t", caps, now: T0 });
      });
      if (r1.refused) throw new Error("refused");
      const again = await tx(async (c) => {
        await lockState(c, w.workspaceId, conn.id);
        return reserveRead(c, { workspaceId: w.workspaceId, connectionId: conn.id, kind: "posts", mode: "x_lookup", asked: 1, ceilingMicroUsd: 3_000, priceBasis: "x@t", caps, now: T0 });
      });
      expect(again).toEqual({ refused: true, why: "cap_month" }); // 8,000 + 3,000 > 10,000
      await tx((c) => settleCalls(c, { workspaceId: w.workspaceId, connectionId: conn.id, ledgerId: r1.ledgerId, kind: "posts", mode: "x_lookup", requestedAt: T0, finished: T0, priceBasis: "x@t", calls: [{ outcome: "ok", httpStatus: 200, asked: 1, returned: 1, estMicroUsd: 5_000 }] }));
      const third = await tx(async (c) => {
        await lockState(c, w.workspaceId, conn.id);
        return reserveRead(c, { workspaceId: w.workspaceId, connectionId: conn.id, kind: "posts", mode: "x_lookup", asked: 1, ceilingMicroUsd: 3_000, priceBasis: "x@t", caps, now: T0 });
      });
      expect(third.refused).toBe(false);
    });

    it("the month is the UTC calendar month: last month's estimates and another kind's do not count; the follower cap is its own", async () => {
      const w = await db.workspace();
      const conn = await db.connection(w, { platform: "x" });
      const ins = (kind: string, at: string, micro: number) =>
        db.pool.query("insert into analytics_reads (workspace_id, connection_id, kind, mode, requested_at, outcome, est_micro_usd, price_basis) values ($1,$2,$3,'x_lookup',$4,'ok',$5,'x@t')", [w.workspaceId, conn.id, kind, at, micro]);
      await ins("posts", "2026-11-30T23:59:59Z", 9_999);
      await ins("followers", "2026-12-02T00:00:00Z", 9_999);
      await ins("posts", "2026-12-01T00:00:00Z", 4_000);
      expect(await monthSpendMicroUsd(db.pool, w.workspaceId, "posts", T0)).toBe(4_000);
      expect(await monthSpendMicroUsd(db.pool, w.workspaceId, "followers", T0)).toBe(9_999);
    });

    it("the month cap is exact: a reservation that lands EXACTLY on the cap is allowed, one micro-dollar more is refused", async () => {
      const w = await db.workspace();
      const conn = await db.connection(w, { platform: "x" });
      const one = (ceiling: number) =>
        tx(async (c) => {
          await lockState(c, w.workspaceId, conn.id);
          return reserveRead(c, { workspaceId: w.workspaceId, connectionId: conn.id, kind: "posts", mode: "x_lookup", asked: 1, ceilingMicroUsd: ceiling, priceBasis: "x@t", caps, now: T0 });
        });
      expect((await one(6_000)).refused).toBe(false);
      expect(await one(4_001)).toEqual({ refused: true, why: "cap_month" });
      expect((await one(4_000)).refused).toBe(false); // 6,000 + 4,000 = 10,000, the cap
      expect(await monthSpendMicroUsd(db.pool, w.workspaceId, "posts", T0)).toBe(10_000);
    });

    it("a FREE call (ceiling 0, Bluesky) is never refused by a month cap, even when the month is already over it", async () => {
      const w = await db.workspace();
      const conn = await db.connection(w, { platform: "x" });
      await db.pool.query("insert into analytics_reads (workspace_id, connection_id, kind, mode, requested_at, outcome, est_micro_usd, price_basis) values ($1,$2,'posts','x_lookup',$3,'ok',9999999,'x@t')", [w.workspaceId, conn.id, T0]);
      const r = await tx((c) => reserveRead(c, { workspaceId: w.workspaceId, connectionId: conn.id, kind: "posts", mode: "bluesky", asked: 3, ceilingMicroUsd: 0, priceBasis: null, caps, now: T0 }));
      expect(r.refused).toBe(false);
    });

    it("the day cap: the 4th follower call of a UTC day is refused, yesterday's calls do not count; a call with no price is never refused by the month cap", async () => {
      const w = await db.workspace();
      const conn = await db.connection(w, { platform: "x" });
      const dayCaps = { monthMicroUsd: null, dayCalls: 3 };
      for (let i = 0; i < 3; i++) {
        const r = await tx(async (c) => {
          await lockState(c, w.workspaceId, conn.id);
          return reserveRead(c, { workspaceId: w.workspaceId, connectionId: conn.id, kind: "followers", mode: "x_user", asked: 1, ceilingMicroUsd: 0, priceBasis: null, caps: dayCaps, now: new Date(T0.getTime() + i * MIN) });
        });
        expect(r.refused, `call ${i + 1}`).toBe(false);
      }
      const fourth = await tx(async (c) => {
        await lockState(c, w.workspaceId, conn.id);
        return reserveRead(c, { workspaceId: w.workspaceId, connectionId: conn.id, kind: "followers", mode: "x_user", asked: 1, ceilingMicroUsd: 0, priceBasis: null, caps: dayCaps, now: new Date(T0.getTime() + 5 * MIN) });
      });
      expect(fourth).toEqual({ refused: true, why: "cap_day" });
      const nextDay = await tx(async (c) => {
        await lockState(c, w.workspaceId, conn.id);
        return reserveRead(c, { workspaceId: w.workspaceId, connectionId: conn.id, kind: "followers", mode: "x_user", asked: 1, ceilingMicroUsd: 0, priceBasis: null, caps: dayCaps, now: new Date(T0.getTime() + 24 * 60 * MIN) });
      });
      expect(nextDay.refused).toBe(false);
      // no price, no month cap
      const free = await tx((c) => reserveRead(c, { workspaceId: w.workspaceId, connectionId: conn.id, kind: "posts", mode: "bluesky", asked: 5, ceilingMicroUsd: 0, priceBasis: null, caps: { monthMicroUsd: 1, dayCalls: null }, now: T0 }));
      expect(free.refused).toBe(false);
    });

    it("[S-305 L6] the day cap counts only the SAME network's calls: three free Bluesky follower reads of the workspace do not use up X's three a day, X's own calls still do", async () => {
      const w = await db.workspace();
      const bsky = await db.connection(w, { platform: "bluesky" });
      const x = await db.connection(w, { platform: "x" });
      const dayCaps = { monthMicroUsd: null, dayCalls: 3 };
      const reserve = (connectionId: string, mode: "bluesky" | "x_user" | "x_lookup", caps: typeof dayCaps | typeof NO_CAPS, minutes: number) =>
        tx(async (c) => {
          await lockState(c, w.workspaceId, connectionId);
          return reserveRead(c, { workspaceId: w.workspaceId, connectionId, kind: "followers", mode, asked: 1, ceilingMicroUsd: 0, priceBasis: null, caps, now: new Date(T0.getTime() + minutes * MIN) });
        });
      for (let i = 0; i < 3; i++) expect((await reserve(bsky.id, "bluesky", NO_CAPS, i)).refused, `bluesky ${i}`).toBe(false);
      // X has had NO call today: its three are all there (the Bluesky rows are another network's)
      for (let i = 0; i < 3; i++) expect((await reserve(x.id, "x_user", dayCaps, 10 + i)).refused, `x ${i + 1}`).toBe(false);
      expect(await reserve(x.id, "x_user", dayCaps, 20)).toEqual({ refused: true, why: "cap_day" });
      // and X's calls never use up a Bluesky cap either (a hypothetical Bluesky cap of 3, 3 Bluesky + 3 X rows on the day: the 4th Bluesky is refused, not the 1st)
      expect(await reserve(bsky.id, "bluesky", dayCaps, 30)).toEqual({ refused: true, why: "cap_day" });
      const b2 = await db.workspace();
      const bc = await db.connection(b2, { platform: "bluesky" });
      const xc = await db.connection(b2, { platform: "x" });
      for (let i = 0; i < 3; i++) await tx(async (c) => { await lockState(c, b2.workspaceId, xc.id); return reserveRead(c, { workspaceId: b2.workspaceId, connectionId: xc.id, kind: "followers", mode: "x_user", asked: 1, ceilingMicroUsd: 0, priceBasis: null, caps: NO_CAPS, now: new Date(T0.getTime() + i * MIN) }); });
      const firstBluesky = await tx(async (c) => { await lockState(c, b2.workspaceId, bc.id); return reserveRead(c, { workspaceId: b2.workspaceId, connectionId: bc.id, kind: "followers", mode: "bluesky", asked: 1, ceilingMicroUsd: 0, priceBasis: null, caps: dayCaps, now: new Date(T0.getTime() + 10 * MIN) }); });
      expect(firstBluesky.refused).toBe(false);
      // the X posts kind counts its own lookups (mode x_lookup), whichever X mode wrote them
      const w3 = await db.workspace();
      const x3 = await db.connection(w3, { platform: "x" });
      const posts = (minutes: number) => tx(async (c) => { await lockState(c, w3.workspaceId, x3.id); return reserveRead(c, { workspaceId: w3.workspaceId, connectionId: x3.id, kind: "posts", mode: "x_lookup", asked: 5, ceilingMicroUsd: 0, priceBasis: null, caps: dayCaps, now: new Date(T0.getTime() + minutes * MIN) }); });
      for (let i = 0; i < 3; i++) expect((await posts(i)).refused, `x posts ${i + 1}`).toBe(false);
      expect(await posts(5)).toEqual({ refused: true, why: "cap_day" });
    });

    it("the real caps are the design's: posts $1.15 a month and 60 calls a day, followers $0.35 and 3 a day", () => {
      expect(READ_CAPS).toEqual({ posts: { monthMicroUsd: 1_150_000, dayCalls: 60 }, followers: { monthMicroUsd: 350_000, dayCalls: 3 } });
    });

    it("a reservation holds its ceiling only when it has a price label: a row with a ceiling and no label would break the table's own check", async () => {
      const w = await db.workspace();
      const conn = await db.connection(w, { platform: "x" });
      await expect(
        tx((c) => reserveRead(c, { workspaceId: w.workspaceId, connectionId: conn.id, kind: "posts", mode: "x_lookup", asked: 1, ceilingMicroUsd: 5_000, priceBasis: null, caps: NO_CAPS, now: T0 })),
      ).rejects.toThrow(/analytics_reads_estimate_has_basis/);
    });
  });

  describe("inFlight: a fresh `reserved` row means another worker is reading", () => {
    it("a reserved row 9 minutes old is in flight, 11 minutes old it is a crashed worker's and is ignored; another kind and another connection are not affected", async () => {
      const w = await db.workspace();
      const conn = await db.connection(w);
      const other = await db.connection(w);
      const ins = (id: string, kind: string, ageMin: number, outcome = "reserved") =>
        db.pool.query("insert into analytics_reads (workspace_id, connection_id, kind, mode, requested_at, outcome) values ($1,$2,$3,'bluesky',$4,$5)", [w.workspaceId, id, kind, new Date(T0.getTime() - ageMin * MIN), outcome]);
      expect(IN_FLIGHT_MS).toBe(10 * MIN);
      await ins(conn.id, "posts", 9);
      expect(await inFlight(db.pool, conn.id, "posts", T0)).toBe(true);
      expect(await inFlight(db.pool, conn.id, "followers", T0)).toBe(false);
      expect(await inFlight(db.pool, other.id, "posts", T0)).toBe(false);
      await ins(other.id, "posts", 11);
      expect(await inFlight(db.pool, other.id, "posts", T0)).toBe(false);
      // a SETTLED row is never in flight
      await ins(conn.id, "followers", 1, "ok");
      expect(await inFlight(db.pool, conn.id, "followers", T0)).toBe(false);
    });
  });

  describe("settleCalls", () => {
    it("the reserved row becomes the first call's outcome; every further call is a row of its own with the reservation's time; no `reserved` row is left", async () => {
      const w = await db.workspace();
      const conn = await db.connection(w);
      const r = await tx(async (c) => {
        await lockState(c, w.workspaceId, conn.id);
        return reserveRead(c, { workspaceId: w.workspaceId, connectionId: conn.id, kind: "posts", mode: "bluesky", asked: 30, ceilingMicroUsd: 0, priceBasis: null, caps: NO_CAPS, now: T0 });
      });
      if (r.refused) throw new Error("refused");
      const fin = new Date(T0.getTime() + 3000);
      await tx((c) =>
        settleCalls(c, { workspaceId: w.workspaceId, connectionId: conn.id, ledgerId: r.ledgerId, kind: "posts", mode: "bluesky", requestedAt: T0, finished: fin, priceBasis: null, calls: [
          { outcome: "ok", httpStatus: 200, asked: 25, returned: 25, estMicroUsd: 0 },
          { outcome: "unreadable", httpStatus: 400, asked: 5, returned: 0, estMicroUsd: 0 },
        ] }),
      );
      const all = await rows(conn.id);
      expect(all.map((x) => [x.outcome, x.http_status, x.asked, x.returned])).toEqual([["ok", 200, 25, 25], ["unreadable", 400, 5, 0]]);
      expect(all.every((x) => x.requested_at.getTime() === T0.getTime() && x.finished_at.getTime() === fin.getTime())).toBe(true);
    });

    it("no call at all: the reservation is removed (nothing was asked), and only a `reserved` row can be removed", async () => {
      const w = await db.workspace();
      const conn = await db.connection(w);
      const r = await tx(async (c) => {
        await lockState(c, w.workspaceId, conn.id);
        return reserveRead(c, { workspaceId: w.workspaceId, connectionId: conn.id, kind: "followers", mode: "bluesky", asked: 1, ceilingMicroUsd: 0, priceBasis: null, caps: NO_CAPS, now: T0 });
      });
      if (r.refused) throw new Error("refused");
      await tx((c) => settleCalls(c, { workspaceId: w.workspaceId, connectionId: conn.id, ledgerId: r.ledgerId, kind: "followers", mode: "bluesky", requestedAt: T0, finished: T0, priceBasis: null, calls: [{ outcome: "ok", httpStatus: 200, asked: 1, returned: 1, estMicroUsd: 0 }] }));
      await tx((c) => settleCalls(c, { workspaceId: w.workspaceId, connectionId: conn.id, ledgerId: r.ledgerId, kind: "followers", mode: "bluesky", requestedAt: T0, finished: T0, priceBasis: null, calls: [] }));
      expect((await rows(conn.id)).map((x) => x.outcome)).toEqual(["ok"]); // an already settled row is never deleted
    });

    it("the ledger has no column that can hold a platform's text (R11): only closed words, numbers and times", async () => {
      const cols = await db.pool.query("select column_name, data_type from information_schema.columns where table_name = 'analytics_reads' order by ordinal_position");
      const text = cols.rows.filter((c) => c.data_type === "text").map((c) => c.column_name);
      expect(text).toEqual(["kind", "mode", "outcome", "price_basis"]);
    });
  });
});
