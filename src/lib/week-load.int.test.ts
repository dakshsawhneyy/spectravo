import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { loadWeek } from "@/lib/week-load";
import { buildWeek, weekRange } from "@/lib/week-view";

// M6 (S-146): which variants the week screen reads. Real Postgres; skipped when TEST_DATABASE_URL is not set (CI sets it).
const url = process.env.TEST_DATABASE_URL;
const NOW = new Date("2026-12-17T08:00:00Z"); // Thursday; the week is Mon 14 - Sun 20 Dec (UTC)
const OPTS = { timeZone: "UTC", now: NOW, graceMinutes: 15, maxAttempts: 4 };
const at = (s: string) => new Date(`${s}Z`);

describe.skipIf(!url)("the week screen's query (Postgres)", () => {
  let p: Pipeline;
  let otherWs: string;
  const posts = new Map<string, string>(); // label -> variant id

  beforeAll(async () => {
    for (const m of ["log", "warn", "info"] as const) vi.spyOn(console, m).mockImplementation(() => {});
    p = await setupPipeline();
    const o = await p.pool.query("insert into workspaces (name) values ('m6 other') returning id");
    otherWs = o.rows[0].id as string;
  }, 60_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    if (otherWs) await p.pool.query("delete from workspaces where id = $1", [otherWs]);
    await p?.cleanup();
  }, 60_000);

  /** One post with ONE variant on the test connection, written straight into the table (the states the worker would have reached). */
  async function variant(label: string, v: { status: string; scheduledAt?: string | null; publishedAt?: string; retryAt?: string; url?: string; error?: string; body?: string }) {
    const post = await p.pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, $3, $4) returning id", [p.workspaceId, p.userId, randomUUID(), v.body ?? `post ${label}`]);
    const r = await p.pool.query(
      `insert into post_variants (workspace_id, post_id, connection_id, body, status, scheduled_at, scheduled_timezone, published_at, retry_at, external_url, external_post_id)
       values ($1, $2, $3, $4, $5, $6, 'UTC', $7, $8, $9, $10) returning id`,
      [p.workspaceId, post.rows[0].id, p.connectionId, v.body ?? `post ${label}`, v.status, v.scheduledAt ? at(v.scheduledAt) : null, v.publishedAt ? at(v.publishedAt) : null, v.retryAt ? at(v.retryAt) : null, v.url ?? null, v.url ? "rk1" : null],
    );
    const id = r.rows[0].id as string;
    posts.set(label, id);
    if (v.error) {
      await p.pool.query(
        "insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, error_message) values ($1, $2, 1, $3, 'failed', $4)",
        [p.workspaceId, id, `${id}:1`, v.error],
      );
    }
    return id;
  }
  const labels = (ids: string[]) => ids.map((id) => [...posts.entries()].find(([, v]) => v === id)![0]).sort();
  const week = async (param: string | null) => {
    const range = weekRange({ now: NOW, timeZone: "UTC", param });
    const data = await loadWeek(p.workspaceId, range);
    return { range, data, sections: buildWeek(data.rows, OPTS) };
  };

  it("seeds every state, in and out of the week", async () => {
    await variant("sched-in", { status: "scheduled", scheduledAt: "2026-12-18T09:00:00" });
    await variant("sched-sun", { status: "scheduled", scheduledAt: "2026-12-20T23:59:00" });
    await variant("sched-next-week", { status: "scheduled", scheduledAt: "2026-12-21T00:00:00" });
    await variant("sched-overdue", { status: "scheduled", scheduledAt: "2026-12-10T09:00:00" });
    await variant("sched-retry", { status: "scheduled", scheduledAt: "2026-12-16T09:00:00", retryAt: "2026-12-17T10:00:00", error: "Bluesky was busy." });
    await variant("publishing", { status: "publishing", scheduledAt: "2026-12-17T08:00:00" });
    await variant("live-in", { status: "published", scheduledAt: "2026-12-15T09:00:00", publishedAt: "2026-12-15T09:00:05", url: "https://bsky.app/profile/t/post/1" });
    await variant("live-mon-edge", { status: "published", scheduledAt: "2026-12-14T00:00:00", publishedAt: "2026-12-14T00:00:00", url: "https://bsky.app/profile/t/post/2" });
    await variant("live-last-week", { status: "published", scheduledAt: "2026-12-10T09:00:00", publishedAt: "2026-12-10T09:00:05", url: "https://bsky.app/profile/t/post/3" });
    await variant("failed-in", { status: "failed", scheduledAt: "2026-12-16T09:00:00", error: "Bluesky said the saved login is no longer valid. Nothing was posted." });
    await variant("failed-30d", { status: "failed", scheduledAt: "2026-11-17T09:00:00", error: "old" });
    await variant("failed-90d", { status: "failed", scheduledAt: "2026-09-17T09:00:00", error: "very old" });
    await variant("missed-in", { status: "missed", scheduledAt: "2026-12-15T07:00:00" });
    await variant("missed-last-week", { status: "missed", scheduledAt: "2026-12-09T07:00:00" });
    await variant("cancelled", { status: "cancelled", scheduledAt: "2026-12-18T09:00:00" });
    await variant("draft", { status: "draft" });
    // another workspace's published post, in the same week, must never show here
    const o = await p.pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [otherWs, `m6-${randomUUID()}@example.test`]);
    const login = await (await import("@/providers")).getProvider("bluesky")!.validate({ identifier: p.fake.handle, secret: p.fake.appPassword });
    if (!login.ok) throw new Error("fake login failed");
    const otherConn = await p.conns.saveConnection({ workspaceId: otherWs, userId: o.rows[0].id as string, platform: "bluesky", credentials: login.credentials });
    const op = await p.pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, $3, 'someone else') returning id", [otherWs, o.rows[0].id, randomUUID()]);
    await p.pool.query(
      "insert into post_variants (workspace_id, post_id, connection_id, body, status, scheduled_at, published_at, external_url, external_post_id) values ($1, $2, $3, 'someone else', 'published', $4, $4, 'https://bsky.app/profile/o/post/9', 'rk9')",
      [otherWs, op.rows[0].id, otherConn, at("2026-12-15T09:00:00")],
    );
    expect(posts.size).toBe(16);
  });

  it("the current week: coming up = due before the week ends; one overdue by more than the grace goes to Late (S-157); live = published inside it", async () => {
    const { data, sections } = await week(null);
    expect(labels(sections.coming.map((r) => r.key))).toEqual(["publishing", "sched-in", "sched-retry", "sched-sun"]);
    expect(labels(sections.late.map((r) => r.key))).toEqual(["sched-overdue"]);
    expect(labels(sections.live.map((r) => r.key))).toEqual(["live-in", "live-mon-edge"]);
    expect(data.truncated).toBe(false);
    expect(data.hasAnyPost).toBe(true);
  });

  it("the current week keeps showing failures and misses from the 60 days before it, and not older ones", async () => {
    const { sections } = await week(null);
    expect(labels(sections.failed.map((r) => r.key))).toEqual(["failed-30d", "failed-in"]);
    expect(labels(sections.missed.map((r) => r.key))).toEqual(["missed-in", "missed-last-week"]);
  });

  it("counts what is scheduled after the week (the exact boundary belongs to the next week)", async () => {
    const { data } = await week(null);
    expect(data.later).toBe(1); // sched-next-week, 21 Dec 00:00
  });

  it("last week shows only what belongs to it: no carry-over, and coming up has nothing overdue from before", async () => {
    const { range, data, sections } = await week("2026-12-07");
    expect(range.tense).toBe("past");
    expect(labels(sections.live.map((r) => r.key))).toEqual(["live-last-week"]);
    expect(labels(sections.missed.map((r) => r.key))).toEqual(["missed-last-week"]);
    expect(sections.failed).toEqual([]);
    expect(labels(sections.coming.map((r) => r.key))).toEqual([]);
    expect(labels(sections.late.map((r) => r.key))).toEqual(["sched-overdue"]); // more than the grace late: shown under Late, not Coming up
    expect(data.later).toBe(0);
  });

  it("next week shows what is scheduled in it and nothing from this week", async () => {
    const { sections } = await week("2026-12-21");
    expect(labels(sections.coming.map((r) => r.key))).toEqual(["sched-next-week"]);
    expect(sections.live).toEqual([]);
  });

  it("a retrying post is listed at its retry time, with the reason, and a failed one carries the plain sentence", async () => {
    const { sections } = await week(null);
    const retry = sections.coming.find((r) => r.key === posts.get("sched-retry"))!;
    expect(retry.state).toBe("retrying");
    expect(retry.when).toContain("10:00");
    expect(retry.detail).toContain("Bluesky was busy.");
    const failed = sections.failed.find((r) => r.key === posts.get("failed-in"))!;
    expect(failed.detail).toContain("no longer valid");
  });

  it("a live row carries the platform's own link and the platform name; the row opens our post page", async () => {
    const { sections } = await week(null);
    const live = sections.live.find((r) => r.key === posts.get("live-in"))!;
    expect(live.platformLink?.href).toBe("https://bsky.app/profile/t/post/1");
    expect(live.platformName).toBe("Bluesky");
    expect(live.openHref).toMatch(/^\/posts\/[0-9a-f-]{36}$/);
  });

  it("workspaces never mix: the other one sees only its own single post, and ours never shows its post", async () => {
    const range = weekRange({ now: NOW, timeZone: "UTC" });
    const theirs = await loadWeek(otherWs, range);
    expect(theirs.rows.map((r) => r.body)).toEqual(["someone else"]);
    expect(theirs.later).toBe(0);
    const mine = await loadWeek(p.workspaceId, range);
    expect(mine.rows.map((r) => r.body)).not.toContain("someone else");
    // and a workspace with nothing at all says so
    const empty = await p.pool.query("insert into workspaces (name) values ('m6 empty') returning id");
    try {
      const none = await loadWeek(empty.rows[0].id as string, range);
      expect(none.rows).toEqual([]);
      expect(none.hasAnyPost).toBe(false);
    } finally {
      await p.pool.query("delete from workspaces where id = $1", [empty.rows[0].id]);
    }
  });

  it("a paused post (a login stopped working) is on the current week whatever its time, and on its own week otherwise", async () => {
    await variant("paused-old", { status: "paused", scheduledAt: "2026-11-02T09:00:00" });
    await variant("paused-in", { status: "paused", scheduledAt: "2026-12-18T09:00:00" });
    await variant("paused-far", { status: "paused", scheduledAt: "2027-02-01T09:00:00" });
    const now = await week(null);
    expect(labels(now.sections.paused.map((r) => r.key))).toEqual(["paused-far", "paused-in", "paused-old"]);
    const far = now.sections.paused.find((r) => r.key === posts.get("paused-far"))!;
    expect(far.label).toBe("Paused");
    expect(far.detail).toContain("Nothing was posted");
    const last = await week("2026-12-07");
    expect(last.sections.paused).toEqual([]);
    const next = await week("2026-12-21");
    expect(next.sections.paused).toEqual([]);
  });

  it("an enormous week is cut at the limit and says so", async () => {
    const range = weekRange({ now: NOW, timeZone: "UTC" });
    for (let i = 0; i < 300; i++) {
      await variant(`bulk-${i}`, { status: "published", scheduledAt: "2026-12-16T12:00:00", publishedAt: `2026-12-16T12:${String(i % 60).padStart(2, "0")}:00`, url: `https://bsky.app/profile/t/post/b${i}` });
    }
    const data = await loadWeek(p.workspaceId, range);
    expect(data.rows.length).toBe(300);
    expect(data.truncated).toBe(true);
  }, 120_000);
});
