// S-197 (Skeptic S-192 F1): the month must never say something false when it holds more lines than it can draw.
// The Skeptic's probes H and H2 are pinned here, with the real page function, real loaders and Postgres. What they prove:
//   * every day cell's number is the database's number, whatever the size of the month (no cap on the counts);
//   * opening a day gives the same number the cell had, for EVERY day;
//   * "+N more" is true above any cap, and a day that has posts never says "Nothing on this day" (cell, screen-reader label, opened day);
//   * the "needs you" lines of the month count the whole window (old failures are never the rows that get cut);
//   * where something is still cut (a week of more than 300 lines, a day of more than 300, a lane, more than 1,000 rows that need you) the screen says
//     "showing the first N of M" in plain words, and the empty-state sentences ("Nothing failed", "Nothing on this day") are not used for what was not read.
// Skipped when TEST_DATABASE_URL is not set (CI sets it).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { randomUUID } from "node:crypto";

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
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/sv/sv-shell", () => ({
  SvShell: ({ children }: { children: ReactNode }) => createElement("div", { "data-testid": "shell" }, children),
  whoIs: (email: string) => ({ name: email, initials: "T" }),
}));

import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import WeekPage from "@/app/week/page";

const url = process.env.TEST_DATABASE_URL;
const NOW = new Date("2026-12-17T08:00:00Z"); // Thursday 13:30 in Kolkata; December's grid is Mon 30 Nov - Sun 3 Jan

