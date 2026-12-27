// S-299 R5/R6: the Analytics page, rendered by the REAL page function from REAL rows (Postgres), against its own tables; no platform at all.
// What it proves: every number on the page is the database's number (checked against SQL written separately); a number a network did not give is words, never a 0;
// the LinkedIn card is exactly the pinned text and holds no digit; platform-supplied text (an account label) cannot become markup; the empty page; a stranger's address
// parameters cannot break it; another workspace's numbers never show; the cost line; a state shows one line and a warning above the tiles; the page writes nothing.
// Skipped when TEST_DATABASE_URL is not set (CI sets it).
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

let signedIn: { userId: string; workspaceId: string; email: string } | null = null;
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => signedIn }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  notFound: () => {
    throw new Error("notFound");
  },
  useRouter: () => ({ refresh: () => {} }),
  usePathname: () => "/analytics",
  useSearchParams: () => new URLSearchParams(),
}));
// next/image refuses a static file the test runner turns into a plain string (no width); the page's pictures are not what these tests read
vi.mock("next/image", () => ({
  default: ({ src, alt, className }: { src: string | { src: string }; alt: string; className?: string }) => createElement("img", { src: typeof src === "string" ? src : src.src, alt, className }),
}));
vi.mock("@/components/sv/sv-shell", () => ({
  SvShell: ({ children, active }: { children: ReactNode; active: string }) => createElement("div", { "data-testid": "shell", "data-active": active }, children),
  whoIs: (email: string) => ({ name: email, initials: "T" }),
}));

import { setupAnalyticsDb, atUri, type AnalyticsDb } from "@/test-support/analytics-db";
import AnalyticsPage from "@/app/analytics/page";
import { LINKEDIN_CARD } from "@/lib/analytics/lines";
import { TOTAL_MONTH_CAP_MICRO_USD } from "@/lib/analytics/config";

const url = process.env.TEST_DATABASE_URL;
const NOW = new Date("2026-12-24T12:00:00Z");
const DAY = 86_400_000;
const ago = (days: number, hours = 0) => new Date(NOW.getTime() - days * DAY - hours * 3_600_000);
const day = (d: Date) => d.toISOString().slice(0, 10);

