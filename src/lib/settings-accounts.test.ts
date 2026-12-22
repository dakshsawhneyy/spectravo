// M5a A4: the Accounts card for LinkedIn (design 5a, 8e) and the banner. Pure: the clock is passed in.
// "LinkedIn: connected as <name>. Login ends in N days (date, IST). Amber at 7 days left, red at 1 day, Reconnect when ended or stopped."
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { accountRows, type ConnectionRow } from "@/lib/settings-view";
import { bannerItems } from "@/lib/connections-banner";
import { ExpiryBannerView } from "@/components/wizard/expiry-banner";

const NOW = new Date("2026-12-22T10:00:00Z");
const inDays = (d: number, extraMs = 0) => new Date(NOW.getTime() + d * 86_400_000 + extraMs);
const li = (over: Partial<ConnectionRow> = {}): ConnectionRow => ({ platform: "linkedin", accountLabel: "Asha Rao", status: "active", statusReason: null, hardExpiresAt: inDays(41), ...over });
const row = (c: ConnectionRow[], tz = "Asia/Kolkata", canConnect?: (p: never) => boolean) => accountRows(c, tz, { now: NOW, canConnect: canConnect as never }).find((r) => r.platform === "linkedin")!;
const said = (r: { headline: string; line: string | null }) => `${r.headline}.${r.line ? ` ${r.line}` : ""}`;

