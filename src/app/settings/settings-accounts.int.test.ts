import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { randomBytes, randomUUID } from "node:crypto";

// M5a A4: the Accounts card on /settings and the banner, read from a REAL Postgres through the real page function and the real banner reader.
// `next/headers` is a cookie jar, `next/navigation`'s redirect throws a marker, the page frame (SvShell) is a plain wrapper (as in connect-page.int.test.ts).
// Needs TEST_DATABASE_URL (already migrated). Skipped without it.
const url = process.env.TEST_DATABASE_URL;

const jar = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.cookies.has(name) ? { name, value: jar.cookies.get(name) } : undefined),
    set: (name: string, value: string) => void jar.cookies.set(name, value),
    delete: (name: string) => void jar.cookies.delete(name),
  }),
  headers: async () => new Headers(),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string): never => {
    throw new Error(`redirect ${to}`);
  },
  useRouter: () => ({ refresh() {} }),
}));
vi.mock("@/components/sv/sv-shell", () => ({
  SvShell: ({ children }: { children: ReactNode }) => createElement("div", null, children),
  whoIs: (email: string) => ({ name: email, initials: "T" }),
}));

const DAY = 86_400_000;

describe.skipIf(!url)("Settings: the LinkedIn Accounts card, and the banner (display only)", () => {
  let pool: import("pg").Pool;
  let auth: typeof import("@/lib/auth");
  let connections: typeof import("@/lib/connections");
  let Settings: typeof import("./page").default;
  let banner: typeof import("@/components/wizard/expiry-banner");
  const made: string[] = [];

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.ENCRYPTION_KEY ||= randomBytes(32).toString("base64");
    process.env.ENCRYPTION_KEY_VERSION ||= "1";
    pool = (await import("@/lib/db")).getPool();
    auth = await import("@/lib/auth");
    connections = await import("@/lib/connections");
    Settings = (await import("./page")).default;
    banner = await import("@/components/wizard/expiry-banner");
  }, 60_000);
  afterAll(async () => {
    for (const ws of made) await pool.query("delete from workspaces where id = $1", [ws]);
  });
  beforeEach(() => jar.cookies.clear());

  async function person(timezone = "Asia/Kolkata") {
    const workspaceId = (await pool.query("insert into workspaces (name) values ('a4 settings') returning id")).rows[0].id as string;
    made.push(workspaceId);
    const userId = (await pool.query("insert into users (workspace_id, email, timezone) values ($1, $2, $3) returning id", [workspaceId, `a4s-${randomUUID()}@example.test`, timezone])).rows[0].id as string;
    jar.cookies.clear();
    await auth.startSession(userId, workspaceId);
    return { workspaceId, userId };
  }
  /** Milliseconds from now to 12:00 IST on the calendar day `days` after today (IST): the calendar-day count in the words does not depend on the hour the test runs. */
  const noonIstIn = (days: number) => {
    const ist = new Date(Date.now() + 330 * 60_000);
    return Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + days, 6, 30) - Date.now();
  };
  async function login(w: { workspaceId: string; userId: string }, o: { endsInMs: number | null; status?: string; reason?: string; label?: string }) {
    const id = await connections.saveConnection({
      workspaceId: w.workspaceId,
      userId: w.userId,
      platform: "linkedin",
      credentials: { accessToken: "tok-aaaaaaaaaaaaaaaa", refreshToken: "", accountId: `m-${randomUUID()}`, accountLabel: o.label ?? "Asha Rao" },
      hardExpiresAt: o.endsInMs === null ? null : new Date(Date.now() + o.endsInMs),
      scopes: "openid,profile,w_member_social",
      refreshTokenOptional: true,
    });
    if (o.status) await pool.query("update connections set status = $2, status_reason = $3 where id = $1", [id, o.status, o.reason ?? null]);
    return id;
  }
  async function pausedPost(w: { workspaceId: string }, connectionId: string) {
    const pr = await pool.query("insert into posts (workspace_id, user_id, client_request_id, body) select $1, id, $2, 'a4 paused post' from users where workspace_id = $1 limit 1 returning id", [w.workspaceId, randomUUID()]);
    await pool.query(
      "insert into post_variants (workspace_id, post_id, connection_id, body, status, scheduled_at, scheduled_timezone) values ($1, $2, $3, 'a4 paused post', 'paused', now() + interval '1 hour', 'UTC')",
      [w.workspaceId, pr.rows[0].id, connectionId],
    );
  }
  const settings = async () => renderToStaticMarkup((await Settings({ searchParams: Promise.resolve({}) })) as ReactNode as never);
  const bannerHtml = async () => {
    const el = await banner.ExpiryBanner();
    return el ? renderToStaticMarkup(el as never) : "";
  };
  const linkedinRow = (html: string) => html.split("<li ").find((r) => r.includes('class="acc-row"') && r.includes('acc-name">LinkedIn')) ?? "";
  const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

  it("not connected: 'Connect LinkedIn' (the wizard works in this version), no countdown, no banner", async () => {
    await person();
    const html = await settings();
    const r = text(linkedinRow(html));
    expect(r).toContain("Not connected");
    expect(html).toContain('href="/connect/linkedin"');
    expect(r).toContain("Connect LinkedIn");
    expect(await bannerHtml()).toBe("");
  });

  it("connected with 41 days left: 'Connected as <name>. Login ends in 41 days (date, IST)', plain, no banner", async () => {
    const w = await person();
    await login(w, { endsInMs: noonIstIn(41) });
    const html = await settings();
    const r = linkedinRow(html);
    expect(r).toContain('data-kind="ok"');
    expect(text(r)).toMatch(/Connected as Asha Rao\. Login ends in 41 days \(\w{3}, \d{1,2} \w{3} 20\d\d, \d\d:\d\d IST\)\./);
    expect(await bannerHtml()).toBe("");
  });

  it("5 days left: the row is amber, the banner is on (and it is on the other pages too, because the shell holds it), with Reconnect", async () => {
    const w = await person();
    await login(w, { endsInMs: noonIstIn(5) });
    const r = linkedinRow(await settings());
    expect(r).toContain('data-kind="amber"');
    expect(text(r)).toContain("Login ends in 5 days");
    expect(text(r)).toContain("Reconnect LinkedIn");
    const b = await bannerHtml();
    expect(b).toContain('class="alert warn"');
    expect(text(b)).toContain("Your LinkedIn login ends in 5 days");
    expect(b).toContain('href="/connect/linkedin"');
  });

  it("12 hours left: red row, red banner", async () => {
    const w = await person();
    await login(w, { endsInMs: 12 * 3_600_000 });
    expect(linkedinRow(await settings())).toContain('data-kind="bad"');
    const b = await bannerHtml();
    expect(b).toContain('class="alert bad"');
    expect(text(b)).toMatch(/ends (today|tomorrow) \(/);
  });

  it("L2: the words follow the person's zone, on the card and in the banner (01:30 IST on the next date, a login ending 12 hours later is 'today' in India; UTC would say 'tomorrow')", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const t = new Date();
      t.setUTCHours(20, 0, 0, 0); // 20:00 UTC = 01:30 IST the next calendar day
      vi.setSystemTime(t);
      const w = await person();
      await login(w, { endsInMs: 12 * 3_600_000 }); // 13:30 IST, the same IST date
      expect(text(linkedinRow(await settings()))).toContain("Login ends today (");
      expect(text(await bannerHtml())).toContain("login ends today (");
    } finally {
      vi.useRealTimers();
    }
  });

  it("K2 (S-169 L4): the banner dates are in the PERSON's zone and name it: IST for India, the New York zone for New York, UTC only for UTC or a bad zone name", async () => {
    for (const [zone, shown] of [["Asia/Kolkata", /\(\w{3}, \d{1,2} \w{3,4} 20\d\d, \d\d:\d\d IST\)/], ["America/New_York", /\(\w{3}, \d{1,2} \w{3,4} 20\d\d, \d\d:\d\d GMT-[45]\)/], ["UTC", /\(\w{3}, \d{1,2} \w{3,4} 20\d\d, \d\d:\d\d UTC\)/], ["Not/AZone", /\(\w{3}, \d{1,2} \w{3,4} 20\d\d, \d\d:\d\d UTC\)/]] as const) {
      const w = await person(zone);
      await login(w, { endsInMs: noonIstIn(5) });
      const b = text(await bannerHtml());
      expect(b, zone).toMatch(shown);
      if (zone !== "UTC" && zone !== "Not/AZone") expect(b, zone).not.toContain("UTC)");
      // the card says the same date as the banner
      const card = text(linkedinRow(await settings()));
      expect(card.match(/\((\w{3}, [^)]*)\)/)?.[1], zone).toBe(b.match(/\((\w{3}, [^)]*)\)/)?.[1]);
    }
  });

  it("L5: a login LinkedIn refused is not called 'ended' in the banner (the reader passes status_reason), with no date claimed", async () => {
    const w = await person();
    await login(w, { endsInMs: 10 * DAY, status: "expired", reason: "token_rejected" });
    expect(text(await bannerHtml())).toBe(" LinkedIn stopped accepting your login. Reconnect to carry on. Reconnect LinkedIn ");
    const v = await person();
    await login(v, { endsInMs: 10 * DAY, status: "revoked", reason: "revoked" });
    expect(text(await bannerHtml())).toBe(" Your LinkedIn login stopped working. Reconnect to carry on. Reconnect LinkedIn ");
  });

  it("ended (the health job flipped it) with 2 posts paused: red, Reconnect, the two posts counted on the card and in the banner", async () => {
    const w = await person();
    const id = await login(w, { endsInMs: -DAY, status: "expired", reason: "token_expired" });
    await pausedPost(w, id);
    await pausedPost(w, id);
    const r = text(linkedinRow(await settings()));
    expect(r).toContain("Login ended for Asha Rao");
    expect(r).toContain("2 posts are paused and waiting for it");
    expect(r).toContain("Reconnect LinkedIn");
    expect(text(await bannerHtml())).toBe(" Your LinkedIn login has ended. 2 posts are paused and waiting for it. Reconnect to carry on. Reconnect LinkedIn ");
  });

  it("another person's login and paused posts are never shown to me", async () => {
    const other = await person();
    const otherId = await login(other, { endsInMs: -DAY, status: "expired", reason: "token_expired" });
    await pausedPost(other, otherId);
    const mine = await person();
    await login(mine, { endsInMs: 41 * DAY });
    const html = await settings();
    expect(text(linkedinRow(html))).not.toContain("paused");
    expect(await bannerHtml()).toBe("");
  });

  it("my login ended with NO paused post; another person's two paused posts are not counted on my card or in my banner", async () => {
    const other = await person();
    const otherId = await login(other, { endsInMs: -DAY, status: "expired", reason: "token_expired" });
    await pausedPost(other, otherId);
    await pausedPost(other, otherId);
    const mine = await person();
    await login(mine, { endsInMs: -DAY, status: "expired", reason: "token_expired" });
    const card = text(linkedinRow(await settings()));
    expect(card).toContain("Login ended for Asha Rao");
    expect(card).not.toMatch(/paused/);
    expect(text(await bannerHtml())).toBe(" Your LinkedIn login has ended. Reconnect to carry on. Reconnect LinkedIn ");
  });

  it("the time zone is the person's: a UTC person sees UTC named, an Indian person sees IST", async () => {
    const w = await person("UTC");
    await login(w, { endsInMs: 20 * DAY });
    expect(text(linkedinRow(await settings()))).toMatch(/\d\d:\d\d UTC\)/);
  });

  it("hostile names are text, and no token is on the page", async () => {
    const w = await person();
    await login(w, { endsInMs: 20 * DAY, label: "<img src=x onerror=alert(1)>" });
    const html = await settings();
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("tok-aaaaaaaaaaaaaaaa");
  });

  it("the banner reads nothing when nobody is signed in, and never throws", async () => {
    jar.cookies.clear();
    expect(await bannerHtml()).toBe("");
  });

  it("the banner changes no row: connections, posts and alerts are the same after it ran", async () => {
    const w = await person();
    const id = await login(w, { endsInMs: -DAY, status: "expired", reason: "token_expired" });
    await pausedPost(w, id);
    const snap = async () => JSON.stringify([(await pool.query("select id, status, updated_at from connections where workspace_id = $1", [w.workspaceId])).rows, (await pool.query("select id, status, updated_at from post_variants where workspace_id = $1", [w.workspaceId])).rows, (await pool.query("select count(*)::int as n from alerts where workspace_id = $1", [w.workspaceId])).rows]);
    const before = await snap();
    await bannerHtml();
    await settings();
    expect(await snap()).toBe(before);
  });
});
