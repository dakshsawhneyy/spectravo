// S-309 L1: the ONE-post walk (the Skeptic's C1, S-306) through the REAL worker tick (Postgres + FakeBluesky over real HTTP) and the REAL Analytics page.
// One Bluesky post goes out; every answer to "read this post" is one Spectravo does not understand (unreadable). The worker's own tick makes the history and the
// page is rendered at the end of every day. What it proves: the note under the unreadable post and the state line above it are, on EVERY day, the sentence that is
// true of the state row (an independent derivation written here, from SQL), and what a sentence promises is what the worker then does:
//   - "will try once more when one of these posts is next due to be read (...), not before {day}": no call is made before that day (the day is parsed from the PAGE text);
//   - "will try once more when one of these posts is next due to be read (1, 7 and 28 days ...)": no call on the days between; the next call is at the next slot;
//   - nothing says "tomorrow" on any day (S-306 walk C1: it said so on four days with zero calls).
// Nothing reaches a real host: BLUESKY_APPVIEW_URL points at the fake. Skipped when TEST_DATABASE_URL is not set (CI sets it).
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { writeFileSync } from "node:fs";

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
vi.mock("next/image", () => ({
  default: ({ src, alt, className }: { src: string | { src: string }; alt: string; className?: string }) => createElement("img", { src: typeof src === "string" ? src : src.src, alt, className }),
}));
vi.mock("@/components/sv/sv-shell", () => ({
  SvShell: ({ children, active }: { children: ReactNode; active: string }) => createElement("div", { "data-testid": "shell", "data-active": active }, children),
  whoIs: (email: string) => ({ name: email, initials: "T" }),
}));

import { FakeBluesky } from "@/test-support/fake-bluesky";
import { atUri, setupAnalyticsDb, type AnalyticsDb } from "@/test-support/analytics-db";
import { READERS } from "@/worker/jobs/analytics";
import { runAnalyticsTick } from "@/lib/analytics/run";
import AnalyticsPage from "@/app/analytics/page";

const url = process.env.TEST_DATABASE_URL;
const H = 3_600_000;
const DAY = 24 * H;
const T0 = new Date("2026-12-01T14:00:00Z"); // the post goes out
const DAYS = 10;
const NOTE_HEAD = "Spectravo could not read the numbers of 1 of your 1 post, so it left that post out and did not guess. ";
const TEXT = {
  retry: (day: string) => `It will try once more when one of these posts is next due to be read (1, 7 and 28 days after it went out), not before ${day}.`,
  retryDue: "It will try once more when one of these posts is next due to be read (1, 7 and 28 days after it went out).",
  probe: "It has used its one more try, and now looks at one new post a day until it can read one.",
  rule: "It reads each post 1, 7 and 28 days after it went out, and asks once more a day after a read it could not understand.",
};
const dayOf = (d: Date) => `${d.getUTCDate()} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()]}`;