describe("the LinkedIn Accounts card", () => {
  it("41 days left: 'Connected as <name>. Login ends in 41 days (date, IST).' plain, no colour, a Manage link", () => {
    const r = row([li({ hardExpiresAt: new Date(NOW.getTime() + 41 * 86_400_000) })]);
    expect(r.kind).toBe("ok");
    expect(said(r)).toMatch(/^Connected as Asha Rao\. Login ends in 41 days \(\w{3}, \d{1,2} Feb 2027, \d\d:\d\d IST\)\./);
    expect(r.name).toBe("LinkedIn");
    expect(r.link).toEqual({ href: "/connect/linkedin", text: "Manage" });
  });
  it("the date is the one in the person's zone, with IST named for India", () => {
    const r = row([li({ hardExpiresAt: new Date("2027-02-01T08:50:00Z") })], "Asia/Kolkata");
    expect(r.line).toContain("(Mon, 1 Feb 2027, 14:20 IST)");
    expect(row([li({ hardExpiresAt: new Date("2027-02-01T08:50:00Z") })], "UTC").line).toContain("(Mon, 1 Feb 2027, 08:50 UTC)");
  });
  it("8 days left is plain, 7 days is AMBER with a Reconnect link and the warning that posts after the end will pause", () => {
    expect(row([li({ hardExpiresAt: inDays(8) })]).kind).toBe("ok");
    const r = row([li({ hardExpiresAt: inDays(7) })]);
    expect(r.kind).toBe("amber");
    expect(r.line).toContain("Login ends in 7 days");
    expect(r.line).toContain("Reconnect before then, or posts due after it will be paused.");
    expect(r.link).toEqual({ href: "/connect/linkedin", text: "Reconnect LinkedIn" });
  });
  it("1 day left is RED (the existing red style) with a Reconnect link", () => {
    const r = row([li({ hardExpiresAt: inDays(1) })]);
    expect(r.kind).toBe("bad");
    expect(r.line).toContain("Login ends tomorrow (");
    expect(r.link?.text).toBe("Reconnect LinkedIn");
  });
  it("ended: red, says when it ended, Reconnect; posts waiting are counted (1 post is / 3 posts are) and the never-late rule is said", () => {
    const r = row([li({ status: "expired", statusReason: "token_expired", hardExpiresAt: new Date("2026-12-20T08:50:00Z"), pausedPosts: 3 })]);
    expect(r.kind).toBe("bad");
    expect(r.headline).toBe("Login ended for Asha Rao");
    expect(r.line).toContain("ended on Sun, 20 Dec 2026, 14:20 IST");
    expect(r.line).toContain("3 posts are paused and waiting for it");
    expect(r.line).toContain("more than 15 minutes past its time when you reconnect becomes Missed: it is never sent late");
    expect(r.link).toEqual({ href: "/connect/linkedin", text: "Reconnect LinkedIn" });
    expect(row([li({ status: "expired", hardExpiresAt: inDays(-1), pausedPosts: 1 })]).line).toContain("1 post is paused");
    expect(row([li({ status: "expired", hardExpiresAt: inDays(-1), pausedPosts: 0 })]).line).not.toMatch(/paused and waiting/);
  });
  it("an active login whose date passed a minute ago (the health job has not flipped it yet) already says ended", () => {
    const r = row([li({ hardExpiresAt: inDays(0, -60_000) })]);
    expect(r.kind).toBe("bad");
    expect(r.headline).toBe("Login ended for Asha Rao");
  });
  it("LinkedIn refused the login (token_rejected): says so without claiming a date; revoked says it stopped", () => {
    const refused = row([li({ status: "expired", statusReason: "token_rejected", hardExpiresAt: inDays(30) })]);
    expect(refused.headline).toBe("LinkedIn stopped accepting the login for Asha Rao");
    expect(refused.line).not.toMatch(/ended on/);
    const revoked = row([li({ status: "revoked", statusReason: null, hardExpiresAt: inDays(30) })]);
    expect(revoked.headline).toBe("Login stopped for Asha Rao");
    expect(revoked.link?.text).toBe("Reconnect LinkedIn");
  });
  it("no end date saved: says so, never an invented count", () => {
    const r = row([li({ hardExpiresAt: null })]);
    expect(r.kind).toBe("ok");
    expect(r.line).toContain("did not say when this login ends");
    expect(r.line).not.toMatch(/\d+ days?/);
  });
  it("a hostile name is carried as plain text (the page escapes it); LinkedIn names have no @", () => {
    const r = row([li({ accountLabel: "<img src=x onerror=alert(1)>" })]);
    expect(r.headline).toBe("Connected as <img src=x onerror=alert(1)>");
  });
  it("not connected: with the connect wizard working it says 'Connect LinkedIn', by default it is still 'coming soon'", () => {
    const none = row([], "UTC", () => true as never);
    expect(none).toMatchObject({ kind: "none", headline: "Not connected", link: { href: "/connect/linkedin", text: "Connect LinkedIn" } });
    expect(row([], "UTC").kind).toBe("soon");
  });
  it("Bluesky rows are exactly what they were: no countdown, no colour (Bluesky renews itself)", () => {
    const b = accountRows([{ platform: "bluesky", accountLabel: "me.test", status: "active", statusReason: null, hardExpiresAt: inDays(3) }], "UTC", { now: NOW }).find((r) => r.platform === "bluesky")!;
    expect(b.kind).toBe("ok");
    expect(b.headline).toBe("Connected as @me.test");
    expect(b.line).toContain("This login ends on");
    expect(b.line).not.toContain("Login ends in");
  });
  it("nothing in a row carries a token or a secret", () => {
    expect(JSON.stringify(accountRows([li()], "UTC", { now: NOW }))).not.toMatch(/token_enc|secret|password|bearer/i);
  });
});