describe.skipIf(!url)("the Analytics page, from real rows (Postgres)", () => {
  let db: AnalyticsDb;
  let ws: { workspaceId: string; userId: string };

  beforeAll(async () => {
    for (const m of ["log", "warn", "info", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {});
    db = await setupAnalyticsDb();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  }, 60_000);
  afterAll(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await db?.cleanup();
  }, 60_000);

  /** a fresh workspace per test, signed in */
  async function fresh(tz = "UTC") {
    ws = await db.workspace();
    await db.pool.query("update users set timezone = $2, display_name = 'Test Person' where id = $1", [ws.userId, tz]);
    signedIn = { userId: ws.userId, workspaceId: ws.workspaceId, email: "an@example.test" };
    return ws;
  }
  afterEach(async () => {
    await db.cleanup();
  });

  const render = async (q: { range?: string | string[]; net?: string | string[] } = {}) => renderToStaticMarkup(await AnalyticsPage({ searchParams: Promise.resolve(q) }));
  const testid = (html: string, id: string) => {
    const m = html.match(new RegExp(`data-testid="${id}"[^>]*>([\\s\\S]*?)</(?:p|b|li|section|div|ul|span)>`));
    return m ? m[1].replace(/<[^>]+>/g, "").trim() : null;
  };
  const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

  async function snap(connectionId: string, d: Date, followers: number) {
    await db.pool.query("insert into account_snapshots (workspace_id, connection_id, day, followers, read_at) values ($1, $2, $3, $4, $5)", [ws.workspaceId, connectionId, day(d), followers, d]);
  }
  async function read(variantId: string, o: { slot?: string; status?: string; likes?: number | null; replies?: number; reposts?: number; quotes?: number; at?: Date }) {
    const status = o.status ?? "read";
    const n = status === "read";
    await db.pool.query(
      `insert into post_metric_snapshots (workspace_id, post_variant_id, slot, status, read_at, likes, replies, reposts, quotes, source)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'bluesky_getposts')`,
      [ws.workspaceId, variantId, o.slot ?? "d1", status, o.at ?? NOW, n ? (o.likes ?? 0) : null, n ? (o.replies ?? 0) : null, n ? (o.reposts ?? 0) : null, n ? (o.quotes ?? 0) : null],
    );
  }
  async function posts(conn: { id: string; did: string }, n: number, ageDays: (i: number) => number) {
    const out: string[] = [];
    for (let i = 0; i < n; i++) out.push(await db.published(ws, conn.id, { at: ago(ageDays(i)), address: atUri(conn.did, `r${i}x${Math.random().toString(36).slice(2, 8)}`) }));
    return out;
  }

  it("the loader hands the page only X and Bluesky posts (a LinkedIn variant is never a candidate for a number, even before the totals filter it)", async () => {
    await fresh();
    const b = await db.connection(ws, { createdAt: ago(100) });
    const li = await db.connection(ws, { platform: "linkedin", createdAt: ago(100) });
    await db.published(ws, b.id, { at: ago(2), address: atUri(b.did, "okpost1") });
    await db.published(ws, li.id, { at: ago(2), address: "urn:li:share:9" });
    const { loadAnalytics } = await import("@/lib/analytics/load");
    const data = await loadAnalytics(db.pool, ws.workspaceId, NOW);
    expect(data.posts.map((p) => p.platform)).toEqual(["bluesky"]);
    expect(data.conns.map((c) => c.platform).sort()).toEqual(["bluesky", "linkedin"]);
  });

  it("a signed-out visitor is sent to the front page", async () => {
    signedIn = null;
    await expect(render()).rejects.toThrow("redirect /");
  });

  it("the EMPTY page: no connection at all: the empty state with the two networks, no tile, no number, no LinkedIn", async () => {
    await fresh();
    const html = await render();
    expect(html).toContain('data-testid="analytics-empty"');
    expect(html).toContain("Nothing to count");
    expect(html).toContain("Not connected. Spectravo reads Bluesky numbers for free.");
    expect(html).not.toContain('data-testid="tile-');
    expect(html).not.toContain('data-testid="linkedin-card"');
    expect(html).toContain('data-active="analytics"');
  });

  it("a connected account with nothing read: no number is invented: 'No numbers yet', Views in words, followers 'Counting starts at the first read'", async () => {
    await fresh();
    await db.connection(ws, { label: "me.bsky.social", createdAt: ago(0, 1) });
    const html = await render();
    const t = text(html);
    expect(html).not.toContain('data-testid="analytics-empty"');
    expect(testid(html, "tile-posts-value")).toBe("0");
    expect(testid(html, "tile-views-words")).toBe("Not given by Bluesky");
    expect(testid(html, "tile-interactions-words")).toBe("No posts yet");
    expect(testid(html, "tile-followers-words")).toBe("Counting starts tomorrow");
    expect(t).toContain("No numbers yet. Spectravo reads your Bluesky numbers in the background");
    expect(t).toContain("Counting starts at the first read");
    expect(html).not.toContain('data-testid="followers-now"');
  });

  it("every number on the page is the database's number (checked against separate SQL)", async () => {
    await fresh();
    const c = await db.connection(ws, { label: "me.bsky.social", createdAt: ago(100) });
    const ids = await posts(c, 6, (i) => [2, 3, 5, 9, 20, 40][i]);
    // 4 posts with a good read, one only unreadable, one never read; the 40-day-old one is outside the 30-day range
    await read(ids[0], { likes: 10, replies: 2, reposts: 3, quotes: 1 });
    await read(ids[1], { likes: 5, replies: 0, reposts: 0, quotes: 0 });
    await read(ids[2], { likes: 0, replies: 0, reposts: 0, quotes: 0 });
    await read(ids[3], { slot: "d1", likes: 1, replies: 1, reposts: 1, quotes: 1, at: ago(8) });
    await read(ids[3], { slot: "d7", likes: 4, replies: 2, reposts: 1, quotes: 1, at: ago(2) }); // the LATEST good read of the post is the d7 one
    await read(ids[4], { status: "unreadable" });
    await read(ids[5], { likes: 99, replies: 99, reposts: 99, quotes: 99 });
    // posts that are NOT published (failed, scheduled, a draft that never went out) are never "posts published"
    for (const status of ["failed", "scheduled", "publishing", "cancelled"]) {
      const v = await db.published(ws, c.id, { at: ago(1), status });
      await db.pool.query("update post_variants set published_at = $2, external_post_id = $3 where id = $1", [v, ago(1), atUri(c.did, `np${status}`)]); // even with a time and an address: not published is not counted
    }
    // a follower history with a gap day
    for (const [d, n] of [[30, 100], [29, 101], [27, 104], [10, 120], [1, 130], [0, 131]] as const) await snap(c.id, ago(d), n);

    const html = await render();
    // the page
    const sql = await db.pool.query(
      `select count(*)::int as posts from post_variants where workspace_id = $1 and status = 'published' and published_at > $2`, [ws.workspaceId, ago(30)]);
    expect(Number(testid(html, "tile-posts-value"))).toBe(sql.rows[0].posts);
    expect(sql.rows[0].posts).toBe(5);
    const inter = await db.pool.query(
      `select coalesce(sum(likes + replies + reposts + quotes), 0)::int as n from (
         select distinct on (s.post_variant_id) s.* from post_metric_snapshots s join post_variants v on v.id = s.post_variant_id
          where s.workspace_id = $1 and s.status = 'read' and v.published_at > $2 order by s.post_variant_id, s.read_at desc) x`, [ws.workspaceId, ago(30)]);
    expect(inter.rows[0].n).toBe(16 + 5 + 0 + 8);
    expect(testid(html, "tile-interactions-value")).toBe("29");
    const t = text(html);
    expect(t).toContain("from 4 of 5 posts");
    expect(t).toContain("1 post Spectravo could not read");
    expect(t).not.toContain("99"); // the 40-day-old post is not in the 30-day total
    // followers: the common start is the window's own first day (30 days ago: a snapshot exists), 131 - 100
    expect(testid(html, "tile-followers-value")).toBe("+31");
    expect(testid(html, "followers-now")).toBe("131");
    expect(testid(html, "followers-gain")).toBe("+31 in the last 30 days");
    expect(testid(html, "card-posts")).toBe("5");
    expect(testid(html, "card-interactions")).toBe("29");
    // the other ranges move the numbers with the data
    const h7 = await render({ range: "7" });
    expect(testid(h7, "tile-posts-value")).toBe("3");
    expect(testid(h7, "tile-interactions-value")).toBe("21"); // ids[0] 16 + ids[1] 5 + ids[2] 0; the 9-day-old post (d7 read, 8) is outside 7 days
  });

  it("(the 7-day figure, computed rather than guessed)", async () => {
    await fresh();
    const c = await db.connection(ws, { createdAt: ago(100) });
    const ids = await posts(c, 3, (i) => [2, 3, 5][i]);
    await read(ids[0], { likes: 10, replies: 2, reposts: 3, quotes: 1 });
    await read(ids[1], { likes: 5 });
    await read(ids[2], { likes: 0 });
    const h7 = await render({ range: "7" });
    expect(testid(h7, "tile-posts-value")).toBe("3");
    expect(testid(h7, "tile-interactions-value")).toBe("21");
    expect(testid(h7, "tile-posts-value")).toBe(testid(await render({ range: "7", net: "bluesky" }), "tile-posts-value"));
  });

  it("Views and Bluesky: never a number, never 0, on the tile and on the card", async () => {
    await fresh();
    const c = await db.connection(ws, { createdAt: ago(100) });
    const [v] = await posts(c, 1, () => 3);
    await read(v, { likes: 3 });
    const html = await render();
    expect(testid(html, "tile-views-words")).toBe("Not given by Bluesky");
    expect(html).not.toContain('data-testid="tile-views-value"');
    expect(text(html)).toContain("Not given by Bluesky");
  });

  it("the LinkedIn card: only with a LinkedIn connection, the exact words, no digit, no chart, no number, not even in the label's neighbourhood; only on All", async () => {
    await fresh();
    await db.connection(ws, { createdAt: ago(100) });
    expect(await render()).not.toContain('data-testid="linkedin-card"');
    await db.connection(ws, { platform: "linkedin", label: "Dana Example", createdAt: ago(10) });
    const html = await render();
    const m = html.match(/<section class="an-card an-li"[\s\S]*?<\/section>/);
    expect(m).not.toBeNull();
    const card = m![0];
    expect(text(card)).toContain(`${LINKEDIN_CARD.lead} ${LINKEDIN_CARD.body}`);
    expect(text(card).replace("Dana Example", "")).not.toMatch(/\d/);
    expect(card).not.toMatch(/<svg[^>]*class="ln"|follower-line|an-chart|an-stat|an-fol/);
    expect(await render({ net: "bluesky" })).not.toContain('data-testid="linkedin-card"');
    // LinkedIn numbers are never added to a tile: a LinkedIn post exists and is not counted
    const li = (await db.pool.query("select id from connections where workspace_id = $1 and platform = 'linkedin'", [ws.workspaceId])).rows[0].id as string;
    await db.published(ws, li, { at: ago(2), address: "urn:li:share:123" });
    expect(testid(await render(), "tile-posts-value")).toBe("0");
  });

  it("LinkedIn only (no X, no Bluesky): the empty frame and the LinkedIn card; no tile", async () => {
    await fresh();
    await db.connection(ws, { platform: "linkedin", label: "Dana Example" });
    const html = await render();
    expect(html).toContain('data-testid="analytics-empty"');
    expect(html).toContain('data-testid="linkedin-card"');
    expect(html).not.toContain('data-testid="tile-');
  });

  it("XSS: an account label and an address parameter can never become markup", async () => {
    await fresh();
    const evil = `<img src=x onerror=alert(1)><script>alert('x')</script>"'&`;
    await db.connection(ws, { label: evil, createdAt: ago(100) });
    await db.connection(ws, { platform: "linkedin", label: evil, createdAt: ago(100) });
    for (const q of [{}, { range: "<script>alert(1)</script>", net: "\"><img src=x onerror=alert(2)>" }, { range: ["7", "<b>"], net: ["x"] }]) {
      const html = await render(q);
      expect(html).not.toContain("<script");
      expect(html).not.toContain("<img src=x");
      expect(html).not.toMatch(/<[^>]*onerror/); // the words may appear as escaped text, never inside a tag
      if (!Array.isArray(q.net)) expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;"); // the label is shown, as text (the X-only view has no card to show it on)
    }
  });

  it("odd address parameters give the default view; the choices are links (no script needed)", async () => {
    await fresh();
    await db.connection(ws, { createdAt: ago(100) });
    const def = await render();
    for (const q of [{ range: "31" }, { range: "0" }, { range: "-7" }, { net: "linkedin" }, { net: "ALL" }, { range: "7; drop table posts" }, { range: [] as string[] }]) {
      expect(await render(q), JSON.stringify(q)).toBe(def);
    }
    expect(def).toContain('href="/analytics?range=7"');
    expect(def).toContain('href="/analytics?net=bluesky"');
    expect(def).toMatch(/aria-current="true"[^>]*data-testid="range-30"|data-testid="range-30"[^>]*aria-current="true"/);
    expect(await render({ range: "90", net: "x" })).toMatch(/data-testid="range-90"/);
  });

  it("the network filter: X chosen with only a Bluesky account says no X account is connected; Bluesky chosen shows its card", async () => {
    await fresh();
    await db.connection(ws, { label: "me.bsky.social", createdAt: ago(100) });
    const x = await render({ net: "x" });
    expect(x).toContain('data-testid="no-cards"');
    expect(x).toContain("No X account is connected.");
    expect(await render({ net: "bluesky" })).toContain('data-testid="card-bluesky"');
  });

  it("another workspace's numbers never show", async () => {
    const other = await db.workspace();
    const oc = await db.connection(other, { label: "someone-else.bsky.social", createdAt: ago(100) });
    const [op] = await posts2(other, oc, 1);
    await db.pool.query(
      `insert into post_metric_snapshots (workspace_id, post_variant_id, slot, status, read_at, likes, replies, reposts, quotes, source) values ($1, $2, 'd1', 'read', $3, 777, 0, 0, 0, 'bluesky_getposts')`, [other.workspaceId, op, NOW]);
    await db.pool.query("insert into account_snapshots (workspace_id, connection_id, day, followers) values ($1, $2, $3, 888888)", [other.workspaceId, oc.id, day(NOW)]);
    await fresh();
    await db.connection(ws, { label: "mine.bsky.social", createdAt: ago(100) });
    const html = await render();
    expect(text(html)).not.toMatch(/777|888,?888|someone-else/);
    expect(testid(html, "tile-posts-value")).toBe("0");

    async function posts2(w: { workspaceId: string; userId: string }, conn: { id: string; did: string }, n: number) {
      const out: string[] = [];
      for (let i = 0; i < n; i++) out.push(await db.published(w, conn.id, { at: ago(2), address: atUri(conn.did, `o${i}abc`) }));
      return out;
    }
  });

  it("the cost line: this month's reads against the cap; last month's reads are not in it", async () => {
    await fresh();
    const c = await db.connection(ws, { createdAt: ago(100) });
    const ins = (at: Date, n: number) =>
      db.pool.query(
        `insert into analytics_reads (workspace_id, connection_id, kind, mode, requested_at, outcome, est_micro_usd) select $1, $2, 'posts', 'bluesky', $3, 'ok', 0 from generate_series(1, $4)`,
        [ws.workspaceId, c.id, at, n],
      );
    await ins(new Date("2026-12-02T10:00:00Z"), 7);
    await ins(new Date("2026-12-24T09:00:00Z"), 5);
    await ins(new Date("2026-11-30T23:59:00Z"), 40); // last month
    const html = await render();
    const t = text(html);
    expect(t).toContain("12 reads this month, about $0.00 of $" + (TOTAL_MONTH_CAP_MICRO_USD / 1_000_000).toFixed(2));
    expect(t).toContain("12 Bluesky reads (free)");
    expect(t).toContain("its own estimate, not what a network charged");
  });

  it("a state: ONE line on the card, the same words once above the tiles; old numbers stay; nothing turns into 0", async () => {
    await fresh("Asia/Kolkata");
    const c = await db.connection(ws, { label: "me.bsky.social", createdAt: ago(100) });
    await snap(c.id, ago(30), 100);
    await snap(c.id, ago(0), 140);
    await db.pool.query(
      `insert into analytics_state (connection_id, workspace_id, last_ok_at, followers_next_try_at, followers_last_outcome, followers_failures) values ($1, $2, $3, $4, 'unreachable', 2)`,
      [c.id, ws.workspaceId, ago(0, 3), new Date("2026-12-24T12:25:00Z")],
    );
    const html = await render();
    const t = text(html);
    expect(testid(html, "card-pill")).toBe("Trying again");
    expect(testid(html, "card-state")).toBe("Bluesky did not answer. Spectravo will try again at 24 Dec, 17:55.");
    expect(html.match(/data-testid="card-state"/g)).toHaveLength(1);
    expect(html).toContain('data-testid="tile-warnings"');
    expect(t).toMatch(/Bluesky \(me\.bsky\.social\): Bluesky did not answer\./);
    expect(testid(html, "followers-now")).toBe("140"); // the old number stays
    expect(testid(html, "tile-followers-value")).toBe("+40");
    expect(html).toContain("an-fresh stale");
  });

  it("an `unreadable` stop names the kind and still shows the numbers it has; a deactivated account names the day it will look again (Settings zone)", async () => {
    await fresh("Asia/Kolkata");
    const c = await db.connection(ws, { createdAt: ago(100) });
    await db.pool.query(
      `insert into analytics_state (connection_id, workspace_id, last_ok_at, posts_unreadable_version, posts_last_outcome, posts_unreadable_retry_at) values ($1, $2, $3, 1, 'unreadable', null)`,
      [c.id, ws.workspaceId, ago(0, 2)],
    );
    expect(testid(await render(), "card-state")).toContain("when it read your post numbers, so it kept the old numbers and guessed nothing");
    await db.pool.query("delete from analytics_state where connection_id = $1", [c.id]);
    await db.pool.query(
      `insert into analytics_state (connection_id, workspace_id, last_ok_at, followers_next_try_at) values ($1, $2, $3, $4)`, [c.id, ws.workspaceId, ago(0, 2), new Date("2026-12-24T18:30:00Z")]);
    await db.pool.query(
      `insert into analytics_reads (workspace_id, connection_id, kind, mode, requested_at, outcome) values ($1, $2, 'followers', 'bluesky', $3, 'account_deactivated')`, [ws.workspaceId, c.id, ago(0, 1)]);
    expect(testid(await render(), "card-state")).toBe("Bluesky says this account is deactivated. Spectravo kept the old numbers and will look again on 25 Dec, 00:00 your time.");
  });

  it("login ended: the connection's own status, the day in the person's zone; the numbers stay", async () => {
    await fresh();
    const c = await db.connection(ws, { createdAt: ago(100), status: "expired" });
    await db.pool.query("update connections set updated_at = $2 where id = $1", [c.id, new Date("2026-12-18T10:00:00Z")]);
    await snap(c.id, ago(0), 50);
    const html = await render();
    expect(testid(html, "card-pill")).toBe("Login ended");
    expect(testid(html, "card-state")).toContain("Your Bluesky login ended on 18 Dec.");
    expect(testid(html, "followers-now")).toBe("50");
  });

  it("the follower line is a picture with a text alternative; a missing day is a gap, not a bridge; with one snapshot there is no line, only words", async () => {
    await fresh();
    const c = await db.connection(ws, { createdAt: ago(100) });
    await snap(c.id, ago(0), 10);
    let html = await render();
    expect(html).toContain('data-testid="follower-line-empty"');
    expect(testid(html, "follower-text")).toBe("1 daily count in the last 30 days, counting since 24 Dec (nothing before that is drawn): 10 followers on 24 Dec.");
    await snap(c.id, ago(5), 7);
    await snap(c.id, ago(4), 8);
    html = await render();
    expect(html).toContain('role="img"');
    expect(html).toMatch(/aria-label="3 daily counts in the last 30 days, counting since 19 Dec/);
    const d = html.match(/<path class="ln" d="([^"]*)"/)![1];
    expect([(d.match(/M/g) ?? []).length, (d.match(/L/g) ?? []).length]).toEqual([1, 1]); // 19 and 20 Dec are joined by ONE segment; 24 Dec is alone: no line to it, no bridge
    expect(d).not.toMatch(/NaN|Infinity/);
    expect(html).toContain("not counted"); // the hatched zone before counting began
  });

  it("the page writes nothing: every table is the same after a render (and after every choice)", async () => {
    await fresh("Asia/Kolkata");
    const c = await db.connection(ws, { createdAt: ago(100) });
    await db.connection(ws, { platform: "linkedin", createdAt: ago(100) });
    const [v] = await posts(c, 1, () => 2);
    await read(v, { likes: 3 });
    await snap(c.id, ago(1), 5);
    // [S-316] What a write leaves behind in the ROWS, not in Postgres' statistics counters: per table, how many rows there are and the newest transaction id
    // that wrote a row version (`xmin`). Every insert and every update makes a new row version stamped with a new, higher id, so the newest id moves; a delete
    // changes the count. The old version of this test also summed `n_tup_ins + n_tup_upd + n_tup_del` from pg_stat_user_tables, but those counters are
    // reported by each database connection on its own schedule (up to a second late, and `pg_stat_force_next_flush()` only forces the connection that calls
    // it), so the test's own setup writes, made on other pooled connections, could land BETWEEN the two readings (+104 on `w`, rows equal): a flaky red.
    const TABLES = ["posts", "post_variants", "post_metric_snapshots", "account_snapshots", "analytics_reads", "analytics_state", "connections", "users", "sessions"];
    const count = async () => {
      const seen: Record<string, { rows: string; newest_xid: string }> = {};
      for (const t of TABLES) {
        const r = await db.pool.query(`select count(*)::text as rows, coalesce(max(xmin::text::bigint), 0)::text as newest_xid from ${t}`);
        seen[t] = r.rows[0];
      }
      return JSON.stringify(seen);
    };
    const before = await count();
    for (const q of [{}, { range: "7" }, { range: "90", net: "bluesky" }, { net: "x" }]) await render(q);
    expect(await count()).toBe(before);
  });

  // ---- [S-305 M2] the page's honesty lines: how old a number is, what the hero says, which state wins. Skeptic S-300 mutants X1, X3, X5, X6 survived the full suite. ----
  /** the card of one connection, as the HTML between its `<li class="an-card"` and the next one */
  const cardOf = (html: string, connectionId: string) => {
    const part = html.split('<li class="an-card"').find((p) => p.includes(`data-connection="${connectionId}"`));
    if (!part) throw new Error(`no card for ${connectionId}`);
    return part;
  };
  /** what a person reads in the little time label of a card: "Updated 2 days ago", or "Not read yet" */
  const updatedOf = (card: string) => {
    const t = card.match(/<time[^>]*>([^<]*)<\/time>/);
    if (t) return t[1];
    return /Not read yet/.test(card) ? "Not read yet" : null;
  };
  /** the hero's freshness line: its words and its class */
  const heroOf = (html: string) => {
    const m = html.match(/<p class="(an-fresh[^"]*)" data-testid="fresh-line">([\s\S]*?)<\/p>/);
    if (!m) throw new Error("no hero line");
    return { cls: m[1], words: m[2].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim() };
  };
  const lastOk = (c: { id: string }, at: Date) =>
    db.pool.query("insert into analytics_state (connection_id, workspace_id, last_ok_at) values ($1, $2, $3)", [c.id, ws.workspaceId, at]);
  const followerRow = (c: { id: string }, at: Date, outcome: string, status: number | null = null) =>
    db.pool.query(
      `insert into analytics_reads (workspace_id, connection_id, kind, mode, requested_at, outcome, http_status) values ($1, $2, 'followers', 'bluesky', $3, $4, $5)`,
      [ws.workspaceId, c.id, at, outcome, status],
    );

  it("[S-305 M2] a card says how old its last good read is (never 'just now' for an old read), and 'Not read yet' for a connection nobody has read (X6)", async () => {
    await fresh();
    const a = await db.connection(ws, { label: "a.bsky.social", createdAt: ago(100) });
    const b = await db.connection(ws, { label: "b.bsky.social", createdAt: ago(99) });
    const c = await db.connection(ws, { label: "c.bsky.social", createdAt: ago(98) });
    const d = await db.connection(ws, { label: "d.bsky.social", createdAt: ago(97) });
    await lastOk(a, ago(0, 50)); // 50 hours: "2 days ago"
    await lastOk(b, ago(0, 22)); // 22 hours
    await lastOk(d, new Date(NOW.getTime() - 30_000)); // 30 seconds
    const html = await render();
    expect(updatedOf(cardOf(html, a.id))).toBe("Updated 2 days ago");
    expect(updatedOf(cardOf(html, b.id))).toBe("Updated 22 h ago");
    expect(updatedOf(cardOf(html, c.id))).toBe("Not read yet");
    expect(updatedOf(cardOf(html, d.id))).toBe("Updated just now");
    // the time is the machine-readable one too, so a screen reader and a script read the same moment
    expect(cardOf(html, a.id)).toContain(`dateTime="${ago(0, 50).toISOString()}"`);
  });

  it("[S-305 M2] the hero names the OLDEST account's read (22 h and 50 h: 2 days, stale), not the newest (X5); both fresh: the older of the two, not stale", async () => {
    await fresh();
    const a = await db.connection(ws, { label: "a.bsky.social", createdAt: ago(100) });
    const b = await db.connection(ws, { label: "b.bsky.social", createdAt: ago(99) });
    await lastOk(a, ago(0, 22));
    await lastOk(b, ago(0, 50));
    let hero = heroOf(await render());
    expect(hero.words).toBe("Updated 2 days ago (the oldest account)");
    expect(hero.cls).toBe("an-fresh stale");
    await db.pool.query("update analytics_state set last_ok_at = $2 where connection_id = $1", [b.id, ago(0, 5)]);
    await db.pool.query("update analytics_state set last_ok_at = $2 where connection_id = $1", [a.id, ago(0, 3)]);
    hero = heroOf(await render());
    expect(hero.words).toBe("Updated 5 h ago (the oldest account)");
    expect(hero.cls).toBe("an-fresh");
  });

  it("[S-305 M2] the hero: one account says no 'oldest'; the 26-hour edge is exact on the hero and on the card; a never-read account is named; nothing read is idle, not fresh", async () => {
    await fresh();
    const a = await db.connection(ws, { label: "a.bsky.social", createdAt: ago(100) });
    // nothing read yet: idle (grey), no 'Updated'
    let hero = heroOf(await render());
    expect(hero.words).toBe("No numbers read yet");
    expect(hero.cls).toBe("an-fresh idle");
    await lastOk(a, ago(0, 3));
    hero = heroOf(await render());
    expect(hero.words).toBe("Updated 3 h ago");
    expect(hero.cls).toBe("an-fresh");
    // exactly 26 hours is still on time (late is MORE than 26 h); a minute more is late, on the hero and on the card
    await db.pool.query("update analytics_state set last_ok_at = $2 where connection_id = $1", [a.id, ago(1, 2)]);
    let html = await render();
    expect(heroOf(html).cls).toBe("an-fresh");
    expect(html).not.toContain('data-testid="card-pill"');
    await db.pool.query("update analytics_state set last_ok_at = $2 where connection_id = $1", [a.id, new Date(ago(1, 2).getTime() - 60_000)]);
    html = await render();
    expect(heroOf(html)).toEqual({ cls: "an-fresh stale", words: "Updated 26 h ago" });
    expect(testid(html, "card-pill")).toBe("Older than usual");
    // a second account nobody has read: named, and the hero still names the read there is
    const b = await db.connection(ws, { label: "b.bsky.social", createdAt: ago(99) });
    await db.pool.query("update analytics_state set last_ok_at = $2 where connection_id = $1", [a.id, ago(0, 1)]);
    hero = heroOf(await render());
    expect(hero.words).toBe("Updated 1 h ago (the oldest account) \u00b7 some accounts have no numbers yet");
    expect(hero.cls).toBe("an-fresh");
    expect(updatedOf(cardOf(await render(), b.id))).toBe("Not read yet");
  });

  it("[S-305 M2] an X connection (not read in this version) never turns the hero stale, idle or 'some accounts have no numbers'; it says it is not read", async () => {
    await fresh();
    const b = await db.connection(ws, { label: "me.bsky.social", createdAt: ago(100) });
    const x = await db.connection(ws, { platform: "x", label: "me_on_x", createdAt: ago(99) });
    await lastOk(b, ago(0, 1));
    const html = await render();
    expect(heroOf(html)).toEqual({ cls: "an-fresh", words: "Updated 1 h ago" });
    expect(cardOf(html, x.id)).toContain("X numbers are not read in this version of Spectravo yet");
    expect(html).not.toContain('data-testid="tile-warnings"');
  });

  it("[S-305 M2] the hero's 'Counting since' is the EARLIEST first day of any account", async () => {
    await fresh();
    const a = await db.connection(ws, { label: "a.bsky.social", createdAt: ago(100) });
    const b = await db.connection(ws, { label: "b.bsky.social", createdAt: ago(100) });
    await lastOk(a, ago(0, 1));
    await lastOk(b, ago(0, 1));
    await snap(a.id, ago(10), 100);
    await snap(a.id, ago(0), 105);
    await snap(b.id, ago(3), 50);
    await snap(b.id, ago(0), 52);
    expect(heroOf(await render()).words).toBe("Updated 1 h ago (the oldest account) \u00b7 Counting since 14 Dec");
  });

  it("[S-305 M2] an account in trouble makes the hero stale at once and the picture 'retrying'; one that is fine does not", async () => {
    await fresh();
    const a = await db.connection(ws, { label: "a.bsky.social", createdAt: ago(100) });
    await lastOk(a, ago(0, 1));
    const fine = await render();
    expect(heroOf(fine).cls).toBe("an-fresh");
    await db.pool.query("update analytics_state set followers_last_outcome = 'unreachable', followers_failures = 1, followers_next_try_at = $2 where connection_id = $1", [a.id, new Date("2026-12-24T12:15:00Z")]);
    const bad = await render();
    expect(heroOf(bad).cls).toBe("an-fresh stale"); // a recent read, and still stale: the account is in trouble
    const art = (h: string) => h.match(/<img src="([^"]*)"[^>]*class="an-hero-bd"|class="an-hero-bd"[^>]*src="([^"]*)"/)?.slice(1).find(Boolean);
    expect(art(fine)).toBeTruthy();
    expect(art(bad)).toBeTruthy();
    expect(art(bad)).not.toBe(art(fine));
  });

  it("[S-305 M2] 'deactivated' stays the card's state when a LATER timeout or 5xx is logged after it (X1); a later good read lifts it", async () => {
    await fresh();
    const a = await db.connection(ws, { label: "a.bsky.social", createdAt: ago(100) });
    await db.pool.query(
      `insert into analytics_state (connection_id, workspace_id, last_ok_at, followers_next_try_at, followers_last_outcome, followers_failures) values ($1, $2, $3, $4, 'server_error', 1)`,
      [a.id, ws.workspaceId, ago(2), new Date("2026-12-24T12:40:00Z")],
    );
    await followerRow(a, ago(0, 5), "account_deactivated");
    await followerRow(a, ago(0, 2), "server_error", 500);
    await followerRow(a, ago(0, 1), "unreachable");
    let html = await render();
    expect(html).toMatch(/data-testid="card-state" data-state="account_deactivated"/);
    expect(testid(html, "card-state")).toContain("says this account is deactivated");
    expect(testid(html, "tile-warnings")).toContain("deactivated"); // the same words once above the tiles
    // a good answer AFTER it ends the state (the account is back)
    await followerRow(a, ago(0, 0), "ok");
    await db.pool.query("update analytics_state set followers_last_outcome = 'ok', followers_next_try_at = null, followers_failures = 0, last_ok_at = $2 where connection_id = $1", [a.id, ago(0, 0)]);
    html = await render();
    expect(html).not.toContain("deactivated");
    expect(html).not.toContain('data-testid="card-state"');
  });

  it("[S-305 M2] 'refused (code N)' names the code of the NEWEST refused call (X3), and ignores another account's", async () => {
    await fresh();
    const a = await db.connection(ws, { label: "a.bsky.social", createdAt: ago(100) });
    const other = await db.connection(ws, { label: "other.bsky.social", createdAt: ago(99) });
    await db.pool.query(
      `insert into analytics_state (connection_id, workspace_id, last_ok_at, followers_next_try_at, followers_last_outcome) values ($1, $2, $3, $4, 'rejected')`,
      [a.id, ws.workspaceId, ago(0, 1), new Date("2026-12-25T00:00:00Z")],
    );
    await followerRow(a, ago(2), "rejected", 400);
    await followerRow(a, ago(0, 6), "rejected", 413);
    await followerRow(other, ago(0, 1), "rejected", 418); // another connection's refusal is not this one's
    await followerRow(a, ago(0, 8), "rejected", 422);
    const html = await render();
    expect(testid(html, "card-pill")).toBe("Needs a look");
    expect(testid(html, "card-state")).toContain("Bluesky refused the request (code 413).");
    expect(testid(html, "card-state")).not.toMatch(/400|422|418/);
  });

  it("[S-305 L5] another workspace's ledger rows never reach this page: the cost line counts only this workspace's reads (X2); its states and codes do not show; a snapshot cannot be filed under another workspace's connection (D5: the database refuses)", async () => {
    const other = await db.workspace();
    const oc = await db.connection(other, { label: "someone-else.bsky.social", createdAt: ago(100) });
    for (let i = 0; i < 31; i++) {
      await db.pool.query(
        `insert into analytics_reads (workspace_id, connection_id, kind, mode, requested_at, outcome) values ($1, $2, 'followers', 'bluesky', $3, 'account_suspended')`, [other.workspaceId, oc.id, ago(0, 1)]);
    }
    await db.pool.query(`insert into analytics_reads (workspace_id, connection_id, kind, mode, requested_at, outcome, http_status) values ($1, $2, 'followers', 'bluesky', $3, 'rejected', 499)`, [other.workspaceId, oc.id, ago(0, 1)]);
    await db.pool.query("insert into account_snapshots (workspace_id, connection_id, day, followers) values ($1, $2, $3, 424242)", [other.workspaceId, oc.id, day(NOW)]);
    await fresh();
    const mine = await db.connection(ws, { label: "mine.bsky.social", createdAt: ago(100) });
    await followerRow(mine, ago(0, 4), "ok");
    await followerRow(mine, ago(0, 3), "ok");
    await lastOk(mine, ago(0, 3));
    const html = await render();
    const t = text(html);
    expect(t).toContain("2 reads this month, about $0.00 of $");
    expect(t).toContain("2 Bluesky reads (free)");
    expect(t).not.toMatch(/32 reads|suspended|499|424,?242|someone-else/);
    expect(html).not.toContain('data-testid="card-state"');
    // the database itself refuses to file a snapshot of the OTHER workspace under THIS connection, so the loader's snapshot query cannot be handed one by mistake
    await expect(db.pool.query("insert into account_snapshots (workspace_id, connection_id, day, followers) values ($1, $2, $3, 1)", [other.workspaceId, mine.id, day(NOW)])).rejects.toThrow(/account_snapshots_connection_fk/);
  });

  // ---- [S-305 M1] every post number carries its own "as of" date; a number kept from a post that later disappeared says so (design R5, 4.2, K7) ----
  const asOfWords = (html: string, id: string) => (html.match(new RegExp(`data-testid="${id}"[^>]*>([^<]*)<`)) ?? [null, null])[1];
  const allOf = (html: string, id: string) => [...html.matchAll(new RegExp(`data-testid="${id}"[^>]*>([^<]*)<`, "g"))].map((m) => m[1]);

  it("[S-305 M1] walk G: a post Bluesky later stopped showing keeps its numbers in the total, and the page says so with the dates; the total is not under a fresh 'Updated'", async () => {
    await fresh();
    const c = await db.connection(ws, { createdAt: ago(100), label: "me.bsky.social" });
    const [a, b] = await posts(c, 2, (i) => [15, 12][i]);
    await read(a, { slot: "d1", likes: 40, at: ago(14) }); // 10 Dec
    await read(a, { slot: "d7", status: "not_returned", at: ago(8) }); // later: gone
    await read(b, { slot: "d1", likes: 3, at: ago(11) }); // 13 Dec
    await read(b, { slot: "d7", likes: 7, at: ago(5) }); // 19 Dec
    const html = await render();
    expect(testid(html, "tile-interactions-value")).toBe("47");
    expect(text(html)).toContain("from 2 of 2 posts");
    const dates = "Post numbers as of 10 Dec to 19 Dec: each post as of its own last read.";
    const kept = "1 of these posts is no longer shown by Bluesky (deleted, or not shown yet). Its numbers are kept from its last read, on 10 Dec.";
    expect(asOfWords(html, "tile-interactions-asof")).toBe(dates);
    expect(allOf(html, "tile-interactions-kept")).toEqual([kept]);
    // the card of the account says the same, in the same words
    expect(asOfWords(html, "card-asof")).toBe(dates);
    expect(allOf(html, "card-kept")).toEqual([kept]);
  });

  it("[S-305 M1] one read day is named once; the day is in the PERSON'S zone (a read at 20:00 UTC is already the next day in Kolkata, still the day before in New York)", async () => {
    await fresh("Asia/Kolkata");
    const c = await db.connection(ws, { createdAt: ago(100) });
    const [a] = await posts(c, 1, () => 3);
    await read(a, { likes: 4, at: new Date("2026-12-23T20:00:00Z") });
    expect(asOfWords(await render(), "tile-interactions-asof")).toBe("Post numbers as of 24 Dec.");
    await db.pool.query("update users set timezone = 'America/New_York' where id = $1", [ws.userId]);
    const ny = await render();
    expect(asOfWords(ny, "tile-interactions-asof")).toBe("Post numbers as of 23 Dec.");
    expect(asOfWords(ny, "card-asof")).toBe("Post numbers as of 23 Dec.");
  });

  it("[S-305 M1] no post number, no 'as of' and no 'kept' line; a post that is out of the range or not counted never adds its date", async () => {
    await fresh();
    const c = await db.connection(ws, { createdAt: ago(100) });
    let html = await render();
    expect(html).not.toMatch(/data-testid="(tile-interactions|card)-(asof|kept)"/);
    const [inRange, outOfRange, unread] = await posts(c, 3, (i) => [4, 40, 5][i]);
    await read(inRange, { likes: 2, at: ago(3) }); // 21 Dec
    await read(outOfRange, { likes: 50, at: ago(39) }); // 15 Nov: its post is older than the 30-day range
    await read(unread, { status: "unreadable", at: ago(1) });
    html = await render();
    expect(asOfWords(html, "tile-interactions-asof")).toBe("Post numbers as of 21 Dec.");
    expect(html).not.toMatch(/data-testid="(tile-interactions|card)-kept"/);
    // the 90-day range takes the old post in, and its date with it
    expect(asOfWords(await render({ range: "90" }), "tile-interactions-asof")).toBe("Post numbers as of 15 Nov to 21 Dec: each post as of its own last read.");
  });

  it("[S-305 M1] a post that could not be read the LAST time keeps its earlier numbers, said in words; a later good read ends the note", async () => {
    await fresh();
    const c = await db.connection(ws, { createdAt: ago(100) });
    const [a, b] = await posts(c, 2, (i) => [10, 9][i]);
    await read(a, { slot: "d1", likes: 5, at: ago(9) }); // 15 Dec
    await read(a, { slot: "d7", status: "unreadable", at: ago(2) });
    await read(b, { slot: "d1", likes: 1, at: ago(8) });
    await read(b, { slot: "d7", status: "not_returned", at: ago(2) });
    await read(b, { slot: "d28", likes: 2, at: ago(1) }); // it came back: the newest read is good
    let html = await render();
    expect(allOf(html, "tile-interactions-kept")).toEqual(["1 of these posts could not be read the last time Spectravo looked. Its numbers are kept from an earlier read, on 15 Dec."]);
    expect(asOfWords(html, "tile-interactions-asof")).toBe("Post numbers as of 15 Dec to 23 Dec: each post as of its own last read.");
    // both kinds at once, and more than one post
    const [c1, c2] = await posts(c, 2, () => 7);
    await read(c1, { slot: "d1", likes: 1, at: ago(6) });
    await read(c1, { slot: "d7", status: "not_returned", at: ago(1) });
    await read(c2, { slot: "d1", likes: 1, at: ago(5) });
    await read(c2, { slot: "d7", status: "not_returned", at: ago(1) });
    html = await render();
    expect(allOf(html, "tile-interactions-kept")).toEqual([
      "2 of these posts are no longer shown by Bluesky (deleted, or not shown yet). Their numbers are kept from their last reads, the oldest on 18 Dec.",
      "1 of these posts could not be read the last time Spectravo looked. Its numbers are kept from an earlier read, on 15 Dec.",
    ]);
  });

  it("[S-305 M1] each card has the dates of ITS posts; the tiles have everyone's; the network is named only when there is one", async () => {
    await fresh();
    const c1 = await db.connection(ws, { createdAt: ago(100), label: "one.bsky.social" });
    const c2 = await db.connection(ws, { createdAt: ago(99), label: "two.bsky.social" });
    const [p1] = await posts(c1, 1, () => 12);
    const [p2] = await posts(c2, 1, () => 12);
    await read(p1, { slot: "d1", likes: 1, at: ago(11) }); // 13 Dec
    await read(p2, { slot: "d1", likes: 1, at: ago(2) }); // 22 Dec
    await read(p2, { slot: "d7", status: "not_returned", at: ago(1) });
    const html = await render();
    expect(asOfWords(html, "tile-interactions-asof")).toBe("Post numbers as of 13 Dec to 22 Dec: each post as of its own last read.");
    expect(allOf(html, "card-asof")).toEqual(["Post numbers as of 13 Dec.", "Post numbers as of 22 Dec."]);
    expect(allOf(html, "card-kept")).toEqual(["1 of these posts is no longer shown by Bluesky (deleted, or not shown yet). Its numbers are kept from its last read, on 22 Dec."]);
    expect(allOf(html, "tile-interactions-kept")).toEqual(["1 of these posts is no longer shown by Bluesky (deleted, or not shown yet). Its numbers are kept from its last read, on 22 Dec."]);
    // Bluesky and X both connected: the tile cannot name one network
    await db.connection(ws, { platform: "x", createdAt: ago(98), label: "me_on_x" });
    expect(allOf(await render(), "tile-interactions-kept")).toEqual(["1 of these posts is no longer shown by the network (deleted, or not shown yet). Its numbers are kept from its last read, on 22 Dec."]);
  });

  it("[S-305 M1] a follower count that is not from today says which day it is from; today's says nothing extra", async () => {
    await fresh();
    const c = await db.connection(ws, { createdAt: ago(100) });
    await snap(c.id, ago(0), 140);
    expect(await render()).not.toContain('data-testid="followers-asof"');
    await db.pool.query("delete from account_snapshots where connection_id = $1", [c.id]);
    await snap(c.id, ago(2), 138);
    const html = await render();
    expect(testid(html, "followers-now")).toBe("138");
    expect(asOfWords(html, "followers-asof")).toBe("as of 22 Dec");
  });

  it("[S-305 L3] the 'Updated' time of a card is not on the same ellipsised line as the account's name (a long handle used to hide it at 390 px)", async () => {
    await fresh();
    const c = await db.connection(ws, { createdAt: ago(100), label: "a-very-long-handle-for-a-custom-domain.example.social" });
    await lastOk(c, ago(0, 5));
    const card = cardOf(await render(), c.id);
    const who = card.match(/<div class="an-who">([\s\S]*?)<\/div>/)![1];
    const labelPara = who.match(/<p class="an-label"[^>]*>([\s\S]*?)<\/p>/);
    expect(labelPara).not.toBeNull();
    expect(labelPara![1]).toContain("a-very-long-handle");
    expect(labelPara![1]).not.toContain("<time");
    expect(who).toMatch(/<p class="an-upd"[^>]*><time[^>]*>Updated 5 h ago<\/time><\/p>/);
  });

  // ---- [S-305 L2] a full month of daily counts is 31 dates (the start day and today): the words say 'daily counts', not '31 of 30 days' ----
  it("[S-305 L2] 31 daily snapshots in a 30-day range read '31 daily counts in the last 30 days' (on the picture's text AND on the line under it), never '31 of 30'", async () => {
    await fresh();
    const c = await db.connection(ws, { createdAt: ago(100) });
    for (let d = 30; d >= 0; d--) await snap(c.id, ago(d), 900 + (30 - d) * 3);
    const html = await render();
    const words = testid(html, "follower-text")!;
    expect(words).toBe("31 daily counts in the last 30 days: 900 followers on 24 Nov, 990 on 24 Dec.");
    expect(html).toContain('aria-label="31 daily counts in the last 30 days: 900 followers on 24 Nov, 990 on 24 Dec."');
    expect(html).not.toMatch(/\d+ of \d+ days counted/);
    const h7 = await render({ range: "7" });
    expect(testid(h7, "follower-text")).toBe("8 daily counts in the last 7 days: 969 followers on 17 Dec, 990 on 24 Dec.");
  });

  // ---- [S-309 L1] the note under an unreadable post, and the state line above it, say what the worker will really do (the Skeptic's four texts) ----
  describe("[S-309 L1] the unreadable note: one page test per case", () => {
    const HEAD = "Spectravo could not read the numbers of 1 of your 1 post, so it left that post out and did not guess. ";
    const RETRY_PART = "It will try once more when one of these posts is next due to be read (1, 7 and 28 days after it went out)";
    const TEXT = {
      retry: `${RETRY_PART}, not before 25 Dec.`,
      retryDue: `${RETRY_PART}.`,
      spent: "It has used its one more try, and now looks at one new post a day until it can read one.",
      rule: "It reads each post 1, 7 and 28 days after it went out, and asks once more a day after a read it could not understand.",
    };
    /** one connection with ONE unreadable post; the stop of the posts kind armed (or not) by the state row */
    async function oneUnreadable(tz: string, stop: { retryAt: Date | null; version?: number } | null) {
      await fresh(tz);
      const c = await db.connection(ws, { createdAt: ago(100) });
      const [a] = await posts(c, 1, () => 3);
      await read(a, { status: "unreadable", at: ago(1) });
      if (stop) {
        await db.pool.query(
          `insert into analytics_state (connection_id, workspace_id, last_ok_at, posts_unreadable_version, posts_last_outcome, posts_unreadable_retry_at) values ($1, $2, $3, $4, 'unreadable', $5)`,
          [c.id, ws.workspaceId, ago(0, 2), stop.version ?? 1, stop.retryAt],
        );
      }
      return c;
    }
    const unesc = (s: string | null) => (s === null ? null : s.replace(/&#x27;/g, "'"));
    const noteOf = async () => unesc(testid(await render(), "card-notes"));
    const lineOf = async () => unesc(testid(await render(), "card-state"));

    it("case 1: the retry is still to come, its time is in the future: it names the day, in the person's zone", async () => {
      const c = await oneUnreadable("UTC", { retryAt: new Date("2026-12-25T10:00:00Z") });
      expect(await noteOf()).toBe(`${HEAD}${TEXT.retry}`);
      expect(await lineOf()).toContain("It does not keep asking: it will try once more when one of these posts is next due to be read (1, 7 and 28 days after it went out), not before 25 Dec, then looks at one new post a day until it can read one, or until Spectravo is updated.");
      expect(`${await noteOf()} ${await lineOf()}`).not.toContain("tomorrow");
      // the same row seen from New York: 10:00 UTC on 25 Dec is still 25 Dec there; a retry at 02:00 UTC is 24 Dec 21:00
      await db.pool.query("update users set timezone = 'America/New_York' where id = $1", [ws.userId]);
      expect(await noteOf()).toBe(`${HEAD}${TEXT.retry}`);
      await db.pool.query("update analytics_state set posts_unreadable_retry_at = $1 where connection_id = $2", [new Date("2026-12-25T02:00:00Z"), c.id]);
      expect(await noteOf()).toBe(`${HEAD}${RETRY_PART}, not before 24 Dec.`);
    });

    it("case 2: the retry's time has passed: no day, no 'tomorrow': it waits for a post that is due (1, 7 and 28 days)", async () => {
      const c = await oneUnreadable("UTC", { retryAt: new Date("2026-12-23T00:00:00Z") });
      expect(await noteOf()).toBe(`${HEAD}${TEXT.retryDue}`);
      expect(await lineOf()).toContain("It does not keep asking: it will try once more when one of these posts is next due to be read (1, 7 and 28 days after it went out), then looks at one new post a day until it can read one, or until Spectravo is updated.");
      expect(`${await noteOf()} ${await lineOf()}`).not.toContain("tomorrow");
      // the instant itself counts as passed
      await db.pool.query("update analytics_state set posts_unreadable_retry_at = $1 where connection_id = $2", [NOW, c.id]);
      expect(await noteOf()).toBe(`${HEAD}${TEXT.retryDue}`);
    });

    it("case 3: the retry is spent: the daily look at one new post; the state line says the same", async () => {
      await oneUnreadable("UTC", { retryAt: null });
      expect(await noteOf()).toBe(`${HEAD}${TEXT.spent}`);
      expect(await lineOf()).toContain("It does not keep asking: it has used its one more try, and now looks at one new post a day until it can read one, or until Spectravo is updated.");
      expect(`${await noteOf()} ${await lineOf()}`).not.toContain("tomorrow");
    });

    it("case 4: no stop armed (no state row, or a stop of an OLD reader version): the per-post rule, as it is", async () => {
      const c = await oneUnreadable("UTC", null);
      expect(await noteOf()).toBe(`${HEAD}${TEXT.rule}`);
      await db.pool.query(
        `insert into analytics_state (connection_id, workspace_id, last_ok_at, posts_unreadable_version, posts_last_outcome, posts_unreadable_retry_at) values ($1, $2, $3, 99, 'unreadable', $4)`,
        [c.id, ws.workspaceId, ago(0, 2), new Date("2026-12-25T10:00:00Z")],
      );
      expect(await noteOf()).toBe(`${HEAD}${TEXT.rule}`);
      expect(await noteOf()).not.toContain("tomorrow");
    });

    it("[S-311 L1c] a post past its 28-day read (the Skeptic's C2 shape): the 28-day read and its re-ask both failed, nothing more is asked: the note says what the worker does with every post, and never a 'next read' or 'one new post a day'", async () => {
      await fresh();
      const c = await db.connection(ws, { createdAt: ago(100) });
      const [old, young] = await posts(c, 2, (i) => (i === 0 ? 29.5 : 3)); // 29.5 days old: inside the page's 30-day range, past its 28-day read
      await read(old, { slot: "d1", status: "unreadable", at: ago(28.5) }); // every read of this post was unreadable (a good read would count the post)
      await read(old, { slot: "d7", status: "unreadable", at: ago(22.5) });
      await read(old, { slot: "d28", status: "unreadable", at: ago(1.5) }); // its last read failed ...
      await read(old, { slot: "d28", status: "unreadable", at: ago(0.5) }); // ... and so did the re-ask a day later: after this there is no next read
      await read(young, { slot: "d1", likes: 1, at: ago(2) });
      const note = await noteOf();
      expect(note).toBe(`Spectravo could not read the numbers of 1 of your 2 posts, so it left that post out and did not guess. ${TEXT.rule}`);
      expect(note).not.toMatch(/next read|one new post a day|tomorrow/);
      expect(await lineOf() ?? "").not.toMatch(/one new post a day|tomorrow/);
    });

    it("the follower kind has its own stop: its line is read from the followers columns, not the posts ones", async () => {
      await fresh();
      const c = await db.connection(ws, { createdAt: ago(100) });
      await snap(c.id, ago(3), 100);
      const stop = (retryAt: Date | null) => db.pool.query(
        `insert into analytics_state (connection_id, workspace_id, last_ok_at, followers_unreadable_version, followers_last_outcome, followers_unreadable_retry_at) values ($1, $2, $3, 1, 'unreadable', $4)
         on conflict (connection_id) do update set followers_unreadable_retry_at = excluded.followers_unreadable_retry_at`,
        [c.id, ws.workspaceId, ago(0, 2), retryAt],
      );
      await stop(new Date("2026-12-25T10:00:00Z"));
      expect(await lineOf()).toContain("when it read your follower count");
      expect(await lineOf()).toContain("it will try once more on 25 Dec, then waits until Spectravo is updated.");
      await stop(new Date("2026-12-23T00:00:00Z"));
      expect(await lineOf()).toContain("it will try once more at its next round, then waits until Spectravo is updated.");
      await stop(null);
      expect(await lineOf()).toContain("it has used its one more try, and waits until Spectravo is updated.");
      expect(await lineOf()).not.toContain("tomorrow");
    });
  });

  // ---- [S-309 L7] the follower day and the post day of ONE read are the same day, west of UTC too ----
  it("[S-309 L7] one read at 00:00 UTC: in New York the follower count and the post numbers both say the day before (9 Dec); in UTC and Kolkata both say 10 Dec", async () => {
    await fresh("America/New_York");
    const c = await db.connection(ws, { createdAt: ago(100) });
    const [a] = await posts(c, 1, () => 20);
    const readAt = new Date("2026-12-10T00:00:00Z"); // 00:00 UTC = 19:00 on 9 Dec in New York
    await snap(c.id, readAt, 100); // the snapshot's UTC day is 10 Dec
    await read(a, { slot: "d1", likes: 4, at: readAt });
    const both = async () => {
      const html = await render();
      return { follower: asOfWords(html, "followers-asof"), posts: asOfWords(html, "card-asof"), tile: asOfWords(html, "tile-interactions-asof") };
    };
    expect(await both()).toEqual({ follower: "as of 9 Dec", posts: "Post numbers as of 9 Dec.", tile: "Post numbers as of 9 Dec." });
    for (const tz of ["UTC", "Asia/Kolkata"]) {
      await db.pool.query("update users set timezone = $2 where id = $1", [ws.userId, tz]);
      expect(await both(), tz).toEqual({ follower: "as of 10 Dec", posts: "Post numbers as of 10 Dec.", tile: "Post numbers as of 10 Dec." });
    }
    // a read at 20:00 UTC: Kolkata is already the next day (01:30), New York is the same day (15:00); the two kinds still agree
    const late = new Date("2026-12-11T20:00:00Z");
    await db.pool.query("delete from account_snapshots where connection_id = $1", [c.id]);
    await db.pool.query("delete from post_metric_snapshots where workspace_id = $1", [ws.workspaceId]);
    await snap(c.id, late, 101);
    await read(a, { slot: "d1", likes: 4, at: late });
    for (const [tz, d] of [["Asia/Kolkata", "12 Dec"], ["America/New_York", "11 Dec"], ["UTC", "11 Dec"]] as const) {
      await db.pool.query("update users set timezone = $2 where id = $1", [ws.userId, tz]);
      expect(await both(), tz).toEqual({ follower: `as of ${d}`, posts: `Post numbers as of ${d}.`, tile: `Post numbers as of ${d}.` });
    }
  });
});
