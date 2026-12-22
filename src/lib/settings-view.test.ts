import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ALERT_CHANNELS } from "@/db/schema";
import { SETTINGS_NOTICES, accountRows, alertWords, checkTimeZone, currentZoneName, timeZoneChoices, type ConnectionRow } from "@/lib/settings-view";

// M6 (S-146): the words of the settings screen. No database.
const active = (platform: string, accountLabel: string, over: Partial<ConnectionRow> = {}): ConnectionRow => ({ platform, accountLabel, status: "active", statusReason: null, hardExpiresAt: null, ...over });

describe("time zone", () => {
  it("accepts a real zone name and trims it", () => {
    expect(checkTimeZone(" Asia/Kolkata ")).toEqual({ ok: true, timeZone: "Asia/Kolkata" });
    expect(checkTimeZone("UTC")).toEqual({ ok: true, timeZone: "UTC" });
  });
  it("refuses anything else, in plain words, and never guesses", () => {
    for (const bad of ["", "   ", "Mars/Olympus", "IST", "<script>", "x".repeat(200), null, undefined, 5, {}]) {
      const r = checkTimeZone(bad);
      expect(r.ok, String(bad)).toBe(false);
      if (!r.ok) expect(r.message.length).toBeGreaterThan(10);
    }
  });
  it("lists every known zone once, sorted, always with UTC and the current value", () => {
    const list = timeZoneChoices("Asia/Kolkata", () => ["Europe/London", "Asia/Kolkata", "America/New_York"]);
    expect(list).toEqual(["America/New_York", "Asia/Kolkata", "Europe/London", "UTC"]);
    expect(timeZoneChoices("Pacific/Auckland", () => [])).toEqual(["Pacific/Auckland", "UTC"]);
    expect(timeZoneChoices("Nonsense/Zone", () => { throw new Error("no Intl list"); })).toEqual(["UTC"]);
  });
  it("the real list of this server has Asia/Kolkata (not only the old spelling Asia/Calcutta) and more than 300 names", () => {
    const real = timeZoneChoices("UTC");
    expect(real).toContain("Asia/Kolkata");
    expect(real).not.toContain("Asia/Calcutta");
    expect(real.length).toBeGreaterThan(300);
  });
  it("a stored old spelling shows under its current name; a name the table does not know is left alone", () => {
    expect(currentZoneName("Asia/Calcutta")).toBe("Asia/Kolkata");
    expect(currentZoneName("Europe/London")).toBe("Europe/London");
    expect(timeZoneChoices("Asia/Calcutta", () => [])).toEqual(["Asia/Kolkata", "UTC"]);
  });
  it("S-157: the select hides the legacy spellings this runtime lists (Africa/Asmera) and shows the current ones", () => {
    const real = timeZoneChoices("UTC");
    for (const legacy of ["Africa/Asmera", "America/Coral_Harbour", "Pacific/Truk", "Pacific/Ponape", "Asia/Katmandu", "Asia/Rangoon", "Asia/Saigon", "Europe/Kiev", "America/Godthab"]) {
      expect(real, legacy).not.toContain(legacy);
    }
    for (const modern of ["Africa/Asmara", "Pacific/Chuuk", "Pacific/Pohnpei", "Asia/Kathmandu", "Europe/Kyiv"]) expect(real, modern).toContain(modern);
    // every name in the select is one the save accepts
    for (const z of real) expect(checkTimeZone(z).ok, z).toBe(true);
  });
  it("refuses abbreviations that the runtime would accept but that can mean two places (IST, EST)", () => {
    for (const abbr of ["IST", "EST", "PST8PDT", "CET"]) expect(checkTimeZone(abbr).ok, abbr).toBe(false);
    expect(checkTimeZone("Etc/GMT+5").ok).toBe(true);
    expect(checkTimeZone("America/Argentina/Buenos_Aires").ok).toBe(true);
  });
});

describe("alerts", () => {
  it("says which channel is on, and never a topic, an address or a token", () => {
    const w = alertWords(["ntfy"], { discord: false, ntfy: true });
    expect(w.on).toBe(true);
    expect(w.headline).toBe("Alerts go out via ntfy.");
    expect(alertWords(["discord", "ntfy"], { discord: true, ntfy: true }).headline).toBe("Alerts go out via Discord and ntfy.");
  });
  it("off says what that means and the one way to turn it on", () => {
    const w = alertWords([], { discord: false, ntfy: false });
    expect(w.on).toBe(false);
    expect(w.headline).toContain("Nothing will tell you");
    expect(w.lines.join(" ")).toContain("NTFY_TOPIC");
    expect(w.lines.join(" ")).toContain("DISCORD_WEBHOOK_URL");
  });
  it("a setting that is there but refused is named, so a typo does not look like 'off for no reason'", () => {
    const w = alertWords([], { discord: true, ntfy: true });
    expect(w.lines.join(" ")).toContain("DISCORD_WEBHOOK_URL is set but Spectravo ignores it");
    expect(w.lines.join(" ")).toContain("NTFY_TOPIC is set but Spectravo ignores it");
  });
});