describe.skipIf(!url)("the month with more lines than it can draw (S-197 F1; the Skeptic's probes H and H2)", () => {
  let p: Pipeline;
  const wss: string[] = [];
  const conns: Record<string, { user: string; bluesky: string; x: string }> = {};

  beforeAll(async () => {
    for (const m of ["log", "warn", "info", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {});
    p = await setupPipeline();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  }, 90_000);

  afterAll(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    for (const ws of wss) await p.pool.query("delete from workspaces where id = $1", [ws]);
    await p?.cleanup();
  }, 90_000);

  /** A throwaway workspace (user in Kolkata, a Bluesky and an X login) that the page is signed in as. */
  async function newWs(name: string, tz = "Asia/Kolkata") {
    const w = await p.pool.query("insert into workspaces (name) values ($1) returning id", [`s197 ${name}`]);
    const ws = w.rows[0].id as string;
    wss.push(ws);
    const u = await p.pool.query("insert into users (workspace_id, email, timezone) values ($1, $2, $3) returning id", [ws, `s197-${randomUUID()}@example.test`, tz]);
    const user = u.rows[0].id as string;
    const mk = async (platform: string) =>
      (await p.pool.query(
        `insert into connections (workspace_id, user_id, platform, external_account_id, account_label, access_token_enc, key_version, status)
         values ($1, $2, $3, $4, $5, 'FIXTURE-NOT-A-TOKEN', 1, 'active') returning id`,
        [ws, user, platform, `s197-${platform}`, `s197 ${platform}`],
      )).rows[0].id as string;
    conns[ws] = { user, bluesky: await mk("bluesky"), x: await mk("x") };
    signedIn = { userId: user, workspaceId: ws, email: "s197@example.test" };
    return { ws, ...conns[ws] };
  }
  /** `n` posts with a variant on each given platform, `step` minutes apart from `from` (UTC). One SQL statement. */
  async function bulk(ws: string, o: { n: number; from: string; stepMinutes: number; status?: string; platforms?: Array<"bluesky" | "x">; label: string; attempt?: boolean }) {
    const c = conns[ws];
    const platforms = o.platforms ?? ["bluesky", "x"];
    const r = await p.pool.query(
      `with np as (insert into posts (workspace_id, user_id, client_request_id, body) select $1, $2, gen_random_uuid(), $6 || ' ' || g from generate_series(1, $3::int) g returning id, body),
            n as (select id, body, row_number() over (order by body) as k from np),
            ins as (
              insert into post_variants (workspace_id, post_id, connection_id, body, status, scheduled_at, scheduled_timezone, published_at)
              select $1, n.id, c.id, n.body, $7, timestamptz '${o.from}+00' + ((n.k * $5::int) || ' minutes')::interval, 'Asia/Kolkata',
                     case when $7 = 'published' then timestamptz '${o.from}+00' + ((n.k * $5::int) || ' minutes')::interval end
                from n cross join (select unnest($4::uuid[]) as id) c
              returning id)
       select count(*)::int as n from ins`,
      [ws, c.user, o.n, platforms.map((x) => c[x]), o.stepMinutes, o.label, o.status ?? "scheduled"],
    );
    if (o.attempt) {
      await p.pool.query(
        `insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, error_message)
         select workspace_id, id, 1, id::text || ':1', 'failed', 'Bluesky is not answering. Nothing was posted.' from post_variants where workspace_id = $1 and body like $2 || '%'`,
        [ws, o.label],
      );
    }
    return r.rows[0].n as number;
  }

  const render = async (q: { view?: string; week?: string; month?: string; day?: string } = {}) => renderToStaticMarkup(await WeekPage({ searchParams: Promise.resolve(q) }));
  const strip = (html: string) => html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  const cellOf = (html: string, ymd: string) => new RegExp(`<div class="cal-mcell" id="day-${ymd}"[\\s\\S]*?<div class="cal-mchips">[\\s\\S]*?</div></div>`).exec(html)?.[0] ?? "";
  const countOf = (html: string, ymd: string) => Number(new RegExp(`<div class="cal-mcell" id="day-${ymd}"[^>]*data-count="(\\d+)"`).exec(html)?.[1] ?? NaN);
  const dayAria = (html: string, ymd: string) => new RegExp(`id="day-${ymd}"[\\s\\S]*?aria-label="([^"]*)"`).exec(html)?.[1] ?? "";
  const panelOf = (html: string) => /data-testid="cal-day-panel"[\s\S]*?<\/section>/.exec(html)?.[0] ?? "";
  const chipCount = (html: string) => (html.match(/data-testid="cal-chip"/g) ?? []).length;
  const needsLine = (html: string) => (/data-testid="needs-you"[\s\S]*?<strong>([^<]*)<\/strong>/.exec(html)?.[1] ?? "").trim();
  const daysOf = (html: string) => [...html.matchAll(/<div class="cal-mcell" id="day-([\d-]+)"/g)].map((m) => m[1]);

  it("PROBE H: a FUTURE month with 330 lines (165 posts on 2 platforms): every day's number is the database's number, a day with posts never says 'nothing', and opening a day gives the same number", async () => {
    const { ws } = await newWs("h");
    await bulk(ws, { n: 165, from: "2027-01-01 03:00", stepMinutes: 270, label: "jan post" });
    const db = (await p.pool.query(`select to_char(scheduled_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD') as d, count(*)::int as n, count(distinct post_id)::int as posts from post_variants where workspace_id = $1 group by 1`, [ws])).rows;
    const perDay = new Map<string, number>(db.map((r) => [r.d as string, r.n as number]));
    const postsPerDay = new Map<string, number>(db.map((r) => [r.d as string, r.posts as number]));
    // what the screen must say about a day (S-200 N2): lines are not called posts; written out here on purpose, not imported
    const said = (d: string) => {
      const lines = perDay.get(d) ?? 0;
      const posts = postsPerDay.get(d) ?? 0;
      const noun = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
      return lines === 0 ? "No posts" : posts === lines ? noun(posts, "post", "posts") : `${noun(posts, "post", "posts")}, ${noun(lines, "line", "lines")}`;
    };
    const month = await render({ view: "month", month: "2027-01" });
    const days = daysOf(month);
    expect(days).toHaveLength(35); // 28 Dec - 31 Jan
    let withPosts = 0;
    for (const d of days) {
      const truth = perDay.get(d) ?? 0;
      expect(countOf(month, d), `cell ${d}`).toBe(truth);
      if (truth > 0) {
        withPosts++;
        expect(dayAria(month, d), `label ${d}`).not.toContain("nothing planned");
        expect(dayAria(month, d), `label ${d}`).toContain(`: ${said(d)}`);
        const more = /\+(\d+) more/.exec(cellOf(month, d))?.[1];
        expect(Number(more ?? 0), `+N more ${d}`).toBe(Math.max(0, truth - 3)); // true above any cap
      }
    }
    expect(withPosts).toBeGreaterThanOrEqual(30);
    // the Skeptic's days: 1, 2 and 3 Jan
    expect([1, 2, 3].map((n) => countOf(month, `2027-01-0${n}`))).toEqual([1, 2, 3].map((n) => perDay.get(`2027-01-0${n}`)));
    expect(month).not.toContain("left out"); // nothing is cut in the month: nothing to apologise for
    // opening ANY day gives the number the cell had (every day of the grid), and the three chips the cell draws are the first three of the opened day
    const idsIn = (h: string) => [...h.matchAll(/data-id="([^"]+)"/g)].map((m) => m[1]);
    for (const d of days) {
      const panel = panelOf(await render({ view: "month", month: "2027-01", day: d }));
      const truth = perDay.get(d) ?? 0;
      expect(chipCount(panel), `opened ${d}`).toBe(truth);
      expect(panel).toContain(truth === 0 ? "No posts" : `>${said(d)}<`);
      expect(idsIn(cellOf(month, d)), `cell chips of ${d} are the first of the opened day`).toEqual(idsIn(panel).slice(0, 3));
      if (truth > 0) expect(panel, d).not.toContain("Nothing on this day.");
      const phone = new RegExp(`id="day-${d}"[\\s\\S]*?</a>`).exec(month)![0];
      expect((phone.match(/<i /g) ?? []).length, `phone dots of ${d}: one per post, up to four`).toBe(Math.min(truth, 4));
      if (truth > 4) expect(phone, `phone dots of ${d} end in a plus`).toContain("<b>+</b>");
      if (truth <= 4) expect(phone, `phone dots of ${d}: no plus`).not.toContain("<b>+</b>");
    }
  }, 120_000);

  it("PROBE H2: the CURRENT month with 3 old failures and 320 lines coming up: the 'needs you' line is there, with the list's own sentence; 1 and 2 Dec are not empty", async () => {
    const { ws } = await newWs("h2");
    expect(await bulk(ws, { n: 3, from: "2026-12-01 04:00", stepMinutes: 1, status: "failed", platforms: ["bluesky"], label: "FAILED EARLY", attempt: true })).toBe(3);
    await bulk(ws, { n: 160, from: "2026-12-17 09:00", stepMinutes: 120, label: "dec post" });
    const month = await render({ view: "month" });
    const list = await render({ view: "list" });
    const week = await render();
    expect(needsLine(list)).toBe("3 posts failed. Nothing was posted for them.");
    expect(needsLine(week)).toBe("3 posts failed. Nothing was posted for them.");
    expect(needsLine(month)).toBe("3 posts failed. Nothing was posted for them.");
    expect(countOf(month, "2026-12-01")).toBe(3);
    expect(dayAria(month, "2026-12-01")).toContain("3 posts");
    const panel = panelOf(await render({ view: "month", day: "2026-12-01" }));
    expect(panel).toContain(">3 posts<");
    expect(panel).not.toContain("Nothing on this day.");
    expect(strip(panel)).toContain("FAILED EARLY 1");
    expect(month).not.toContain("left out");
  }, 120_000);

  it("the number on a day cell, the screen-reader label and the opened day agree for every day of a current month in another zone (Los Angeles, with a clock change in the grid)", async () => {
    const { ws } = await newWs("la", "America/Los_Angeles");
    // 900 lines over 1 Nov 2026 - 5 Dec 2026 (the clocks go back on Sunday 1 Nov): a different number on almost every day
    await bulk(ws, { n: 450, from: "2026-10-31 20:00", stepMinutes: 105, label: "la post" });
    const db = (await p.pool.query(`select to_char(scheduled_at at time zone 'America/Los_Angeles', 'YYYY-MM-DD') as d, count(*)::int as n from post_variants where workspace_id = $1 group by 1`, [ws])).rows;
    const perDay = new Map<string, number>(db.map((r) => [r.d as string, r.n as number]));
    for (const month of ["2026-11", "2026-12"]) {
      const html = await render({ view: "month", month });
      for (const d of daysOf(html)) {
        const truth = perDay.get(d) ?? 0;
        expect(countOf(html, d), `${month} cell ${d}`).toBe(truth);
        const opened = panelOf(await render({ view: "month", month, day: d }));
        expect(chipCount(opened), `${month} opened ${d}`).toBe(Math.min(truth, 300));
      }
    }
  }, 240_000);

  it("a day with more than 300 lines says so: 'showing the first 300' of the true number; the cell's number is still the true one", async () => {
    const { ws } = await newWs("day310");
    await bulk(ws, { n: 155, from: "2027-03-10 00:30", stepMinutes: 1, label: "busy" }); // 310 lines in 155 minutes: all on 10 Mar in Kolkata
    const month = await render({ view: "month", month: "2027-03" });
    expect(countOf(month, "2027-03-10")).toBe(310);
    expect(dayAria(month, "2027-03-10")).toContain(": 155 posts, 310 lines");
    expect(/\+(\d+) more/.exec(cellOf(month, "2027-03-10"))?.[1]).toBe("307");
    const opened = await render({ view: "month", month: "2027-03", day: "2027-03-10" });
    const panel = panelOf(opened);
    expect(chipCount(panel)).toBe(300);
    expect(strip(panel)).toContain("155 posts, 310 lines. Showing the first 300.");
    expect(strip(panel)).toContain("Showing the first 300");
    expect(panel).not.toContain("Nothing on this day.");
  }, 120_000);

  it("more than 1,000 lines that need you in one month: the top lines count the rows that were read and SAY so ('showing the first 1,000'); the cells still show every number", async () => {
    const { ws } = await newWs("attn");
    await bulk(ws, { n: 505, from: "2026-12-02 04:00", stepMinutes: 3, status: "failed", label: "ATTN", attempt: true }); // 1,010 failed lines, 2-3 Dec
    const month = await render({ view: "month" });
    expect(needsLine(month)).toMatch(/^\d+ posts failed\./);
    expect(strip(month)).toContain("Showing the first 1,000 of 1,010 lines that need you");
    expect(strip(month)).toContain("The lines above count only those");
    const total = ["2026-12-02", "2026-12-03"].map((d) => countOf(month, d)).reduce((a, b) => a + b, 0);
    expect(total).toBe(1010);
  }, 120_000);

  it("a week of more than 300 lines keeps what needs you first: the three old failures are in the week, the grid, the list and the lines at the top; and where the cut is, it is said", async () => {
    const { ws } = await newWs("week310");
    await bulk(ws, { n: 3, from: "2026-12-14 04:00", stepMinutes: 1, status: "failed", platforms: ["bluesky"], label: "WEEK FAIL", attempt: true });
    await bulk(ws, { n: 155, from: "2026-12-18 03:00", stepMinutes: 1, label: "wk post" }); // 310 lines on Fri 18 Dec
    for (const q of [{}, { view: "list" }, { view: "week" }]) {
      const html = await render(q);
      expect(html, JSON.stringify(q)).toContain("WEEK FAIL 1");
      expect(needsLine(html), JSON.stringify(q)).toBe("3 posts failed. Nothing was posted for them.");
      expect(strip(html), JSON.stringify(q)).toContain("Showing the first 300 of 313 lines");
    }
    const list = await render({ view: "list" });
    expect(list).toMatch(/data-testid="week-failed"[\s\S]*?WEEK FAIL 1/);
    expect(strip(/data-testid="week-failed-count">([\s\S]*?)<\/span>/.exec(list)![1]).replace(/\s+/g, ""), "the failures are read first: all 3 were read, so the count is plain even in a cut week (S-214 N4)").toBe("(3)");
    expect(strip(/data-testid="week-failed"[\s\S]*?<\/section>/.exec(list)![0])).not.toContain("Nothing failed");
    // every empty-looking place says "none shown", never "nothing": the grid's days and the list's sections that came up empty because of the cut
    const grid = await render({});
    for (const d of ["2026-12-15", "2026-12-16", "2026-12-17"]) {
      const sec = new RegExp(`<section class="cal-day" id="day-${d}"[\\s\\S]*?</section>`).exec(grid)![0];
      expect(strip(sec), d).not.toContain("Nothing on this day.");
    }
    expect(strip(/data-testid="week-live-empty"[\s\S]*?<\/p>/.exec(list)?.[0] ?? "")).not.toContain("Nothing has gone out yet");
  }, 120_000);

  it("'From other days' (carried failures) reads only the NEWEST 10 but says how many there are; the lines at the top still count all of them", async () => {
    const { ws } = await newWs("lane");
    await bulk(ws, { n: 12, from: "2026-11-10 04:00", stepMinutes: 60, status: "failed", platforms: ["bluesky"], label: "CARRIED", attempt: true });
    const byTime = (await p.pool.query("select post_id from post_variants where workspace_id = $1 order by scheduled_at", [ws])).rows.map((r) => r.post_id as string);
    const month = await render({ view: "month" });
    const lane = /data-testid="cal-outside"[\s\S]*?<\/section>/.exec(month)![0];
    expect(strip(/data-testid="cal-outside"[\s\S]*?<\/h2>/.exec(month)![0])).toContain("showing the newest 10 of 12");
    expect(chipCount(lane)).toBe(10);
    for (const post of byTime.slice(2)) expect(lane, "a newer one is listed").toContain(`/posts/${post}`);
    for (const post of byTime.slice(0, 2)) expect(lane, "the two oldest are the ones left out").not.toContain(`/posts/${post}`);
    expect(strip(lane)).not.toContain("Nothing is hidden");
    expect(needsLine(month)).toBe("12 posts failed. Nothing was posted for them.");
  }, 120_000);

  it("exactly 300 lines in a week is not a cut (no note, 'Nothing on this day' stays for the truly empty days); 301 is, and says 'of 301'", async () => {
    const { ws } = await newWs("exact300");
    await bulk(ws, { n: 150, from: "2026-12-18 03:00", stepMinutes: 1, label: "exact" }); // 300 lines on Fri 18 Dec
    const exact = await render({});
    expect(exact).not.toContain('data-testid="week-truncated"');
    expect(strip(new RegExp(`<section class="cal-day" id="day-2026-12-15"[\\s\\S]*?</section>`).exec(exact)![0])).toContain("Nothing on this day.");
    expect(strip(await render({ view: "list" }))).not.toContain("Showing the first");
    await bulk(ws, { n: 1, from: "2026-12-19 03:00", stepMinutes: 1, platforms: ["bluesky"], label: "one more" }); // the 301st
    expect(strip(await render({}))).toContain("Showing the first 300 of 301 lines");
  }, 120_000);

  it("more than 300 lines that need you in ONE week: the lines at the top count what was read and say so", async () => {
    const { ws } = await newWs("weekAttn");
    await bulk(ws, { n: 155, from: "2026-12-14 04:00", stepMinutes: 1, status: "failed", label: "WEEKATTN", attempt: true }); // 310 failed lines on Mon 14 Dec
    for (const q of [{}, { view: "list" }]) {
      const text = strip(await render(q));
      expect(text, JSON.stringify(q)).toContain("Showing the first 300 of 310 lines.");
      expect(text, JSON.stringify(q)).toContain("More than 300 lines need you, so the lines at the top count only the ones that were read.");
    }
    // here the failures themselves were cut, so their count says 'shown' (S-214 N4: it says so only here)
    const list = await render({ view: "list" });
    expect(strip(/data-testid="week-failed-count">([\s\S]*?)<\/span>/.exec(list)![1]).replace(/\s+/g, "")).toBe("(300shown)");
  }, 120_000);

  it("N1 (S-200): more than 300 lines that need you are carried into the WEEK's 'From other days' lane: the lane says it was cut and never 'Nothing is hidden'; 300 exactly and a few are still 'Nothing is hidden'", async () => {
    const laneOf = (html: string) => /data-testid="cal-outside"[\s\S]*?<\/section>/.exec(html)?.[0] ?? "";
    const { ws } = await newWs("laneCut");
    await bulk(ws, { n: 151, from: "2026-11-20 04:00", stepMinutes: 1, status: "failed", label: "CARRIED", attempt: true }); // 302 failed lines on Fri 20 Nov: before this week, inside the 60 days that are carried
    const week = await render({});
    const lane = laneOf(week);
    expect(chipCount(lane), "the lane holds only what was read").toBe(300);
    expect(strip(lane), "a lane that was cut must not say nothing is hidden").not.toContain("Nothing is hidden");
    expect(strip(lane)).toContain("Only the newest are listed here.");
    expect(strip(/data-testid="cal-outside"[\s\S]*?<\/h2>/.exec(week)![0])).toContain("showing the newest 300 of 302");
    expect(strip(week), "the top of the week already said it").toContain("More than 300 lines need you");
    // the lane says 'the newest' and keeps them: the 2 lines of the OLDEST post (CARRIED 1, the earliest) are the ones left out (S-214 N3 mutant: oldest first survived without this)
    const hasPost = (html: string, body: string) => new RegExp(`\\b${body}\\b`).test(html);
    expect(hasPost(strip(lane), "CARRIED 99"), "the newest carried post is listed").toBe(true);
    expect(hasPost(strip(lane), "CARRIED 1"), "the oldest carried post is the one left out").toBe(false);
    // exactly 300 lines in the lane is NOT a cut
    const exact = await newWs("lane300");
    await bulk(exact.ws, { n: 150, from: "2026-11-20 04:00", stepMinutes: 1, status: "failed", label: "EXACTLANE", attempt: true });
    const exactLane = laneOf(await render({}));
    expect(chipCount(exactLane)).toBe(300);
    expect(strip(exactLane)).toContain("Nothing is hidden.");
    expect(strip(exactLane)).not.toContain("Only the newest");
    expect(strip(exactLane)).toContain("(300)");
    // a few carried lines: the old wording, a plain count
    const few = await newWs("laneFew");
    await bulk(few.ws, { n: 2, from: "2026-11-20 04:00", stepMinutes: 1, status: "failed", platforms: ["bluesky"], label: "FEWLANE", attempt: true });
    const fewLane = strip(laneOf(await render({})));
    expect(fewLane).toContain("(2)");
    expect(fewLane).toContain("Nothing is hidden.");
  }, 120_000);

  it("N5 (S-215): the week's 'From other days' lane says 'there are more' only when ITS OWN lines were cut, and it says the true numbers (a lane count from the same query, not the week-wide cut flag)", async () => {
    const laneOf = (html: string) => /data-testid="cal-outside"[\s\S]*?<\/section>/.exec(html)?.[0] ?? "";
    const titleOf = (html: string) => strip(/data-testid="cal-outside"[\s\S]*?<\/h2>/.exec(html)?.[0] ?? "");
    // R1-H5d: 303 lines need you (301 failed on Tue 15 Dec + 2 paused posts due in Jan/Feb), so the week-wide flag 'more than 300 need you' is TRUE;
    // but the two paused lines are the newest of the lines that need you, so both are read: the lane is complete
    const d = await newWs("laneH5d");
    await bulk(d.ws, { n: 301, from: "2026-12-15 04:00", stepMinutes: 0, status: "failed", platforms: ["bluesky"], label: "H5D FAIL", attempt: true });
    await bulk(d.ws, { n: 1, from: "2027-01-20 04:00", stepMinutes: 1, status: "paused", platforms: ["bluesky"], label: "H5D JAN" });
    await bulk(d.ws, { n: 1, from: "2027-02-10 04:00", stepMinutes: 1, status: "paused", platforms: ["bluesky"], label: "H5D FEB" });
    const h5d = await render({});
    expect(strip(h5d), "the week really was cut for lines that need you").toContain("More than 300 lines need you");
    expect(chipCount(laneOf(h5d))).toBe(2);
    expect(titleOf(h5d)).toContain("(2)");
    expect(strip(laneOf(h5d)), "both lane lines were read: nothing is hidden").toContain("Nothing is hidden.");
    expect(strip(laneOf(h5d))).not.toContain("there are more");
    expect(strip(laneOf(h5d))).not.toContain("Only the newest");
    // R1-H5f: an ordinary busy week (400 scheduled lines, so the week IS cut) with nothing that needs you cut + 2 missed posts carried from November: the lane is complete
    const f = await newWs("laneH5f");
    await bulk(f.ws, { n: 200, from: "2026-12-18 04:00", stepMinutes: 1, label: "H5F BUSY" }); // 400 scheduled lines on Fri 18 Dec
    await bulk(f.ws, { n: 2, from: "2026-11-20 04:00", stepMinutes: 1, status: "missed", platforms: ["bluesky"], label: "H5F MISSED" });
    const h5f = await render({});
    expect(strip(h5f), "the week was cut").toContain("Showing the first 300 of 402 lines");
    expect(strip(h5f)).not.toContain("More than 300 lines need you");
    expect(chipCount(laneOf(h5f))).toBe(2);
    expect(titleOf(h5f), "the lane count is the lane's own, not the week's").toContain("From other days (2)");
    expect(strip(laneOf(h5f))).toContain("Nothing is hidden.");
    expect(strip(laneOf(h5f))).not.toContain("there are more");
    expect(strip(laneOf(h5f))).not.toContain("showing the newest");
    // 302 lines that need you, the 2 OLDEST are carried (4 carried in all): the lane holds the newest 2 and says the TRUE numbers
    const c = await newWs("laneCut2of4");
    await bulk(c.ws, { n: 4, from: "2026-11-20 04:00", stepMinutes: 1, status: "failed", platforms: ["bluesky"], label: "C OLD", attempt: true });
    await bulk(c.ws, { n: 298, from: "2026-12-15 04:00", stepMinutes: 0, status: "failed", platforms: ["bluesky"], label: "C NEW", attempt: true });
    const cut = await render({});
    expect(chipCount(laneOf(cut))).toBe(2);
    expect(titleOf(cut)).toContain("showing the newest 2 of 4");
    expect(strip(laneOf(cut))).toContain("Only the newest are listed here.");
    expect(strip(laneOf(cut))).not.toContain("Nothing is hidden");
    expect(strip(laneOf(cut))).not.toContain("there are more");
    // R1-H5e: 301 failed lines inside the week and 2 carried missed lines from November: the carried ones are the oldest, so both are cut and no chip is left in the lane;
    // the lane does not vanish: it says how many are not shown
    const e = await newWs("laneH5e");
    await bulk(e.ws, { n: 301, from: "2026-12-15 04:00", stepMinutes: 0, status: "failed", platforms: ["bluesky"], label: "H5E FAIL", attempt: true });
    await bulk(e.ws, { n: 2, from: "2026-11-20 04:00", stepMinutes: 1, status: "missed", platforms: ["bluesky"], label: "H5E MISSED" });
    const h5e = await render({});
    expect(laneOf(h5e), "the lane is still there").not.toBe("");
    expect(chipCount(laneOf(h5e))).toBe(0);
    expect(strip(laneOf(h5e))).toContain("2 lines from other days are not shown.");
    expect(strip(laneOf(h5e))).not.toContain("Nothing is hidden");
    // more than 300 lines in the lane that are all due AFTER the week (paused until January): the lane counts them too
    const l = await newWs("laneAfter");
    await bulk(l.ws, { n: 302, from: "2027-01-20 04:00", stepMinutes: 1, status: "paused", platforms: ["bluesky"], label: "AFTER" });
    const after = await render({});
    expect(chipCount(laneOf(after))).toBe(300);
    expect(titleOf(after)).toContain("showing the newest 300 of 302");
  }, 180_000);

  it("T5 (S-220, kills W2, W3, W12, W13): the lane count at its edges: a lane cut by ONE line, a line at the week's first instant, a line at the week's end instant", async () => {
    const laneOf = (html: string) => /data-testid="cal-outside"[\s\S]*?<\/section>/.exec(html)?.[0] ?? "";
    const titleOf = (html: string) => strip(/data-testid="cal-outside"[\s\S]*?<\/h2>/.exec(html)?.[0] ?? "");
    const dayOf = (html: string, ymd: string) => strip(new RegExp(`<section class="cal-day" id="day-${ymd}"[\\s\\S]*?</section>`).exec(html)?.[0] ?? "");
    const has = (text: string, body: string) => new RegExp(`\\b${body}\\b`).test(text);
    // The week is Mon 14 Dec 00:00 (= 13 Dec 18:30 UTC) to Mon 21 Dec 00:00 (= 20 Dec 18:30 UTC) in Kolkata. Each bulk() below makes ONE line at exactly the instant named.
    const START = "2026-12-13 18:30";
    const END = "2026-12-20 18:30";
    const one = (ws: string, from: string, status: string, label: string, minutes = 0) =>
      bulk(ws, { n: 1, from, stepMinutes: minutes, status, platforms: ["bluesky"], label, attempt: status === "failed" });

    // (a) kills W12 (sub text off by one) and W13 (title off by one): a lane of 301 lines (all carried from November) holds the newest 300: cut by exactly ONE line
    const a = await newWs("edgeOneCut");
    await bulk(a.ws, { n: 301, from: "2026-11-20 04:00", stepMinutes: 1, status: "failed", platforms: ["bluesky"], label: "ONECUT", attempt: true });
    const aWeek = await render({});
    expect(chipCount(laneOf(aWeek))).toBe(300);
    expect(titleOf(aWeek), "301 lines, 300 read: the title says both numbers").toContain("showing the newest 300 of 301");
    expect(titleOf(aWeek)).not.toContain("(301)");
    expect(strip(laneOf(aWeek)), "one line is hidden: the lane must not say nothing is").not.toContain("Nothing is hidden");
    expect(strip(laneOf(aWeek))).toContain("Only the newest are listed here.");
    // the same cut by one line, small: 3 carried lines and 298 failed lines inside the week (301 need you, so the week is cut and the lane gets the newest 2 of 3)
    const a2 = await newWs("edgeOneCutSmall");
    await bulk(a2.ws, { n: 3, from: "2026-11-20 04:00", stepMinutes: 1, status: "failed", platforms: ["bluesky"], label: "SMALLOLD", attempt: true });
    await bulk(a2.ws, { n: 298, from: "2026-12-15 04:00", stepMinutes: 0, status: "failed", platforms: ["bluesky"], label: "SMALLNEW", attempt: true });
    const a2Week = await render({});
    expect(chipCount(laneOf(a2Week))).toBe(2);
    expect(titleOf(a2Week)).toContain("showing the newest 2 of 3");
    expect(strip(laneOf(a2Week))).not.toContain("Nothing is hidden");
    expect(strip(laneOf(a2Week))).toContain("Only the newest are listed here.");

    // (b) kills W2 (a line AT the week's first instant counted in the lane) and the quiet-week half of W3: a quiet week, nothing cut, with lines at the edges.
    // Before the first instant (-1 s): on no day of this week, so in the lane. AT the first instant: Monday 00:00, an ordinary post, NOT in the lane.
    // AT the end instant: the next Monday 00:00, in the lane. One second before it: Sunday 23:59:59, NOT in the lane.
    const b = await newWs("edgeQuiet");
    await one(b.ws, "2026-12-13 18:29:59", "failed", "EDGE BEFORE");
    await one(b.ws, START, "failed", "EDGE FIRST");
    await one(b.ws, "2026-12-20 18:29:59", "paused", "EDGE LASTSEC");
    await one(b.ws, END, "paused", "EDGE NEXTMON");
    const bWeek = await render({});
    expect(strip(bWeek), "a quiet week: nothing is cut").not.toContain("Showing the first");
    expect(chipCount(laneOf(bWeek)), "the lane holds the line before the week and the line at the end instant").toBe(2);
    expect(titleOf(bWeek), "a line at Monday 00:00 is on Monday: the lane's own count is 2").toContain("(2)");
    expect(titleOf(bWeek)).not.toContain("showing the newest");
    expect(strip(laneOf(bWeek))).toContain("Nothing is hidden.");
    expect(strip(laneOf(bWeek))).not.toContain("Only the newest");
    expect(has(strip(laneOf(bWeek)), "EDGE BEFORE")).toBe(true);
    expect(has(strip(laneOf(bWeek)), "EDGE NEXTMON")).toBe(true);
    expect(has(strip(laneOf(bWeek)), "EDGE FIRST"), "the first instant is Monday's, not the lane's").toBe(false);
    expect(has(strip(laneOf(bWeek)), "EDGE LASTSEC")).toBe(false);
    expect(has(dayOf(bWeek, "2026-12-14"), "EDGE FIRST"), "Monday 00:00 is drawn on Monday").toBe(true);
    expect(has(dayOf(bWeek, "2026-12-20"), "EDGE LASTSEC"), "Sunday 23:59:59 is drawn on Sunday").toBe(true);

    // (c) kills W3 (a line AT the end instant missing from the lane's count) in a cut lane: 3 carried lines + 1 paused line due exactly at the next Monday 00:00 + 297 failed lines in the week
    // = 301 lines that need you, so the week is cut by one. The newest are read first: the paused line, the 297, then the newest 2 of the 3 carried. The lane holds 3 of its 4 lines.
    const c = await newWs("edgeEndCut");
    await bulk(c.ws, { n: 3, from: "2026-11-20 04:00", stepMinutes: 1, status: "failed", platforms: ["bluesky"], label: "ENDOLD", attempt: true });
    await bulk(c.ws, { n: 297, from: "2026-12-15 04:00", stepMinutes: 0, status: "failed", platforms: ["bluesky"], label: "ENDWEEK", attempt: true });
    await one(c.ws, END, "paused", "ENDPAUSED");
    const cWeek = await render({});
    expect(strip(cWeek), "the week really was cut for lines that need you").toContain("More than 300 lines need you");
    expect(chipCount(laneOf(cWeek))).toBe(3);
    expect(titleOf(cWeek), "the line at the end instant counts: 4 lines belong to the lane").toContain("showing the newest 3 of 4");
    expect(strip(laneOf(cWeek))).not.toContain("Nothing is hidden");
    expect(has(strip(laneOf(cWeek)), "ENDPAUSED"), "the line at the end instant is the newest of the lane").toBe(true);
    expect(has(strip(laneOf(cWeek)), "ENDOLD 3")).toBe(true);
    expect(has(strip(laneOf(cWeek)), "ENDOLD 2")).toBe(true);
    expect(has(strip(laneOf(cWeek)), "ENDOLD 1")).toBe(false);
    // the same cut with a line at the week's first instant that must NOT be counted in the lane (kills W2 in a cut week too): 1 carried failed line before it, 300 more lines in the week
    const d = await newWs("edgeFirstCut");
    await one(d.ws, "2026-12-13 18:29:59", "failed", "FIRSTOLD");
    await one(d.ws, START, "failed", "FIRSTMON");
    await bulk(d.ws, { n: 300, from: "2026-12-15 04:00", stepMinutes: 0, status: "failed", platforms: ["bluesky"], label: "FIRSTWEEK", attempt: true });
    const dWeek = await render({});
    expect(strip(dWeek)).toContain("More than 300 lines need you");
    expect(chipCount(laneOf(dWeek)), "the one carried line is the oldest: the 300 newer lines fill the read").toBe(0);
    expect(strip(laneOf(dWeek)), "the lane's own count is 1, not 2: the line at Monday 00:00 is Monday's").toContain("1 line from another day is not shown.");
    expect(titleOf(dWeek)).toContain("(1 not shown)");
  }, 240_000);

  it("T1 (S-200, kills mutant X2): LinkedIn posts that are 'not sure yet' (being sent, never confirmed) and are NOT among the chips drawn for their day still bring the month's 'not confirmed by their platform' line", async () => {
    const { ws, user } = await newWs("unsure");
    const li = (await p.pool.query(
      `insert into connections (workspace_id, user_id, platform, external_account_id, account_label, access_token_enc, key_version, status)
       values ($1, $2, 'linkedin', 's214-linkedin', 's214 linkedin', 'FIXTURE-NOT-A-TOKEN', 1, 'active') returning id`,
      [ws, user],
    )).rows[0].id as string;
    await bulk(ws, { n: 6, from: "2026-12-16 03:00", stepMinutes: 10, status: "published", platforms: ["bluesky"], label: "morning" }); // six live posts on Wed 16 Dec, 08:40-09:30 Kolkata
    const unsureIds: string[] = [];
    for (const [i, at] of ["2026-12-16T10:00:00Z", "2026-12-16T10:05:00Z"].entries()) {
      const post = await p.pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, $3, $4) returning id", [ws, user, randomUUID(), `NOT SURE ${i}`]);
      const v = await p.pool.query(
        `insert into post_variants (workspace_id, post_id, connection_id, body, status, scheduled_at, scheduled_timezone) values ($1, $2, $3, $4, 'publishing', $5, 'Asia/Kolkata') returning id`,
        [ws, post.rows[0].id, li, `NOT SURE ${i}`, new Date(at)],
      );
      await p.pool.query(
        "insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, error_message) values ($1, $2, 1, $3, 'unknown', $4)",
        [ws, v.rows[0].id, `${v.rows[0].id}:1`, "We could not read LinkedIn's answer, so Spectravo cannot tell if this went out. Open LinkedIn and look at Posts."],
      );
      unsureIds.push(post.rows[0].id as string);
    }
    const month = await render({ view: "month" });
    expect(countOf(month, "2026-12-16")).toBe(8);
    for (const id of unsureIds) expect(cellOf(month, "2026-12-16"), "the not-sure posts are not drawn on their day").not.toContain(id);
    expect(needsLine(month)).toBe(""); // nothing failed: the only line is the unsure one
    const unsure = strip(/data-testid="needs-check"[\s\S]*?<\/p>/.exec(month)?.[0] ?? "");
    expect(unsure).toContain("2 posts were not confirmed by their platform. They may or may not be live. Open each one and tell Spectravo what you found.");
    // and the opened day does list them, with their 'not sure' state
    expect(panelOf(await render({ view: "month", day: "2026-12-16" }))).toContain(unsureIds[1]);
  }, 120_000);

  it("T2 (S-200, kills mutant X3): a LONE failure at 00:30 on a Monday in a +05:30 zone: the month's link names THAT week (7 Dec), not the week of 30 Nov (the UTC Sunday), and that list shows the post", async () => {
    const linksOf = (html: string) => [...(/data-testid="needs-you"[\s\S]*?<\/p>/.exec(html)?.[0] ?? "").matchAll(/<a href="([^"]+)">([^<]*)<\/a>/g)].map((m) => ({ href: m[1].replace(/&amp;/g, "&"), text: m[2] }));
    const listFor = async (href: string) => {
      const u = new URL(href, "http://x");
      return render({ view: u.searchParams.get("view") ?? undefined, week: u.searchParams.get("week") ?? undefined });
    };
    for (const [label, from, week] of [
      ["MONDAY LONE", "2026-12-06 18:30", "week of 7 Dec"], // 19:00 UTC Sunday = 00:30 Monday 7 Dec in Kolkata
      ["SUNDAY LONE", "2026-12-06 17:30", "week of 30 Nov"], // 18:00 UTC Sunday = 23:30 Sunday 6 Dec in Kolkata: the week before
    ] as const) {
      const { ws } = await newWs(label);
      await bulk(ws, { n: 1, from, stepMinutes: 30, status: "failed", platforms: ["bluesky"], label, attempt: true }); // the only row of this person
      const month = await render({ view: "month" });
      expect(needsLine(month), label).toBe("1 post failed. Nothing was posted for it.");
      const links = linksOf(month);
      expect(links.map((l) => l.text), label).toEqual([week]);
      const list = await listFor(links[0].href);
      expect(strip(list), `${label}: the linked list shows the post`).toContain(`${label} 1`);
      expect(strip(list), label).not.toContain("Nothing failed");
      expect(list, label).toMatch(/data-testid="week-failed-count">\(1/);
    }
  }, 120_000);

  it("T3 (S-200, kills mutant X10): posts paused until AFTER the month's last grid day (current month) are counted: 'From other days (2)', 'are paused', and the lane's two chips", async () => {
    const { ws } = await newWs("pausedLate");
    // December's grid ends Sun 3 Jan 2027; these two wait for a reconnect, with their time long after that (20 Jan, 10 Feb)
    await bulk(ws, { n: 1, from: "2027-01-20 04:00", stepMinutes: 1, status: "paused", platforms: ["bluesky"], label: "PAUSED JAN" });
    await bulk(ws, { n: 1, from: "2027-02-10 04:00", stepMinutes: 1, status: "paused", platforms: ["bluesky"], label: "PAUSED FEB" });
    const month = await render({ view: "month" });
    expect(needsLine(month)).toBe("2 posts are paused. Nothing was posted for them.");
    expect(strip(/data-testid="cal-outside"[\s\S]*?<\/h2>/.exec(month)?.[0] ?? "")).toContain("(2)");
    const lane = /data-testid="cal-outside"[\s\S]*?<\/section>/.exec(month)?.[0] ?? "";
    expect(chipCount(lane)).toBe(2);
    expect(strip(lane)).toContain("PAUSED JAN 1");
    expect(strip(lane)).toContain("PAUSED FEB 1");
    expect(daysOf(month).reduce((n, d) => n + countOf(month, d), 0), "they belong to no day of the grid").toBe(0);
  }, 120_000);

  it("N3 (S-200): a week with more than 300 lines keeps, after the ones that need you, the lines NEAREST to now on the current week, the EARLIEST on a future week and the NEWEST on a past week; each says so in its top line", async () => {
    const has = (text: string, body: string) => new RegExp(`\\b${body}\\b`).test(text); // "FAR 1" is not "FAR 10"
    const edge = async (ws: string, label: string, dir: "asc" | "desc") =>
      (await p.pool.query(`select body from post_variants where workspace_id = $1 and body like $2 || '%' order by scheduled_at ${dir} limit 1`, [ws, label])).rows[0].body as string;
    // CURRENT week (today Thu 17 Dec): 3 posts (6 lines) this afternoon, 310 lines far on Sat 19 Dec, and 310 EARLIER lines already published on Mon 14 Dec (S-215 T4:
    // "keep the earliest" would keep Monday's 300 and drop today's; the nearest to now keeps today and the Saturday lines nearest to it)
    const cur = await newWs("nearest");
    await bulk(cur.ws, { n: 3, from: "2026-12-17 10:00", stepMinutes: 10, label: "TODAY" });
    await bulk(cur.ws, { n: 155, from: "2026-12-19 03:00", stepMinutes: 1, label: "FAR" });
    await bulk(cur.ws, { n: 155, from: "2026-12-14 03:00", stepMinutes: 1, status: "published", label: "EARLIER" });
    const week = strip(await render({}));
    expect(week).toContain("Showing the first 300 of 626 lines. The ones that need you come first, then the ones nearest to now; the rest are left out here.");
    for (const i of [1, 2, 3]) expect(week, `today's post ${i} is kept`).toContain(`TODAY ${i}`);
    expect(has(week, await edge(cur.ws, "FAR", "asc")), "the nearest of the far ones is kept").toBe(true);
    expect(has(week, await edge(cur.ws, "FAR", "desc")), "the furthest is the one left out").toBe(false);
    expect(week, "Monday's lines are the farthest from now: none of them is kept (the current week does not keep the earliest)").not.toContain("EARLIER");
    const list = strip(await render({ view: "list" }));
    expect(list).toContain("then the ones nearest to now");
    expect(list).toContain("TODAY 1");
    expect(list).not.toContain("EARLIER");
    // FUTURE week (Mon 21 - Sun 27 Dec): 6 lines early on Monday, 310 lines on Sat 26 Dec
    const fut = await newWs("earliest");
    await bulk(fut.ws, { n: 3, from: "2026-12-21 04:00", stepMinutes: 10, label: "EARLY" });
    await bulk(fut.ws, { n: 155, from: "2026-12-26 03:00", stepMinutes: 1, label: "LATE" });
    const next = strip(await render({ week: "2026-12-21" }));
    expect(next).toContain("Showing the first 300 of 316 lines. The ones that need you come first, then the earliest; the rest are left out here.");
    for (const i of [1, 2, 3]) expect(next, `Monday's post ${i} is kept`).toContain(`EARLY ${i}`);
    expect(has(next, await edge(fut.ws, "LATE", "asc"))).toBe(true);
    expect(has(next, await edge(fut.ws, "LATE", "desc")), "the last of the week is the one left out").toBe(false);
    // PAST week (Mon 7 Dec): the newest are kept
    const past = await newWs("newest");
    await bulk(past.ws, { n: 155, from: "2026-12-08 03:00", stepMinutes: 1, status: "published", label: "PASTLIVE" });
    const old = strip(await render({ week: "2026-12-07" }));
    expect(old).toContain("then the newest; the rest are left out here.");
    expect(has(old, await edge(past.ws, "PASTLIVE", "desc"))).toBe(true);
    expect(has(old, await edge(past.ws, "PASTLIVE", "asc")), "the first of the week is the one left out").toBe(false);
    // the lines that need you still come before all of it, on every kind of week
    const need = await newWs("needFirst");
    await bulk(need.ws, { n: 3, from: "2026-12-14 04:00", stepMinutes: 1, status: "failed", platforms: ["bluesky"], label: "NEEDFIRST", attempt: true });
    await bulk(need.ws, { n: 155, from: "2026-12-17 10:00", stepMinutes: 1, label: "NEAR" });
    expect(strip(await render({}))).toContain("NEEDFIRST 1");
  }, 180_000);

  it("N2 (S-200): the month counts LINES (one per platform of a post) and says so: '4 posts, 7 lines' on a day with 3 posts on two platforms and 1 on one; a day where every post has one line says '2 posts'", async () => {
    const { ws } = await newWs("lines");
    await bulk(ws, { n: 3, from: "2026-12-21 04:00", stepMinutes: 5, label: "TWOPLAT" }); // 3 posts x Bluesky + X = 6 lines, Mon 21 Dec
    await bulk(ws, { n: 1, from: "2026-12-21 06:00", stepMinutes: 5, platforms: ["bluesky"], label: "ONEPLAT" }); // + 1 post, 1 line: 4 posts, 7 lines
    await bulk(ws, { n: 2, from: "2026-12-22 04:00", stepMinutes: 5, platforms: ["bluesky"], label: "SINGLE" }); // Tue 22 Dec: 2 posts, 2 lines
    const month = await render({ view: "month" });
    expect(dayAria(month, "2026-12-21")).toContain(": 4 posts, 7 lines");
    expect(dayAria(month, "2026-12-21")).not.toContain("7 posts");
    expect(dayAria(month, "2026-12-22")).toContain(": 2 posts");
    expect(dayAria(month, "2026-12-22")).not.toContain("lines");
    expect(dayAria(month, "2026-12-23")).toContain("nothing planned");
    expect(strip(panelOf(await render({ view: "month", day: "2026-12-21" })))).toContain("4 posts, 7 lines");
    expect(strip(panelOf(await render({ view: "month", day: "2026-12-22" })))).toContain("2 posts");
    expect(strip(panelOf(await render({ view: "month", day: "2026-12-22" })))).not.toContain("lines");
  }, 120_000);

  it("a retrying post that is not among the first chips of its day still brings the 'this screen does not refresh' line (it is read with the rows that can need you)", async () => {
    const { ws, user, bluesky } = await newWs("retry");
    await bulk(ws, { n: 6, from: "2026-12-20 03:00", stepMinutes: 10, platforms: ["bluesky"], label: "early" }); // six on Sun 20 Dec, 08:40-09:30 Kolkata
    const post = await p.pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, $3, 'RETRYING LATE') returning id", [ws, user, randomUUID()]);
    const v = await p.pool.query(
      `insert into post_variants (workspace_id, post_id, connection_id, body, status, scheduled_at, scheduled_timezone, retry_at)
       values ($1, $2, $3, 'RETRYING LATE', 'scheduled', timestamptz '2026-12-20 03:00+00', 'Asia/Kolkata', timestamptz '2026-12-20 10:00+00') returning id`,
      [ws, post.rows[0].id, bluesky],
    );
    await p.pool.query("insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, error_message) values ($1, $2, 1, $3, 'failed', 'Bluesky is not answering.')", [ws, v.rows[0].id, `${v.rows[0].id}:1`]);
    const month = await render({ view: "month" });
    expect(countOf(month, "2026-12-20")).toBe(7);
    expect(month).not.toContain("RETRYING LATE"); // it is the 7th of its day: not drawn
    expect(strip(month)).toContain("This screen does not refresh by itself");
  }, 120_000);

  it("L1 (S-192): the month's 'See them in the list' links land on the weeks that hold what the line counted: every counted post is on a linked week's list, with 'Failed (n)', never 'Nothing failed'", async () => {
    const { ws, user, bluesky } = await newWs("links");
    const failure = async (label: string, iso: string, status = "failed") => {
      const post = await p.pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, $3, $4) returning id", [ws, user, randomUUID(), label]);
      const v = await p.pool.query(
        `insert into post_variants (workspace_id, post_id, connection_id, body, status, scheduled_at, scheduled_timezone) values ($1, $2, $3, $4, $5, $6, 'Asia/Kolkata') returning id`,
        [ws, post.rows[0].id, bluesky, label, status, new Date(`${iso}Z`)],
      );
      if (status === "failed") {
        await p.pool.query("insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, error_message) values ($1, $2, 1, $3, 'failed', 'Bluesky is not answering. Nothing was posted.')", [ws, v.rows[0].id, `${v.rows[0].id}:1`]);
      }
      return post.rows[0].id as string;
    };
    // past month (November grid: Mon 26 Oct - Sun 6 Dec): three failures in three different weeks, two of them at the edges of the month
    const oct27 = await failure("NOV A", "2026-10-27T04:00:00");
    const nov18 = await failure("NOV B", "2026-11-18T05:00:00");
    const dec2 = await failure("NOV C", "2026-12-02T05:00:00"); // in November's grid, in December
    // the current month (December, today Thu 17 Dec): a failure carried from Sun 29 Nov 23:30 IST (before the grid), one on Mon 30 Nov 00:30 IST (first day of the grid),
    // and a paused post due Sun 3 Jan 2027 (after the grid)
    const nov29 = await failure("CUR A", "2026-11-29T18:00:00"); // 23:30 IST Sunday
    const nov30 = await failure("CUR B", "2026-11-29T19:00:00"); // 00:30 IST Monday
    const jan3 = await failure("CUR C", "2027-01-03T05:00:00", "paused");
    const linksOf = (html: string) => [...(/data-testid="needs-you"[\s\S]*?<\/p>/.exec(html)?.[0] ?? "").matchAll(/href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));
    const listFor = async (href: string) => {
      const u = new URL(href, "http://x");
      return render({ view: u.searchParams.get("view") ?? undefined, week: u.searchParams.get("week") ?? undefined });
    };
    // November's grid holds the first five; December's (the current month, so failures of the 60 days before it are carried in) holds all six.
    const cases: Array<{ q: { view: string; month?: string }; posts: Array<[string, string]> }> = [
      { q: { view: "month", month: "2026-11" }, posts: [[oct27, "NOV A"], [nov18, "NOV B"], [dec2, "NOV C"], [nov29, "CUR A"], [nov30, "CUR B"]] },
      { q: { view: "month" }, posts: [[oct27, "NOV A"], [nov18, "NOV B"], [dec2, "NOV C"], [nov29, "CUR A"], [nov30, "CUR B"], [jan3, "CUR C"]] },
    ];
    for (const c of cases) {
      const month = await render(c.q);
      const links = linksOf(month);
      expect(links.length, JSON.stringify(c.q)).toBeGreaterThanOrEqual(2); // not one list week for a count that spans several
      const lists = await Promise.all(links.map(listFor));
      for (const [post] of c.posts) expect(lists.some((l) => l.includes(`/posts/${post}`)), `${JSON.stringify(c.q)} ${post}`).toBe(true);
      for (const [i, list] of lists.entries()) {
        const mine = c.posts.filter(([post]) => list.includes(`/posts/${post}`));
        expect(mine.length, `${links[i]} lands on something the line counted`).toBeGreaterThan(0);
        if (mine.some(([, label]) => label !== "CUR C")) {
          expect(strip(list), links[i]).not.toContain("Nothing failed");
          expect(list, links[i]).toMatch(/data-testid="week-failed-count">\([1-9]/);
        } else {
          expect(list, links[i]).toContain('data-testid="week-paused"'); // the paused post's own week: the Paused section is only drawn when it holds something
        }
      }
    }
  }, 120_000);

  it("a week where the cut leaves a section empty does not claim the section is empty (310 live lines: 'Coming up' and 'Failed' were not read)", async () => {
    const { ws } = await newWs("weekLive");
    await bulk(ws, { n: 155, from: "2026-12-08 03:00", stepMinutes: 1, status: "published", label: "past live" }); // Tue 8 Dec: last week
    const list = await render({ view: "list", week: "2026-12-07" });
    expect(strip(list)).toContain("Showing the first 300 of 310 lines");
    const coming = /data-testid="week-coming"[\s\S]*?<\/section>/.exec(list)![0];
    expect(strip(coming)).not.toContain("Nothing was waiting to go out");
    const failed = /data-testid="week-failed"[\s\S]*?<\/section>/.exec(list)![0];
    expect(strip(failed), "failures are read before everything else, so no failure left out means none exists: 'Nothing failed' is true here (S-214 N4)").toContain("Nothing failed");
    expect(strip(failed)).not.toContain("None shown here");
    expect(strip(coming)).toContain("None shown here");
  }, 120_000);

  it("exactly 1,000 lines that need you is not a cut (no note); 1,001 is, and says 'of 1,001'", async () => {
    const { ws } = await newWs("attn1000");
    await bulk(ws, { n: 500, from: "2026-12-02 04:00", stepMinutes: 1, status: "failed", label: "EXACT", attempt: true }); // 1,000 failed lines
    expect(strip(await render({ view: "month" }))).not.toContain("Showing the first");
    await bulk(ws, { n: 1, from: "2026-12-03 04:00", stepMinutes: 1, status: "failed", platforms: ["bluesky"], label: "ONEMORE", attempt: true });
    expect(strip(await render({ view: "month" }))).toContain("Showing the first 1,000 of 1,001 lines that need you");
  }, 120_000);

  it("L1: a count that spans several weeks names each week with its number of posts (and says how many more weeks there are past six); a count in one week is one plain link", async () => {
    const { ws } = await newWs("weeks8");
    const wednesdays = ["2026-10-07", "2026-10-14", "2026-10-21", "2026-10-28", "2026-11-04", "2026-11-11", "2026-11-18", "2026-11-25"];
    for (const [i, d] of wednesdays.entries()) await bulk(ws, { n: 1, from: `${d} 06:00`, stepMinutes: 1, status: "failed", platforms: ["bluesky"], label: `FAILWK ${"abcdefgh"[i]}`, attempt: true });
    const block = strip(/data-testid="needs-you"[\s\S]*?<\/p>/.exec(await render({ view: "month" }))![0]);
    expect(block).toContain("8 posts failed.");
    expect(block).toContain("week of 5 Oct (1)");
    expect(block).toContain("week of 9 Nov (1)");
    expect(block).not.toContain("week of 16 Nov"); // the 7th and 8th weeks are said in words, not linked
    expect(block).toContain("and 2 more weeks (use Earlier and Later in the list)");
    const one = await newWs("weeks1");
    await bulk(one.ws, { n: 1, from: "2026-12-15 06:00", stepMinutes: 1, status: "failed", platforms: ["bluesky"], label: "FAILONE", attempt: true });
    const single = strip(/data-testid="needs-you"[\s\S]*?<\/p>/.exec(await render({ view: "month" }))![0]);
    expect(single).toContain("week of 14 Dec");
    expect(single).not.toContain("week of 14 Dec (");
    expect(single).not.toContain("more week");
  }, 120_000);
});
