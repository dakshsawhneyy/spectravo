// S-188: the calendar page, rendered by the REAL page function from REAL rows (Postgres), with the same loaders the list uses.
// What it proves: the default is the week grid; List is the old screen; the grid and the list agree on every post and every state word;
// the person's time zone decides the day; another workspace's posts never show; the page writes nothing.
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
// The shared page frame holds an async server component (A4's expiry banner reads the database); the synchronous renderer cannot wait for it, and the frame is
// not what these tests read, so it is replaced the way the other page tests do (S-178 M1).
vi.mock("@/components/sv/sv-shell", () => ({
  SvShell: ({ children }: { children: ReactNode }) => createElement("div", { "data-testid": "shell" }, children),
  whoIs: (email: string) => ({ name: email, initials: "T" }),
}));

import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import WeekPage from "@/app/week/page";

const url = process.env.TEST_DATABASE_URL;
const NOW = new Date("2026-12-17T08:00:00Z"); // Thursday 13:30 in Kolkata; the week is Mon 14 - Sun 20 Dec, December's grid is 30 Nov - 3 Jan
const at = (s: string) => new Date(s.endsWith("Z") ? s : `${s}Z`);

describe.skipIf(!url)("the calendar page, from real rows (Postgres)", () => {
  let p: Pipeline;
  let otherWs = "";
  let bigWs = "";
  let liConn = "";
  let xConn = "";
  const ids = new Map<string, { post: string; variant: string }>();

  beforeAll(async () => {
    for (const m of ["log", "warn", "info", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {});
    p = await setupPipeline();
    vi.useFakeTimers({ toFake: ["Date"] }); // only the clock of the page; timers and sockets stay real
    vi.setSystemTime(NOW);
    await p.pool.query("update users set timezone = 'Asia/Kolkata', display_name = 'Test Person' where id = $1", [p.userId]);
    const mk = async (platform: string, hard: Date | null) =>
      (await p.pool.query(
        `insert into connections (workspace_id, user_id, platform, external_account_id, account_label, access_token_enc, key_version, status, hard_expires_at)
         values ($1, $2, $3, $4, $5, 'FIXTURE-NOT-A-TOKEN', 1, 'active', $6) returning id`,
        [p.workspaceId, p.userId, platform, `demo-${platform}`, `demo ${platform}`, hard],
      )).rows[0].id as string;
    liConn = await mk("linkedin", at("2026-12-19T08:30:00Z")); // Saturday 14:00 in Kolkata
    xConn = await mk("x", null);
    signedIn = { userId: p.userId, workspaceId: p.workspaceId, email: "cal@example.test" };
  }, 90_000);

  afterAll(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    for (const ws of [otherWs, bigWs]) if (ws) await p.pool.query("delete from workspaces where id = $1", [ws]);
    await p?.cleanup();
  }, 90_000);

  /** One post with one variant, written straight into the tables (the state the worker would have left). */
  async function variant(label: string, v: { platform?: "bluesky" | "linkedin" | "x"; status: string; at: string; error?: string; attempt?: string; url?: string; retryAt?: string; body?: string }, ws = p.workspaceId, userId = p.userId, conn?: string) {
    const platform = v.platform ?? "bluesky";
    const connection = conn ?? (platform === "bluesky" ? p.connectionId : platform === "linkedin" ? liConn : xConn);
    const body = v.body ?? `Calendar test ${label}`;
    const post = await p.pool.query("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, $3, $4) returning id", [ws, userId, randomUUID(), body]);
    const r = await p.pool.query(
      `insert into post_variants (workspace_id, post_id, connection_id, body, status, scheduled_at, scheduled_timezone, published_at, retry_at, external_url, external_post_id)
       values ($1, $2, $3, $4, $5, $6, 'Asia/Kolkata', $7, $8, $9, $10) returning id`,
      [ws, post.rows[0].id, connection, body, v.status, at(v.at), v.status === "published" ? at(v.at) : null, v.retryAt ? at(v.retryAt) : null, v.url ?? null, v.url ? `ext-${label}` : null],
    );
    if (v.attempt) {
      await p.pool.query(
        "insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, error_message) values ($1, $2, 1, $3, $4, $5)",
        [ws, r.rows[0].id, `${r.rows[0].id}:1`, v.attempt, v.error ?? null],
      );
    }
    ids.set(label, { post: post.rows[0].id as string, variant: r.rows[0].id as string });
    return r.rows[0].id as string;
  }

  const render = async (q: { view?: string; week?: string; month?: string; day?: string } = {}) => renderToStaticMarkup(await WeekPage({ searchParams: Promise.resolve(q) }));
  const chipsOf = (html: string) =>
    [...html.matchAll(/<a class="cal-chip"[^>]*data-id="([^"]+)"[^>]*aria-label="([^"]*)"[^>]*title="([^":]*):[^"]*"[^>]*href="(\/posts\/[^"]+)">[\s\S]*?data-testid="cal-state">([^<]*)<\/span>/g)].map((m) => ({ variant: m[1], aria: m[2], href: m[4], label: m[5], platform: m[3] }));
  const listRows = (html: string) =>
    [...html.matchAll(/<li class="wk-row"[^>]*data-testid="week-row">([\s\S]*?)<\/li>/g)].map((m) => ({
      platform: /<span class="wk-plat">([\s\S]*?)<\/span>/.exec(m[1])![1].replace(/<[^>]+>/g, "").trim(),
      label: /<span class="tchip" data-state="[^"]*">([^<]*)<\/span>/.exec(m[1])![1],
      href: /<a class="link-btn" href="(\/posts\/[^"]+)">Open post/.exec(m[1])![1],
    }));
  const key = (x: { href: string; platform: string; label: string }) => `${x.href}|${x.platform}|${x.label}`;
  const section = (html: string, ymd: string) => new RegExp(`<section class="cal-day" id="day-${ymd}"[\\s\\S]*?</section>`).exec(html)?.[0] ?? "";
  const hrefOf = (label: string) => `/posts/${ids.get(label)!.post}`;

  it("seeds every state, in and out of the week (and another workspace with the same days)", async () => {
    await variant("live", { status: "published", at: "2026-12-14T03:30:00Z", url: "https://bsky.app/profile/t/post/1" });
    await variant("failed", { platform: "linkedin", status: "failed", at: "2026-12-15T09:00:00Z", attempt: "failed", error: "LinkedIn refused this post. Nothing was posted." });
    await variant("sending", { platform: "x", status: "publishing", at: "2026-12-17T08:10:00Z", attempt: "started" });
    await variant("fri-bsky", { status: "scheduled", at: "2026-12-18T09:00:00Z" });
    await variant("fri-x", { platform: "x", status: "scheduled", at: "2026-12-18T09:00:00Z" });
    await variant("sat-li", { platform: "linkedin", status: "scheduled", at: "2026-12-19T04:00:00Z" });
    await variant("missed", { status: "missed", at: "2026-12-16T05:00:00Z" });
    await variant("paused", { platform: "linkedin", status: "paused", at: "2026-12-17T12:00:00Z" });
    await variant("not-sure", { platform: "linkedin", status: "publishing", at: "2026-12-17T07:00:00Z", attempt: "unknown", error: "We could not read LinkedIn's answer, so Spectravo cannot tell if this went out. Open LinkedIn and look at Posts." });
    await variant("overdue", { status: "scheduled", at: "2026-12-10T09:00:00Z" });
    await variant("old-failed", { status: "failed", at: "2026-11-20T09:00:00Z", attempt: "failed", error: "Bluesky is not answering. Nothing was posted." });
    for (let i = 0; i < 5; i++) await variant(`tue22-${i}`, { platform: i % 2 ? "x" : "bluesky", status: "scheduled", at: `2026-12-22T0${3 + i}:00:00Z` });
    await variant("cancelled", { status: "cancelled", at: "2026-12-18T10:00:00Z" });
    await variant("draft", { status: "draft", at: "2026-12-18T11:00:00Z" });
    const o = await p.pool.query("insert into workspaces (name) values ('s188 other') returning id");
    otherWs = o.rows[0].id as string;
    const ou = await p.pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [otherWs, `other-${randomUUID()}@example.test`]);
    const oc = await p.pool.query(
      `insert into connections (workspace_id, user_id, platform, external_account_id, account_label, access_token_enc, key_version, status, hard_expires_at)
       values ($1, $2, 'linkedin', 'other-li', 'someone else', 'FIXTURE-NOT-A-TOKEN', 1, 'active', $3) returning id`,
      [otherWs, ou.rows[0].id, at("2026-12-16T08:30:00Z")],
    );
    for (const [i, s] of ["published", "scheduled", "failed"].entries()) {
      await variant(`other-${i}`, { platform: "linkedin", status: s, at: `2026-12-1${5 + i}T09:00:00Z`, body: `SOMEONE ELSE ${i}`, attempt: s === "failed" ? "failed" : undefined, error: "x" }, otherWs, ou.rows[0].id as string, oc.rows[0].id as string);
    }
    expect(ids.size).toBe(11 + 5 + 2 + 3);
  });

  it("/week is the WEEK GRID now (the list is ?view=list): seven days, Monday first, the person's zone named, one chip per post in the window", async () => {
    const html = await render();
    expect(html).toContain('data-testid="cal-week"');
    expect(html).not.toContain('data-testid="week-row"');
    expect(html).toContain("Your schedule in <strong>Asia/Kolkata</strong>");
    expect(html).toContain("14 - 20 Dec 2026");
    expect([...html.matchAll(/data-testid="cal-day" data-ymd="([\d-]+)"/g)].map((m) => m[1])).toEqual(["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"]);
    const chips = chipsOf(html);
    const hrefs = chips.map((c) => c.href);
    for (const l of ["live", "failed", "sending", "fri-bsky", "fri-x", "sat-li", "missed", "paused", "not-sure"]) expect(hrefs, l).toContain(hrefOf(l));
    expect(hrefs).not.toContain(hrefOf("tue22-0")); // another week
    expect(hrefs).not.toContain(hrefOf("cancelled")); // drafts and cancelled posts are not on this screen
    expect(hrefs).not.toContain(hrefOf("draft"));
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });

  it("each chip sits on the day and at the time of the person's clock (09:00 UTC is 14:30 in Kolkata)", async () => {
    const html = await render();
    expect(section(html, "2026-12-18")).toMatch(/data-id="[^"]+"[^>]*aria-label="14:30 Scheduled Calendar test fri-bsky\. Bluesky, Friday 18 December"/);
    expect(section(html, "2026-12-18")).toContain(hrefOf("fri-x"));
    expect(section(html, "2026-12-14")).toContain(hrefOf("live"));
    expect(section(html, "2026-12-14")).toContain(">09:00</time>"); // 03:30 UTC
    expect(section(html, "2026-12-15")).toContain(hrefOf("failed"));
    expect(section(html, "2026-12-16")).toContain(hrefOf("missed"));
    expect(section(html, "2026-12-19")).toContain(hrefOf("sat-li"));
    expect(section(html, "2026-12-17")).toContain('data-today="true"');
    expect(section(html, "2026-12-17")).toContain('data-testid="cal-now"'); // 13:30
  });

  it("the state words are the shared ones: Live, Failed, Publishing, Scheduled, Missed, Paused, Not sure yet, and Overdue for a post well past its time", async () => {
    const html = await render();
    const word = (label: string) => chipsOf(html).find((c) => c.href === hrefOf(label))?.label;
    expect(word("live")).toBe("Live");
    expect(word("failed")).toBe("Failed");
    expect(word("sending")).toBe("Publishing");
    expect(word("fri-bsky")).toBe("Scheduled");
    expect(word("missed")).toBe("Missed");
    expect(word("paused")).toBe("Paused");
    expect(word("not-sure")).toBe("Not sure yet");
    expect(word("overdue")).toBe("Overdue");
  });

  it("overdue and old posts are shown where the list puts them (listed with their date), never moved onto a day", async () => {
    const html = await render();
    expect(section(html, "2026-12-10")).toBe(""); // not on this week's days
    const lane = /data-testid="cal-outside"[\s\S]*?<\/section>/.exec(html)![0];
    expect(lane).toContain(hrefOf("overdue"));
    expect(lane).toContain(hrefOf("old-failed"));
    expect(lane).toContain("Thu 10 Dec, 14:30");
    expect(lane).toContain("Fri 20 Nov, 14:30");
    expect(lane).toContain("Overdue");
    for (let d = 14; d <= 20; d++) {
      const s = section(html, `2026-12-${d}`);
      expect(s).not.toContain(hrefOf("overdue"));
      expect(s).not.toContain(hrefOf("old-failed"));
    }
  });

  it("the lines at the top are the list's own: failed, missed, paused and late are counted; the unsure post is asked about", async () => {
    const html = await render();
    expect(html).toContain('data-testid="needs-you"');
    expect(html).toMatch(/data-testid="needs-you"[\s\S]*?2 posts failed, 1 post was missed, 1 post is paused and 1 post is late and will not be posted\. Nothing was posted for them\./);
    expect(html).toContain('data-testid="needs-check"');
  });

  it("THE GRID AND THE LIST AGREE: for every week, the same posts, the same platform names and the same state words (and the same count)", async () => {
    for (const week of [null, "2026-12-07", "2026-12-21", "2026-11-30"]) {
      const q = week ? { week } : {};
      const grid = chipsOf(await render({ ...q, view: "week" }));
      const list = listRows(await render({ ...q, view: "list" }));
      expect(grid.length, `week ${week}`).toBe(list.length);
      expect(grid.map(key).sort(), `week ${week}`).toEqual(list.map(key).sort());
    }
    // sanity: the current week really has something in both (so the equality above is not 0 = 0)
    expect(listRows(await render({ view: "list" })).length).toBeGreaterThanOrEqual(11);
  });

  it("THE MONTH AND THE LIST AGREE: every row of every week of December's grid is in the month, with the same words", async () => {
    const monthHtml = await render({ view: "month" });
    // a day with more than three posts shows three and "+N more": the rest are on the opened day
    const crowded = [...monthHtml.matchAll(/data-testid="cal-more" href="[^"]*day=([\d-]+)#cal-day"/g)].map((m) => m[1]);
    expect(crowded).toContain("2026-12-22");
    const month = [...chipsOf(monthHtml)];
    for (const day of crowded) {
      const panel = /data-testid="cal-day-panel"[\s\S]*?<\/section>/.exec(await render({ view: "month", day }))![0];
      for (const c of chipsOf(panel)) if (!month.some((m) => m.variant === c.variant)) month.push(c);
    }
    const byKey = new Map(month.map((c) => [key(c), c]));
    let seen = 0;
    for (const week of ["2026-11-30", "2026-12-07", "2026-12-14", "2026-12-21", "2026-12-28"]) {
      for (const row of listRows(await render({ view: "list", week }))) {
        // a row the list carries over from an earlier time (on the current week only) is in the month too, in its lane or on its day
        expect(byKey.has(key(row)), `${week} ${key(row)}`).toBe(true);
        seen++;
      }
    }
    expect(seen).toBeGreaterThanOrEqual(15);
    expect(new Set(month.map((c) => c.variant)).size).toBe(month.length); // no post twice
  });

  it("the month: three chips and '+2 more' on a day with five; ?day= opens that day with all five; the opened day is marked", async () => {
    const html = await render({ view: "month" });
    expect(html).toContain('data-testid="cal-month"');
    const cell = /<div class="cal-mcell" id="day-2026-12-22"[\s\S]*?<div class="cal-mchips">[\s\S]*?<\/div><\/div>/.exec(html)![0];
    expect(chipsOf(cell)).toHaveLength(3);
    expect(cell).toMatch(/\+2 more/);
    expect(cell).toContain('href="/week?view=month&amp;day=2026-12-22#cal-day"');
    expect(html).not.toContain('data-testid="cal-day-panel"');
    const opened = await render({ view: "month", day: "2026-12-22" });
    const panel = /data-testid="cal-day-panel"[\s\S]*?<\/section>/.exec(opened)![0];
    expect(chipsOf(panel).map((c) => c.href)).toEqual([0, 1, 2, 3, 4].map((i) => hrefOf(`tue22-${i}`)));
    expect(panel).toContain("Tuesday 22 December");
    expect(panel).toContain(">5 posts<");
    expect(opened).toMatch(/id="day-2026-12-22"[^>]*data-selected="true"/);
    // a day that is not on the grid, or not a date, opens nothing
    for (const bad of ["2026-02-30", "nonsense"]) expect(await render({ view: "month", day: bad })).not.toContain('data-testid="cal-day-panel"');
    expect(await render({ view: "month", month: "2026-12", day: "2025-01-01" })).not.toContain('data-testid="cal-day-panel"'); // a real date, but not on December's grid
    const alone = await render({ view: "month", day: "2025-01-01" }); // a day alone opens its own month
    expect(alone).toContain("January 2025");
    expect(alone).toContain('data-testid="cal-day-panel" data-ymd="2025-01-01"');
    // another month
    expect(await render({ view: "month", month: "2027-02" })).toContain("February 2027");
  });

  it("the day the LinkedIn login ends is marked, in the week, in the month and in the opened day; the other workspace's login is not", async () => {
    const week = await render();
    expect(section(week, "2026-12-19")).toContain("LinkedIn login ends");
    expect(section(week, "2026-12-19")).toContain('<span class="num">14:00</span>');
    expect(week.match(/data-testid="login-ends"/g)).toHaveLength(1); // not on 16 Dec (the other workspace's date)
    const month = await render({ view: "month", day: "2026-12-19" });
    expect(month.match(/data-testid="login-ends"/g)).toHaveLength(2);
    expect(/id="day-2026-12-19"[\s\S]*?LinkedIn login ends/.test(month)).toBe(true);
    expect((await render({ week: "2026-12-21" })).match(/login-ends/g)).toBeNull();
    expect((await render({ view: "month", month: "2027-02" })).match(/login-ends/g)).toBeNull();
    expect(week).not.toContain("LinkedIn login ended");
  });

  it("a date that has passed says 'ended'; no stored date shows nothing (it is never invented); the posts after it stay what describeVariant says", async () => {
    await p.pool.query("update connections set hard_expires_at = $2, status = 'expired' where id = $1", [liConn, at("2026-12-16T08:30:00Z")]);
    const html = await render();
    expect(section(html, "2026-12-16")).toContain("LinkedIn login ended");
    expect(html).not.toContain("LinkedIn login ends");
    expect(chipsOf(html).find((c) => c.href === hrefOf("sat-li"))!.label).toBe("Scheduled"); // after the date, not re-labelled
    await p.pool.query("update connections set hard_expires_at = null where id = $1", [liConn]);
    expect(await render()).not.toMatch(/LinkedIn login (ends|ended)/);
    await p.pool.query("update connections set hard_expires_at = $2, status = 'active' where id = $1", [liConn, at("2026-12-19T08:30:00Z")]);
    expect(await render()).toContain("LinkedIn login ends");
  });

  it("another workspace's posts never appear: not in the week, the month, the list, a day, or the lane", async () => {
    const views: Array<Record<string, string>> = [{}, { view: "month" }, { view: "list" }, { view: "month", day: "2026-12-16" }, { week: "2026-12-14" }, { view: "list", week: "2026-12-14" }, { view: "month", month: "2026-12" }];
    for (const q of views) {
      const html = await render(q);
      expect(html, JSON.stringify(q)).not.toContain("SOMEONE ELSE");
      for (const i of [0, 1, 2]) expect(html).not.toContain(ids.get(`other-${i}`)!.post);
    }
    // and the other person sees only their own
    signedIn = { userId: (await p.pool.query("select id from users where workspace_id = $1", [otherWs])).rows[0].id as string, workspaceId: otherWs, email: "other@example.test" };
    try {
      const theirs = chipsOf(await render());
      const mine = [0, 1, 2].map((i) => `/posts/${ids.get(`other-${i}`)!.post}`);
      expect(theirs.length).toBeGreaterThan(0);
      expect(theirs.every((c) => mine.includes(c.href))).toBe(true);
      expect(theirs.map((c) => c.href)).not.toContain(hrefOf("live"));
    } finally {
      signedIn = { userId: p.userId, workspaceId: p.workspaceId, email: "cal@example.test" };
    }
  });

  it("the person's time zone decides the day: the same posts, another zone, another column; and a bad zone name reads as UTC", async () => {
    // fri-bsky and fri-x are 09:00 UTC on Friday 18 Dec; "sat-li" is 04:00 UTC on Saturday 19 Dec.
    const where = async (tz: string) => {
      await p.pool.query("update users set timezone = $2 where id = $1", [p.userId, tz]);
      const html = await render();
      return (label: string) => (["14", "15", "16", "17", "18", "19", "20"].find((d) => section(html, `2026-12-${d}`).includes(hrefOf(label))) ?? "-");
    };
    try {
      let w = await where("Asia/Kolkata");
      expect([w("fri-bsky"), w("sat-li")]).toEqual(["18", "19"]);
      w = await where("America/Los_Angeles"); // 01:00 Fri and 20:00 Fri
      expect([w("fri-bsky"), w("sat-li")]).toEqual(["18", "18"]);
      w = await where("Pacific/Auckland"); // 22:00 Fri and 17:00 Sat
      expect([w("fri-bsky"), w("sat-li")]).toEqual(["18", "19"]);
      w = await where("Pacific/Kiritimati"); // +14: 23:00 Fri, 18:00 Sat
      expect([w("fri-bsky"), w("sat-li")]).toEqual(["18", "19"]);
      w = await where("Etc/GMT+12"); // -12: 21:00 Thu, 16:00 Fri
      expect([w("fri-bsky"), w("sat-li")]).toEqual(["17", "18"]);
      w = await where("Not/AZone");
      expect([w("fri-bsky"), w("sat-li")]).toEqual(["18", "19"]); // UTC
      expect(await render()).toContain("Your schedule in <strong>UTC</strong>");
    } finally {
      await p.pool.query("update users set timezone = 'Asia/Kolkata' where id = $1", [p.userId]);
    }
  });

  it("over a clock change: on the day the clocks jump forward in New York the posts are on that Sunday at 01:59, 03:00 and 03:30 (there is no 02:xx)", async () => {
    await p.pool.query("update users set timezone = 'America/New_York' where id = $1", [p.userId]);
    try {
      await variant("dst-a", { status: "scheduled", at: "2026-03-08T06:59:00Z", body: "dst a" });
      await variant("dst-b", { status: "scheduled", at: "2026-03-08T07:00:00Z", body: "dst b" });
      await variant("dst-c", { platform: "x", status: "scheduled", at: "2026-03-08T07:30:00Z", body: "dst c" });
      await variant("dst-prev", { status: "scheduled", at: "2026-03-09T03:59:00Z", body: "dst prev" }); // 23:59 EDT, still Sunday 8 March
      const html = await render({ week: "2026-03-02" });
      expect(html).toContain("2 - 8 Mar 2026");
      const sunday = section(html, "2026-03-08");
      expect([...sunday.matchAll(/data-id="[^"]+"[^>]*aria-label="(\d\d:\d\d) [^"]*\. [^,"]+, Sunday 8 March"/g)].map((m) => m[1])).toEqual(["01:59", "03:00", "03:30", "23:59"]);
      expect(section(html, "2026-03-09")).toBe("");
      const next = await render({ week: "2026-03-09" });
      expect(chipsOf(next)).toHaveLength(0);
      const month = await render({ view: "month", month: "2026-03" });
      expect(/id="day-2026-03-08"[\s\S]*?data-count="4"/.test(month)).toBe(true);
    } finally {
      await p.pool.query("update users set timezone = 'Asia/Kolkata' where id = $1", [p.userId]);
    }
  });

  it("the List is the old screen: its four sections, its rows, its words; only its own links carry ?view=list", async () => {
    const html = await render({ view: "list" });
    for (const s of ["coming", "live", "failed", "missed"]) expect(html).toContain(`data-testid="week-${s}"`);
    expect(html).toContain('data-testid="week-paused"');
    expect(html).toContain('data-testid="week-late"');
    expect(html).not.toContain("cal-week");
    expect(html).toContain("Your <em>week.</em>");
    expect(html).toContain("Monday to Sunday, times in <strong>Asia/Kolkata</strong>");
    expect(html).toContain('data-testid="week-earlier" href="/week?view=list&amp;week=2026-12-07"');
    expect(html).toContain('data-testid="week-later" href="/week?view=list&amp;week=2026-12-21"');
    const past = await render({ view: "list", week: "2026-12-07" });
    expect(past).toContain('data-testid="week-today" href="/week?view=list"');
    expect(html.match(/data-testid="cal-tab-/g)).toHaveLength(3);
    expect(/aria-current="page" data-testid="cal-tab-list"/.test(html)).toBe(true);
  });

  it("the switch is on every view, the open one marked, and it keeps the stretch of time", async () => {
    const tabs = (html: string) => [...html.matchAll(/<a (?:aria-current="page" )?data-testid="cal-tab-(\w+)" href="([^"]+)"/g)].map((m) => [m[1], m[2]]);
    expect(tabs(await render({ week: "2026-12-21" }))).toEqual([["week", "/week?week=2026-12-21"], ["month", "/week?view=month"], ["list", "/week?view=list&amp;week=2026-12-21"]]);
    expect(tabs(await render({ view: "month", month: "2027-02" }))).toEqual([["week", "/week?week=2027-02-01"], ["month", "/week?view=month&amp;month=2027-02"], ["list", "/week?view=list&amp;week=2027-02-01"]]);
    expect(tabs(await render({ view: "list", week: "2026-12-07" }))).toEqual([["week", "/week?week=2026-12-07"], ["month", "/week?view=month"], ["list", "/week?view=list&amp;week=2026-12-07"]]);
    expect(tabs(await render({ view: "month", day: "2026-12-30" }))[0]).toEqual(["week", "/week?week=2026-12-28"]);
  });

  it("anything odd in the address is the current week (never an error): view, week, month and day junk", async () => {
    for (const q of [{ view: "banana" }, { week: "zzz" }, { week: "2026-13-45" }, { view: "month", month: "zzz" }, { view: "month", day: "2026-99-99" }, { view: "week", day: "2026-12-18" }]) {
      const html = await render(q);
      expect(html, JSON.stringify(q)).toMatch(/data-testid="cal-(week|month)"/);
    }
    expect(await render({ view: "banana" })).toContain("14 - 20 Dec 2026");
  });

  it("an empty week says so in plain words, and the grid is still there; a person with no posts at all sees how it works", async () => {
    expect(await render({ week: "2027-06-07" })).toContain("Nothing is scheduled for that week yet.");
    expect(await render({ week: "2026-06-01" })).toContain("Nothing was scheduled or sent in that week.");
    expect(await render({ view: "month", month: "2027-06" })).toContain("Nothing is scheduled for that month yet.");
    const fresh = await p.pool.query("insert into workspaces (name) values ('s188 fresh') returning id");
    const u = await p.pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [fresh.rows[0].id, `fresh-${randomUUID()}@example.test`]);
    signedIn = { userId: u.rows[0].id as string, workspaceId: fresh.rows[0].id as string, email: "fresh@example.test" };
    try {
      for (const view of ["week", "month", "list"]) {
        const html = await render({ view });
        expect(html, view).toContain("Nothing here yet. This is how it works.");
        expect(html, view).toContain("Write your first post");
        // S-197 L2: the grids have no 'Coming up' (only the list has), so their first steps must not point at it
        if (view === "list") expect(html, view).toContain("It waits here under Coming up");
        else {
          expect(html, view).not.toContain("Coming up");
          expect(html, view).toContain("It shows here on its day as Scheduled, then Live with a link to the real post.");
        }
      }
    } finally {
      signedIn = { userId: p.userId, workspaceId: p.workspaceId, email: "cal@example.test" };
      await p.pool.query("delete from workspaces where id = $1", [fresh.rows[0].id]);
    }
  });

  it("more rows than the list holds: the week and the list say 'showing the first 300 of 310' with a way to download everything; the month does not cut, it counts (all 310 on the day)", async () => {
    const w = await p.pool.query("insert into workspaces (name) values ('s188 big') returning id");
    bigWs = w.rows[0].id as string;
    const u = await p.pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [bigWs, `big-${randomUUID()}@example.test`]);
    const c = await p.pool.query(
      `insert into connections (workspace_id, user_id, platform, external_account_id, account_label, access_token_enc, key_version, status) values ($1, $2, 'x', 'big-x', 'big', 'FIXTURE-NOT-A-TOKEN', 1, 'active') returning id`,
      [bigWs, u.rows[0].id],
    );
    await p.pool.query(
      `with np as (insert into posts (workspace_id, user_id, client_request_id, body) select $1, $2, gen_random_uuid(), 'big ' || g from generate_series(1, 310) g returning id, body)
       insert into post_variants (workspace_id, post_id, connection_id, body, status, scheduled_at, scheduled_timezone)
       select $1, id, $3, body, 'scheduled', timestamptz '2026-12-18 03:00+00' + (row_number() over () || ' minutes')::interval, 'Asia/Kolkata' from np`,
      [bigWs, u.rows[0].id, c.rows[0].id],
    );
    signedIn = { userId: u.rows[0].id as string, workspaceId: bigWs, email: "big@example.test" };
    try {
      for (const q of [{}, { view: "list" }]) {
        const html = await render(q);
        expect(html, JSON.stringify(q)).toContain('data-testid="week-truncated"');
        expect(html).toContain("Showing the first 300 of 310 lines.");
        expect(html).toContain("Download everything");
      }
      expect(chipsOf(await render({})).length).toBe(300);
      // the month reads the numbers from the database: nothing is left out, so it has nothing to apologise for (the cut is the week's and the list's)
      const month = await render({ view: "month" });
      expect(month).not.toContain('data-testid="week-truncated"');
      expect(month).toContain('data-testid="cal-mday" data-ymd="2026-12-18"');
      expect(/id="day-2026-12-18"[^>]*data-count="310"/.test(month)).toBe(true);
    } finally {
      signedIn = { userId: p.userId, workspaceId: p.workspaceId, email: "cal@example.test" };
    }
  });

  it("the page writes nothing: every table it can see has the same rows and the same last-change time after all the views", async () => {
    const snap = async () =>
      (await p.pool.query(
        `select (select count(*) from posts) as posts, (select count(*) from post_variants) as variants, (select coalesce(max(updated_at)::text, '') from post_variants) as v_at,
                (select count(*) from publish_attempts) as attempts, (select count(*) from connections) as conns, (select coalesce(max(updated_at)::text, '') from connections) as c_at,
                (select count(*) from users) as users, (select coalesce(max(timezone), '') from users) as tz`,
      )).rows[0];
    const before = await snap();
    for (const q of [{}, { view: "month" }, { view: "list" }, { view: "month", day: "2026-12-22" }, { week: "2026-12-21" }, { view: "month", month: "2027-01" }]) await render(q);
    expect(await snap()).toEqual(before);
  });

  it("a post that is being sent (or that nobody is sure of) brings the 'this screen does not refresh' line, in the week and in the month", async () => {
    expect(await render()).toContain("This screen does not refresh by itself");
    expect(await render({ view: "month" })).toContain("This screen does not refresh by itself");
  });

  it("without a login there is nothing to see: the page sends the visitor to the front door", async () => {
    const was = signedIn;
    signedIn = null;
    try {
      await expect(render()).rejects.toThrow("redirect /");
      await expect(render({ view: "month" })).rejects.toThrow("redirect /");
    } finally {
      signedIn = was;
    }
  });
});