describe("connected accounts", () => {
  it("with nothing connected: Bluesky can be connected, X and LinkedIn and Threads are honestly 'coming soon'", () => {
    const rows = accountRows([], "UTC");
    expect(rows.map((r) => [r.platform, r.kind])).toEqual([["bluesky", "none"], ["x", "soon"], ["linkedin", "soon"], ["threads", "soon"]]);
    expect(rows[0].link).toEqual({ href: "/#connect", text: "Connect Bluesky" });
    expect(rows[1].link).toBeNull();
    expect(rows[1].line).toContain("cannot post to X yet");
  });
  it("a connected account shows its name, not anything that logs in", () => {
    const rows = accountRows([active("bluesky", "me.test")], "UTC");
    expect(rows[0]).toMatchObject({ kind: "ok", headline: "Connected as @me.test" });
    expect(JSON.stringify(rows)).not.toMatch(/token|secret|password|enc\b/i);
  });
  it("a login that stopped is said plainly, with the way to fix it", () => {
    const rows = accountRows([active("bluesky", "me.test", { status: "expired" })], "UTC");
    expect(rows[0].kind).toBe("bad");
    expect(rows[0].headline).toBe("Login stopped for @me.test");
    expect(rows[0].line).toContain("Reconnect");
    expect(rows[0].link?.text).toContain("Reconnect");
  });
  it("a login with an end date says when, in the person's zone (LinkedIn names have no @)", () => {
    const rows = accountRows([active("linkedin", "Test Person", { hardExpiresAt: new Date("2027-02-15T20:00:00Z") })], "Asia/Kolkata", { now: new Date("2026-12-22T00:00:00Z") }); // the clock is fixed: the answer must not depend on today
    const li = rows.find((r) => r.platform === "linkedin")!;
    expect(li.headline).toBe("Connected as Test Person");
    expect(li.line).toContain("Tue, 16 Feb 2027");
    expect(li.link?.href).toBe("/connect/linkedin");
  });
  it("two Bluesky accounts are two rows; every platform is always on the list", () => {
    const rows = accountRows([active("bluesky", "a.test"), active("bluesky", "b.test")], "UTC");
    expect(rows.filter((r) => r.platform === "bluesky")).toHaveLength(2);
    expect(new Set(rows.map((r) => r.platform))).toEqual(new Set(["bluesky", "x", "linkedin", "threads"]));
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
  });
  it("the notices after a save or a refusal exist", () => {
    expect(SETTINGS_NOTICES.tz_saved.good).toBe(true);
    expect(SETTINGS_NOTICES.tz_bad.good).toBe(false);
    expect(SETTINGS_NOTICES.tz_bad.text).toContain("Nothing was changed");
  });
});