describe("the banner (display only)", () => {
  const b = (c: Partial<{ platform: string; status: string; hardExpiresAt: Date | null; pausedPosts: number }>[]) =>
    bannerItems(c.map((x) => ({ platform: "linkedin", status: "active", hardExpiresAt: inDays(41), pausedPosts: 0, ...x })), NOW, "Asia/Kolkata");
  it("nothing for 41 days, 8 days, or no end date; nothing for Bluesky or X whatever their dates", () => {
    expect(b([{}])).toEqual([]);
    expect(b([{ hardExpiresAt: inDays(8) }])).toEqual([]);
    expect(b([{ hardExpiresAt: null }])).toEqual([]);
    expect(b([{ platform: "bluesky", hardExpiresAt: inDays(2) }, { platform: "x", hardExpiresAt: inDays(-5), status: "expired" }])).toEqual([]);
  });
  it("from 7 days left: amber, the days, the date in IST, and a link to Reconnect", () => {
    const [i] = b([{ hardExpiresAt: inDays(7) }]);
    expect(i.tone).toBe("amber");
    expect(i.text).toMatch(/^Your LinkedIn login ends in 7 days \(.* IST\)\. Reconnect before then, or posts due after it will be paused\.$/);
    expect(i.link).toEqual({ href: "/connect/linkedin", text: "Reconnect LinkedIn" });
  });
  it("at 1 day left: red", () => {
    expect(b([{ hardExpiresAt: inDays(1) }])[0]).toMatchObject({ tone: "red" });
    expect(b([{ hardExpiresAt: inDays(1) }])[0].text).toContain("ends tomorrow (");
  });
  it("ended: red, with the paused posts counted when there are some", () => {
    expect(b([{ status: "expired", hardExpiresAt: inDays(-1), pausedPosts: 2 }])[0].text).toBe("Your LinkedIn login has ended. 2 posts are paused and waiting for it. Reconnect to carry on.");
    expect(b([{ status: "expired", hardExpiresAt: inDays(-1), pausedPosts: 1 }])[0].text).toContain("1 post is paused");
    expect(b([{ status: "expired", hardExpiresAt: inDays(-1) }])[0].text).toBe("Your LinkedIn login has ended. Reconnect to carry on.");
  });
  it("rendered: amber is a status, red is an alert; the link is a plain link; text is escaped; nothing when there is nothing", () => {
    const html = renderToStaticMarkup(createElement(ExpiryBannerView, { items: b([{ hardExpiresAt: inDays(5) }]) }));
    expect(html).toContain('class="alert warn"');
    expect(html).toContain('role="status"');
    expect(html).toContain('<a href="/connect/linkedin">Reconnect LinkedIn</a>');
    expect(renderToStaticMarkup(createElement(ExpiryBannerView, { items: b([{ status: "expired", hardExpiresAt: inDays(-1) }]) }))).toContain('role="alert"');
    expect(renderToStaticMarkup(createElement(ExpiryBannerView, { items: [] }))).toBe("");
    const evil = renderToStaticMarkup(createElement(ExpiryBannerView, { items: [{ platform: "linkedin", tone: "red", text: "<img src=x onerror=alert(1)>", link: { href: "/connect/linkedin", text: "Reconnect" } }] }));
    expect(evil).not.toContain("<img");
  });
  it("it is display only: the banner file holds no write, no queue, no alert call, and the push alert kind is not named", async () => {
    const { readFileSync } = await import("node:fs");
    for (const f of ["src/lib/connections-banner.ts", "src/components/wizard/expiry-banner.tsx", "src/lib/connections-countdown.ts"]) {
      const text = readFileSync(f, "utf8").replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
      expect(text, f).not.toMatch(/\b(insert|update|delete)\s+(into|from)?\s*\w+|enqueue|connection_expiring|alerts?\b.*(send|enqueue)|getQueue|pg-boss/i);
    }
  });
});

describe("where the banner sits", () => {
  it("the page frame shows it on every signed-in page, above the page's own content", async () => {
    const { readFileSync } = await import("node:fs");
    const shell = readFileSync("src/components/sv/sv-shell.tsx", "utf8");
    expect(shell).toContain("<ExpiryBanner />");
    expect(shell.indexOf("<ExpiryBanner />")).toBeLessThan(shell.indexOf('<main id="top">'));
    expect(shell.indexOf("<ExpiryBanner />")).toBeGreaterThan(shell.indexOf("</header>"));
  });
  it("its reader selects named columns only (never a token column) and always for ONE workspace", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/components/wizard/expiry-banner.tsx", "utf8");
    const sql = [...src.matchAll(/"(select [^"]*)"/g)].map((m) => m[1]);
    expect(sql.length).toBeGreaterThanOrEqual(3);
    for (const s of sql) {
      expect(s).not.toMatch(/select \*|_enc\b/);
      expect(s).toMatch(/workspace_id = \$\d/);
    }
  });
});