describe.skipIf(!url)("[S-309 L1] a ONE-post walk: what the note and the state line say is what the worker does (real tick, real page)", () => {
  const fake = new FakeBluesky();
  let db: AnalyticsDb;
  let saved: string | undefined;
  let clock = T0;

  beforeAll(async () => {
    for (const m of ["log", "warn", "info", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {});
    await fake.start();
    saved = process.env.BLUESKY_APPVIEW_URL;
    process.env.BLUESKY_APPVIEW_URL = fake.url;
    db = await setupAnalyticsDb();
    vi.useFakeTimers({ toFake: ["Date"] });
  }, 60_000);
  afterAll(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (saved === undefined) delete process.env.BLUESKY_APPVIEW_URL;
    else process.env.BLUESKY_APPVIEW_URL = saved;
    await db?.cleanup();
    await fake.stop();
  }, 60_000);
  afterEach(async () => {
    await db.cleanup();
  });

  const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");
  const testid = (html: string, id: string) => {
    const m = html.match(new RegExp(`data-testid="${id}"[^>]*>([\\s\\S]*?)</(?:p|b|li|section|div|ul|span)>`));
    return m ? text(m[1]).trim() : null;
  };

  /** the sentence that is true of the state row at `now`: written here from the row, not taken from the app's own function */
  function expectedNote(row: { v: number | null; at: Date | null } | undefined, now: Date): string {
    if (!row || row.v === null || row.v !== 1) return TEXT.rule; // READER_VERSION is 1 in this release; a stop of another version does not hold
    if (row.at === null) return TEXT.probe;
    return row.at.getTime() > now.getTime() ? TEXT.retry(dayOf(row.at)) : TEXT.retryDue;
  }

  it("days 0 to 9: every day's note is the true one, 'tomorrow' is never said, and a day named for the retry is never early", async () => {
    const ws = await db.workspace();
    await db.pool.query("update users set timezone = 'UTC', display_name = 'Walker' where id = $1", [ws.userId]);
    signedIn = { userId: ws.userId, workspaceId: ws.workspaceId, email: "walk@example.test" };
    const conn = await db.connection(ws, { createdAt: new Date(T0.getTime() - 100 * DAY) });
    fake.requests.length = 0;
    fake.publicPosts.clear();
    fake.publicProfiles.clear();
    fake.publicProfiles.set(conn.did, { followersCount: 100 });
    const address = atUri(conn.did, "walk0one1");
    const variantId = await db.published(ws, conn.id, { at: T0, address });
    const callAt: Date[] = [];
    // every "read this post" is answered with other field names: nothing the reader understands (the whole call is unreadable)
    fake.publicHook = (route, u) => {
      if (route !== "getPosts") return undefined;
      callAt.push(clock);
      return { status: 200, body: { posts: u.searchParams.getAll("uris").map((x) => ({ uri: x, likes: 1, replies: 1, reposts: 1, quotes: 1 })) } };
    };

    const tick = () => runAnalyticsTick({ pool: db.pool, readers: READERS, now: () => clock, onlyConnections: [conn.id] });
    type Seen = { at: Date; note: string | null; line: string | null; row: { v: number | null; at: Date | null } | undefined; calls: number };
    const seen: Seen[] = [];
    for (let h = 0; h <= DAYS * 24; h++) {
      clock = new Date(T0.getTime() + h * H);
      await tick();
      const endOfDay = clock.getUTCHours() === 23;
      if (!endOfDay) continue;
      vi.setSystemTime(clock);
      const html = renderToStaticMarkup(await AnalyticsPage({ searchParams: Promise.resolve({}) }));
      const st = (await db.pool.query("select posts_unreadable_version as v, posts_unreadable_retry_at as at from analytics_state where connection_id = $1", [conn.id])).rows[0] as { v: number | null; at: Date | null } | undefined;
      seen.push({ at: clock, note: testid(html, "card-notes"), line: testid(html, "card-state"), row: st, calls: callAt.length });
    }

    // an evidence table for the report (one line per day)
    const table = seen.map((s, d) => `day ${d} (${dayOf(s.at)}) calls so far ${s.calls} | retry_at ${s.row?.at ? s.row.at.toISOString() : "null"} v=${s.row?.v ?? "null"} | note: ${s.note ? s.note.replace(NOTE_HEAD, "") : "none"}`).join("\n");
    if (process.env.S309_WALK_OUT) writeFileSync(process.env.S309_WALK_OUT, `${table}\ncalls at: ${callAt.map((c) => c.toISOString()).join(", ")}\n`);

    // 1. every day's note is the true sentence of that day's state row (and exists whenever the post is unreadable)
    for (const s of seen) {
      if (s.note === null) {
        // before the first read there is no unreadable post to talk about
        expect(s.calls, `a note is missing on ${dayOf(s.at)} with ${s.calls} calls`).toBe(0);
        continue;
      }
      expect(s.note, dayOf(s.at)).toBe(`${NOTE_HEAD}${expectedNote(s.row, s.at)}`);
      expect(s.note, dayOf(s.at)).not.toContain("tomorrow");
      if (s.line) expect(s.line, dayOf(s.at)).not.toContain("tomorrow");
    }
    // 2. the walk covered the cases this test is about
    const kinds = new Set(seen.filter((s) => s.note).map((s) => (s.note!.endsWith(TEXT.retryDue) ? "retry_due" : s.note!.endsWith(TEXT.probe) ? "probe" : s.note!.endsWith(TEXT.rule) ? "rule" : "retry")));
    expect([...kinds].sort()).toEqual(expect.arrayContaining(["probe", "retry", "retry_due"].sort()));
    // 3. the promises hold
    const callsAfter = (t: Date) => callAt.filter((c) => c.getTime() > t.getTime());
    for (const s of seen) {
      if (!s.note) continue;
      if (s.note.endsWith(TEXT.retryDue)) {
        // "when one of these posts is next due": nothing is asked until a slot of the post falls due (the 7-day slot), and then it is asked
        const next = callsAfter(s.at)[0];
        if (next) expect(next.getTime(), `the call after ${dayOf(s.at)}`).toBeGreaterThanOrEqual(T0.getTime() + 7 * DAY);
      }
      // [S-311 L1a] "not before {day}": the day the PAGE names (read from the note, not from the row) is not after the first call that follows it, and the state line names the same day
      const dayNamed = s.note.match(/, not before (\d{1,2}) (\w{3})\.$/);
      if (dayNamed) {
        const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].indexOf(dayNamed[2]);
        let year = s.at.getUTCFullYear();
        if (mon < s.at.getUTCMonth() - 6) year += 1; // a named day after New Year
        const namedStart = Date.UTC(year, mon, Number(dayNamed[1]));
        expect(namedStart, `the named day on ${dayOf(s.at)} is in the future`).toBeGreaterThan(s.at.getTime() - DAY);
        const next = callsAfter(s.at)[0];
        if (next) expect(next.getTime(), `the call after ${dayOf(s.at)} is not before the named day ${dayNamed[1]} ${dayNamed[2]}`).toBeGreaterThanOrEqual(namedStart);
        expect(s.line, dayOf(s.at)).toContain(`not before ${dayNamed[1]} ${dayNamed[2]}, then looks at one new post a day`);
      }
      // [S-311 L1b] a state line, when there is one, never says "one new post a day" under a note that says the per-post rule
      if (s.line && s.note.endsWith(TEXT.rule)) expect(s.line, dayOf(s.at)).not.toContain("one new post a day");
    }
    // the retry that is "due" really does run when the post's next slot falls due, and it is the one retry: after it the row says "spent"
    const afterSlot = callAt.filter((c) => c.getTime() >= T0.getTime() + 7 * DAY);
    expect(afterSlot.length, "the retry ran at the 7-day slot").toBeGreaterThanOrEqual(1);
    expect(afterSlot[0].getTime() - (T0.getTime() + 7 * DAY)).toBeLessThanOrEqual(2 * H);
    expect(variantId).toBeTruthy();
  }, 280_000);
});