// ---- the page source: only the three things, and no secret column on the screen ------------------------------------------
describe("the settings page", () => {
  const page = readFileSync("src/app/settings/page.tsx", "utf8");
  it("has only three settings blocks: time zone, alerts, connected accounts", () => {
    expect([...page.matchAll(/data-testid="(settings-(?!notice)[a-z]+)"/g)].map((m) => m[1])).toEqual(["settings-timezone", "settings-alerts", "settings-accounts"]);
    expect(page.match(/<form /g)).toHaveLength(1);
    expect(page.match(/<section /g)).toHaveLength(4); // the hero + the three blocks
    expect(page.match(/<select /g)).toHaveLength(1);
    expect(page.match(/<input /g) ?? []).toHaveLength(0);
  });
  it("the time zone block is a select named timezone, filled from the saved value, with one save button", () => {
    expect(page).toContain('name="timezone"');
    expect(page).toContain("defaultValue={currentZoneName(timeZone)}");
    expect(page.match(/type="submit"/g)).toHaveLength(1);
  });
  it("the alert block only reads: it has no field, and names no channel other than the two the code supports", () => {
    const block = page.slice(page.indexOf('data-testid="settings-alerts"'), page.indexOf('data-testid="settings-accounts"'));
    expect(block).not.toMatch(/<form|<input|<select|<button/);
    expect(page).toContain("alertWords(configuredChannels()");
    expect([...ALERT_CHANNELS]).toEqual(["discord", "ntfy"]); // the channels that exist today; alertWords names exactly these
  });
  it("the account block only lists: no form, no button, no connect action; every row comes from accountRows", () => {
    const block = page.slice(page.indexOf('data-testid="settings-accounts"'));
    expect(block).not.toMatch(/<form|<input|<select|<button|action=/);
    expect(block).toContain("accounts.map");
    expect(block).toContain('data-testid="account-row"');
  });
  it("is not the place for the download, the week, the composer or any other setting", () => {
    expect(page).not.toMatch(/\/api\/export|download|data-testid="settings-export"/);
    expect(page).not.toMatch(/theme|language|password|api key|webhook url|notification|billing|team/i);
  });
  it("sends two-factor and sign-out-everywhere to /security with one link, and holds neither (S-155: they stay on /security)", () => {
    expect(page).toContain('href="/security"');
    expect(page).not.toMatch(/signOutEverywhere|security-actions|TwoFactor|recovery|totp/i);
    const security = readFileSync("src/app/security/page.tsx", "utf8");
    expect(security).toContain('href="/settings"');
    expect(security).toContain("signOutEverywhereAction");
    expect(security).toContain("TwoFactorPanel");
    expect(security).not.toMatch(/saveTimezoneAction|name="timezone"/);
  });
  it("reads connections with named columns only (never a token column, never select *)", () => {
    const sql = [...page.matchAll(/"(select [^"]*from connections[^"]*)"/g)].map((m) => m[1]);
    expect(sql).toHaveLength(1);
    expect(sql[0]).toBe("select platform, account_label, status, status_reason, hard_expires_at from connections where workspace_id = $1 order by platform, created_at");
    expect(page).not.toMatch(/_enc\b|password_hash|select \*/);
  });
  it("never prints an environment value: the alert settings are only asked whether they are set", () => {
    expect(page).toContain("Boolean(process.env.DISCORD_WEBHOOK_URL?.trim())");
    expect(page).toContain("Boolean(process.env.NTFY_TOPIC?.trim())");
    expect([...page.matchAll(/process\.env\.[A-Z_]+/g)].length).toBe(2);
  });
  it("the one write goes through the server action, which checks the session", () => {
    const action = readFileSync("src/app/settings-actions.ts", "utf8");
    expect(action).toContain('"use server"');
    expect(action).toContain("getCurrentUser()");
    expect(action).toMatch(/if \(!user\) redirect\("\/"\)/);
    expect(page).toContain("action={saveTimezoneAction}");
  });
  it("S-157: the first-sign-in zone goes through a Server Action (Origin check) that checks the session, with one FormData argument, and the shell mounts it", () => {
    const action = readFileSync("src/app/settings-actions.ts", "utf8");
    const adopt = action.slice(action.indexOf("export async function adoptBrowserTimeZoneAction"));
    expect(adopt).toContain("(form: FormData)");
    expect(adopt).toMatch(/const user = await getCurrentUser\(\);\s*if \(!user\) return false;/);
    expect(adopt).toContain("userId: user.userId, workspaceId: user.workspaceId");
    const comp = readFileSync("src/components/sv/browser-zone.tsx", "utf8");
    expect(comp).toContain('"use client"');
    expect(comp).toContain("Intl.DateTimeFormat().resolvedOptions().timeZone");
    expect(comp).toContain("adoptBrowserTimeZoneAction(form)");
    expect(comp).not.toMatch(/\bfetch\(|XMLHttpRequest|sendBeacon/); // no hand-made POST that would skip the Origin check
    expect(readFileSync("src/components/sv/sv-shell.tsx", "utf8")).toContain("<BrowserZone />");
  });
});

describe("the week page", () => {
  const page = readFileSync("src/app/week/page.tsx", "utf8");
  // The rows moved out of the page into src/components/sv/week-list.tsx (75909fd) so a test can render them; the guards follow them.
  const list = readFileSync("src/components/sv/week-list.tsx", "utf8");
  it("checks the session, reads only this workspace's week, and shows the sections through the row component", () => {
    expect(page).toMatch(/if \(!user\) redirect\("\/"\)/);
    expect(page).toContain("loadWeek(user.workspaceId, range, now)");
    expect(page).toContain("loadMonth(user.workspaceId, win, now)"); // the month reads the same workspace only, with its own loader (S-197 F1)
    expect(page).toContain("visibleSections(sections).map");
    expect(page).toContain("<WeekSectionView");
  });
  it("opens the platform's page in a new tab without handing it our page (noopener noreferrer), and only from a checked link", () => {
    expect(list).toContain('target="_blank" rel="noopener noreferrer"');
    expect(list).toContain("r.platformLink.href");
  });
  it("has no drag, no import, no analytics: nothing on the screen can change a post", () => {
    expect(page).not.toMatch(/<form|action=|draggable|onDrop|import file|analytics/i);
    expect(list).not.toMatch(/<form|action=|draggable|onDrop|import file|analytics/i);
  });
  it("no longer sends people to Settings for the download (Settings has no download); it links to the card on this page", () => {
    expect(page).not.toMatch(/from Settings/);
    expect(page).toContain("<ExportCard />");
    expect(page).toContain("#${EXPORT_CARD_ID}");
  });
});
