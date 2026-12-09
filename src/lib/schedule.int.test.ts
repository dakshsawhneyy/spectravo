import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";

// Scheduling against a real Postgres: schedule / cancel / reschedule, the double-click and the
// cancel-vs-worker races (break-it test 3), and DST end to end (break-it test 4).
// Skipped when TEST_DATABASE_URL is not set (CI sets it).
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("scheduling (Postgres + fake Bluesky)", () => {
  let p: Pipeline;

  beforeAll(async () => {
    for (const m of ["log", "warn", "info"] as const) vi.spyOn(console, m).mockImplementation(() => {});
    p = await setupPipeline();
  }, 60_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    await p?.cleanup();
  }, 60_000);

  const base = () => ({ workspaceId: p.workspaceId, userId: p.userId, connectionId: p.connectionId });
  const countRows = async (table: string) =>
    Number((await p.pool.query(`select count(*)::int n from ${table} where workspace_id = $1`, [p.workspaceId])).rows[0].n);

  describe("schedule", () => {
    it("stores the UTC instant + the zone, status 'scheduled', and ONE delayed job starting at that instant", async () => {
      const r = await p.schedulePost({
        ...base(),
        clientRequestId: randomUUID(),
        text: "good night",
        localDateTime: "2099-12-04T22:00",
        timeZone: "Asia/Kolkata",
        now: new Date("2099-12-01T00:00:00Z"),
      });
      expect(r).toMatchObject({ ok: true, duplicate: false });
      if (!r.ok) return;
      const v = await p.variant(r.variantId);
      expect(v.status).toBe("scheduled");
      expect(new Date(v.scheduled_at).toISOString()).toBe("2099-12-04T16:30:00.000Z");
      expect(v.scheduled_timezone).toBe("Asia/Kolkata");
      expect(v.retry_at).toBeNull();
      const jobs = await p.jobs(r.variantId);
      expect(jobs).toHaveLength(1);
      expect(new Date(jobs[0].start_after).toISOString()).toBe("2099-12-04T16:30:00.000Z");
    });

    it("refuses bad input and schedules NOTHING (no scheduled tab, no job; a bad TIME saves no draft either)", async () => {
      const nonDraft = async () => Number((await p.pool.query("select count(*)::int n from post_variants where workspace_id = $1 and status <> 'draft'", [p.workspaceId])).rows[0].n);
      const jobsTotal = async () => Number((await p.pool.query("select count(*)::int n from pgboss.job where name = $1", [p.queue.PUBLISH_QUEUE])).rows[0].n);
      const [posts0, nonDraft0, jobs0] = [await countRows("posts"), await nonDraft(), await jobsTotal()];
      const now = new Date("2099-12-01T00:00:00Z");
      const bad = async (over: Partial<Parameters<typeof p.schedulePost>[0]>) =>
        p.schedulePost({ ...base(), clientRequestId: randomUUID(), text: "x", localDateTime: "2099-12-04T22:00", timeZone: "UTC", now, ...over });
      // a wrong TIME is refused before anything is saved
      expect(await bad({ localDateTime: "2099-11-30T22:00" })).toMatchObject({ ok: false, code: "in_the_past" });
      expect(await bad({ localDateTime: "2101-12-04T22:00" })).toMatchObject({ ok: false, code: "too_far" });
      expect(await bad({ localDateTime: "nonsense" })).toMatchObject({ ok: false, code: "bad_time" });
      expect(await bad({ timeZone: "Mars/Base" })).toMatchObject({ ok: false, code: "bad_zone" });
      expect(await countRows("posts")).toBe(posts0);
      // empty text: no row at all (design: no row exists until there is text)
      expect(await bad({ text: "   " })).toMatchObject({ ok: false, code: "empty" });
      expect(await countRows("posts")).toBe(posts0);
      // over the limit: the text IS saved as a draft (autosave), but nothing is scheduled and the platform is named
      const long = await bad({ text: "x".repeat(301) });
      expect(long).toMatchObject({ ok: false, code: "over_limit", platforms: ["bluesky"] });
      expect(await nonDraft()).toBe(nonDraft0);
      expect(await jobsTotal()).toBe(jobs0);
    });

    it("refuses an inactive connection", async () => {
      await p.pool.query("update connections set status = 'expired' where id = $1", [p.connectionId]);
      try {
        const r = await p.schedulePost({
          ...base(),
          clientRequestId: randomUUID(),
          text: "x",
          localDateTime: "2099-12-04T22:00",
          timeZone: "UTC",
          now: new Date("2099-12-01T00:00:00Z"),
        });
        expect(r).toMatchObject({ ok: false, code: "connection_inactive" });
      } finally {
        await p.pool.query("update connections set status = 'active' where id = $1", [p.connectionId]);
      }
    });
  });

  describe("BREAK-IT 3: double click / concurrent schedule of the same thing", () => {
    it("the same request sent twice in a row makes ONE post, ONE variant, ONE job", async () => {
      const id = randomUUID();
      const input = { ...base(), clientRequestId: id, text: "double", localDateTime: "2099-12-04T22:00", timeZone: "UTC", now: new Date("2099-12-01T00:00:00Z") };
      const a = await p.schedulePost(input);
      const b = await p.schedulePost(input);
      expect(a).toMatchObject({ ok: true, duplicate: false });
      expect(b).toMatchObject({ ok: true, duplicate: true });
      if (a.ok && b.ok) {
        expect(b.postId).toBe(a.postId);
        expect(b.variantId).toBe(a.variantId);
        expect(await p.jobs(a.variantId)).toHaveLength(1);
      }
    });

    it("12 identical requests fired at the SAME moment make exactly ONE of everything", async () => {
      const id = randomUUID();
      const input = { ...base(), clientRequestId: id, text: "stampede", localDateTime: "2099-12-04T22:00", timeZone: "UTC", now: new Date("2099-12-01T00:00:00Z") };
      const results = await Promise.all(Array.from({ length: 12 }, () => p.schedulePost(input)));
      expect(results.every((r) => r.ok)).toBe(true);
      const ok = results.filter((r): r is Extract<typeof r, { ok: true }> => r.ok);
      expect(ok.filter((r) => !r.duplicate)).toHaveLength(1); // exactly one winner
      expect(new Set(ok.map((r) => r.variantId)).size).toBe(1);
      const posts = await p.pool.query("select id from posts where workspace_id = $1 and client_request_id = $2", [p.workspaceId, id]);
      expect(posts.rowCount).toBe(1);
      expect(await p.jobs(ok[0].variantId)).toHaveLength(1);
      const variants = await p.pool.query("select id from post_variants where post_id = $1 and status = 'scheduled'", [posts.rows[0].id]);
      expect(variants.rowCount).toBe(1);
    });

    it("12 concurrent reschedules of the same variant leave ONE consistent schedule, and it publishes once", async () => {
      const { variantId } = await p.scheduled("moved a lot", 3_600_000);
      const stamps = Array.from({ length: 12 }, (_, i) => `2099-12-${String(10 + i).padStart(2, "0")}T10:00`);
      const results = await Promise.all(
        stamps.map((localDateTime) =>
          p.reschedule({ workspaceId: p.workspaceId, variantId, at: { kind: "local", localDateTime, timeZone: "UTC" }, now: new Date("2099-12-01T00:00:00Z") }),
        ),
      );
      expect(results.every((r) => r.ok)).toBe(true);
      const v = await p.variant(variantId);
      expect(v.status).toBe("scheduled");
      expect(stamps.map((s) => new Date(`${s}:00Z`).toISOString())).toContain(new Date(v.scheduled_at).toISOString());
      // however many jobs piled up, due time comes ONCE
      const before = p.createRecordCount();
      await p.setDue(variantId, -1000);
      await Promise.all([p.publish.publishVariant(variantId), p.publish.publishVariant(variantId), p.publish.publishVariant(variantId)]);
      expect(p.createRecordCount() - before).toBe(1);
      expect((await p.variant(variantId)).status).toBe("published");
    });
  });

  describe("cancel and reschedule", () => {
    it("cancel: scheduled -> cancelled, never published, even when its job fires; cancelling twice is fine", async () => {
      const { variantId } = await p.scheduled("never mind", 3_600_000);
      expect(await p.schedule.cancelVariant({ workspaceId: p.workspaceId, variantId })).toMatchObject({ ok: true });
      expect(await p.schedule.cancelVariant({ workspaceId: p.workspaceId, variantId })).toMatchObject({ ok: true, alreadyDone: true });
      expect((await p.variant(variantId)).status).toBe("cancelled");
      // time passes, the job and the sweeper both come looking
      await p.pool.query("update post_variants set scheduled_at = now() - interval '1 second' where id = $1", [variantId]);
      const before = p.createRecordCount();
      expect(await p.publish.publishVariant(variantId)).toBe("skipped");
      await p.sweep.sweepDue();
      expect(p.createRecordCount() - before).toBe(0);
      expect(await p.attempts(variantId)).toHaveLength(0);
      expect((await p.variant(variantId)).status).toBe("cancelled");
    });

    it("cancel is refused once it is live (and nothing changes)", async () => {
      const { variantId } = await p.scheduled("already out", -1000);
      await p.publish.publishVariant(variantId);
      expect((await p.variant(variantId)).status).toBe("published");
      expect(await p.schedule.cancelVariant({ workspaceId: p.workspaceId, variantId })).toMatchObject({ ok: false, code: "already_live" });
      expect((await p.variant(variantId)).status).toBe("published");
    });

    it("cancel while it is being sent: refused with a plain reason, and the post still goes out exactly once", async () => {
      const { variantId } = await p.scheduled("in flight", -1000);
      p.fake.createRecordDelayMs = 700;
      const before = p.createRecordCount();
      try {
        const publishing = p.publish.publishVariant(variantId);
        // wait until the platform has the request
        for (let i = 0; i < 200 && p.createRecordCount() === before; i++) await new Promise((r) => setTimeout(r, 10));
        const cancel = await p.schedule.cancelVariant({ workspaceId: p.workspaceId, variantId });
        expect(cancel).toMatchObject({ ok: false, code: "already_sending" });
        await publishing;
      } finally {
        p.fake.createRecordDelayMs = 0;
      }
      expect((await p.variant(variantId)).status).toBe("published");
      expect(p.createRecordCount() - before).toBe(1);
    });

    it("cancel racing the worker's claim: exactly one wins, 25 rounds, never both and never neither", async () => {
      let cancelled = 0;
      let published = 0;
      for (let i = 0; i < 25; i++) {
        const { variantId } = await p.scheduled(`race ${i}`, -1000);
        const before = p.createRecordCount();
        const [c] = await Promise.all([p.schedule.cancelVariant({ workspaceId: p.workspaceId, variantId }), p.publish.publishVariant(variantId)]);
        const v = await p.variant(variantId);
        const sent = p.createRecordCount() - before;
        if (c.ok) {
          cancelled += 1;
          expect(v.status).toBe("cancelled");
          expect(sent).toBe(0); // cancel won => nothing was ever sent
          expect(await p.attempts(variantId)).toHaveLength(0);
        } else {
          published += 1;
          expect(v.status).toBe("published"); // worker won => cancel was refused
          expect(sent).toBe(1);
        }
      }
      expect(cancelled + published).toBe(25);
    });

    it("reschedule to LATER: the old job firing early does nothing; it goes out at the new time, once", async () => {
      const { variantId } = await p.scheduled("later please", 3_600_000);
      const r = await p.reschedule({
        workspaceId: p.workspaceId,
        variantId,
        at: { kind: "local", localDateTime: "2099-12-04T22:00", timeZone: "Asia/Kolkata" },
        now: new Date("2099-12-01T00:00:00Z"),
      });
      expect(r).toMatchObject({ ok: true });
      expect(await p.jobs(variantId)).toHaveLength(2); // the old one is simply left to expire harmlessly
      const v = await p.variant(variantId);
      expect(new Date(v.scheduled_at).toISOString()).toBe("2099-12-04T16:30:00.000Z");
      const before = p.createRecordCount();
      expect(await p.publish.publishVariant(variantId)).toBe("skipped"); // "old job fires now": not due
      expect(p.createRecordCount() - before).toBe(0);
      await p.setDue(variantId, -1000); // time passes
      expect(await p.publish.publishVariant(variantId)).toBe("claimed-and-finished");
      expect(p.createRecordCount() - before).toBe(1);
    });

    it("reschedule is refused for a live or in-flight post", async () => {
      const { variantId } = await p.scheduled("out", -1000);
      await p.publish.publishVariant(variantId);
      expect(await p.reschedule({ workspaceId: p.workspaceId, variantId, at: { kind: "now" } })).toMatchObject({ ok: false, code: "already_live" });
      const second = await p.scheduled("in flight 2", 3_600_000);
      await p.pool.query("update post_variants set status = 'publishing', retry_at = null where id = $1", [second.variantId]);
      expect(await p.reschedule({ workspaceId: p.workspaceId, variantId: second.variantId, at: { kind: "now" } })).toMatchObject({ ok: false, code: "already_sending" });
    });

    it("another workspace's variant cannot be cancelled or moved", async () => {
      const { variantId } = await p.scheduled("mine", 3_600_000);
      const stranger = randomUUID();
      expect(await p.schedule.cancelVariant({ workspaceId: stranger, variantId })).toMatchObject({ ok: false, code: "not_found" });
      expect(await p.reschedule({ workspaceId: stranger, variantId, at: { kind: "now" } })).toMatchObject({ ok: false, code: "not_found" });
      expect((await p.variant(variantId)).status).toBe("scheduled");
    });

    it("a cancelled post can be put back on the calendar", async () => {
      const { variantId } = await p.scheduled("changed my mind", 3_600_000);
      await p.schedule.cancelVariant({ workspaceId: p.workspaceId, variantId });
      const r = await p.reschedule({ workspaceId: p.workspaceId, variantId, at: { kind: "now" } });
      expect(r).toMatchObject({ ok: true });
      expect((await p.variant(variantId)).status).toBe("scheduled");
      await p.sweep.sweepDue();
      expect((await p.variant(variantId)).status).toBe("published");
    });
  });

  describe("BREAK-IT 4: DST end to end (stored UTC, one variant, one post)", () => {
    // 2099 is far enough ahead that `now` can be injected; US DST 2099 starts 2099-03-08 and ends 2099-11-01 (rules are the same every year).
    const at = async (localDateTime: string, timeZone: string) => {
      const r = await p.schedulePost({ ...base(), clientRequestId: randomUUID(), text: `dst ${localDateTime}`, localDateTime, timeZone, now: new Date("2099-01-01T00:00:00Z") });
      if (!r.ok) throw new Error(r.message);
      return { r, v: await p.variant(r.variantId) };
    };

    it("spring-forward: 02:30 does not exist -> stored as 03:30 local (07:30 UTC), the user is told, and it goes out once", async () => {
      const { r, v } = await at("2099-03-08T02:30", "America/New_York");
      expect(new Date(v.scheduled_at).toISOString()).toBe("2099-03-08T07:30:00.000Z");
      expect(r.ok && r.when?.kind).toBe("gap");
      expect(r.ok && r.when?.note).toMatch(/does not exist/);
      await p.setDue(r.variantId, -1000);
      const before = p.createRecordCount();
      await Promise.all([p.sweep.sweepDue(), p.sweep.sweepDue(), p.publish.publishVariant(r.variantId)]);
      expect(p.createRecordCount() - before).toBe(1);
      expect(await p.attempts(r.variantId)).toHaveLength(1);
    });

    it("fall-back: 01:30 happens twice -> stored as the FIRST one (05:30 UTC), ONE variant, and it goes out once, not twice", async () => {
      const { r, v } = await at("2099-11-01T01:30", "America/New_York");
      expect(new Date(v.scheduled_at).toISOString()).toBe("2099-11-01T05:30:00.000Z");
      expect(r.ok && r.when?.kind).toBe("overlap");
      const variants = await p.pool.query("select count(*)::int n from post_variants where post_id = $1 and status = 'scheduled'", [r.postId]);
      expect(variants.rows[0].n).toBe(1);
      await p.setDue(r.variantId, -1000);
      const before = p.createRecordCount();
      await p.sweep.sweepDue();
      // the "second 01:30" an hour later: nothing more happens, the variant is finished
      await p.pool.query("update post_variants set scheduled_at = scheduled_at + interval '1 hour' where id = $1", [r.variantId]);
      await p.sweep.sweepDue();
      expect(p.createRecordCount() - before).toBe(1);
      expect((await p.variant(r.variantId)).status).toBe("published");
    });

    it("the same wall-clock time on the day before and the day after a DST change is a different UTC offset", async () => {
      const a = await at("2099-03-07T09:00", "America/New_York"); // EST -5
      const b = await at("2099-03-09T09:00", "America/New_York"); // EDT -4
      expect(new Date(a.v.scheduled_at).toISOString()).toBe("2099-03-07T14:00:00.000Z");
      expect(new Date(b.v.scheduled_at).toISOString()).toBe("2099-03-09T13:00:00.000Z");
    });
  });
});
