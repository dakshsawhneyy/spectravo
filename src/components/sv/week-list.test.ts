import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WeekSectionView } from "@/components/sv/week-list";
import { buildWeek, type WeekRowInput } from "@/lib/week-view";

// M6 (S-146): what the /week rows look like in the page, rendered to HTML with no database and no browser.
// Each row must say the platform, the status in words, the time in the person's zone, and link to our post page (and to the live post).
const NOW = new Date("2026-12-17T08:00:00Z");
const OPTS = { timeZone: "Asia/Kolkata", now: NOW, graceMinutes: 15, maxAttempts: 4 };

function input(over: Partial<WeekRowInput> & { variantId: string }): WeekRowInput {
  return {
    postId: "post-1", platform: "bluesky", status: "scheduled", body: "Shipped the week view", at: new Date("2026-12-18T09:00:00Z"), externalUrl: null,
    scheduledAt: new Date("2026-12-18T09:00:00Z"), scheduledTimezone: "Asia/Kolkata", retryAt: null, attemptStatus: null, attemptError: null, attemptCount: 0, ...over,
  };
}

const rows = [
  input({ variantId: "a", postId: "p-scheduled" }),
  input({ variantId: "b", postId: "p-live", platform: "x", status: "published", at: new Date("2026-12-15T09:00:00Z"), externalUrl: "https://x.com/me/status/1" }),
  input({ variantId: "c", postId: "p-failed", platform: "linkedin", status: "failed", at: new Date("2026-12-16T09:00:00Z"), attemptStatus: "failed", attemptError: "LinkedIn refused this post. Nothing was posted.", attemptCount: 1 }),
  input({ variantId: "d", postId: "p-missed", status: "missed", at: new Date("2026-12-15T10:00:00Z") }),
  input({ variantId: "e", postId: "p-paused", platform: "x", status: "paused", at: new Date("2026-12-16T10:00:00Z") }),
];
const w = buildWeek(rows, OPTS);
const html = (section: "coming" | "live" | "failed" | "missed" | "paused", tense: "past" | "current" | "future" = "current") =>
  renderToStaticMarkup(h(WeekSectionView, { section, rows: w[section], tense, graceMinutes: 15 }));
const linkOf = (markup: string, text: string) => new RegExp(`<a [^>]*href="([^"]+)"[^>]*>${text}</a>`).exec(markup)?.[1] ?? null;

describe("the week rows, rendered", () => {
  it("a row names the platform, shows the status in words, and the time in the person's zone", () => {
    const out = html("coming");
    expect(out).toContain('data-testid="week-row"');
    expect(out).toContain("Bluesky");
    expect(out).toContain(">Scheduled</span>");
    expect(out).toContain("Goes out Fri, 18 Dec 2026, 14:30"); // 09:00 UTC is 14:30 in India
    expect(out).toMatch(/data-testid="week-zone">Asia\/Kolkata<\/span>/); // the zone sits beside the time, so it is never read in another clock
    expect(out).toContain("Shipped the week view");
  });
  it("every row links to our post page", () => {
    expect(linkOf(html("coming"), "Open post")).toBe("/posts/p-scheduled");
    expect(linkOf(html("live"), "Open post")).toBe("/posts/p-live");
    expect(linkOf(html("failed"), "Open post")).toBe("/posts/p-failed");
    expect(linkOf(html("missed"), "Open post")).toBe("/posts/p-missed");
    expect(linkOf(html("paused"), "Open post")).toBe("/posts/p-paused");
  });
  it("a live row links to the real post on the platform, in a new tab without leaking the opener; the others have no such link", () => {
    const live = html("live");
    expect(live).toContain(">Live</span>");
    expect(live).toContain("Went out Tue, 15 Dec 2026, 14:30");
    expect(linkOf(live, "See it on X")).toBe("https://x.com/me/status/1");
    expect(live).toContain('target="_blank"');
    expect(live).toContain('rel="noopener noreferrer"');
    for (const s of ["coming", "failed", "missed", "paused"] as const) expect(html(s)).not.toContain("See it on");
  });
  it("failed, missed and paused rows say so in plain words and that nothing was posted", () => {
    const failed = html("failed");
    expect(failed).toContain(">Failed</span>");
    expect(failed).toContain("LinkedIn");
    expect(failed).toContain("LinkedIn refused this post. Nothing was posted.");
    const missed = html("missed");
    expect(missed).toContain(">Missed</span>");
    expect(missed).toContain("not posted late");
    const paused = html("paused");
    expect(paused).toContain(">Paused</span>");
    expect(paused).toContain("Paused: your X login ended.");
    expect(paused).toContain("nothing was lost");
    expect(linkOf(paused, "Reconnect X")).toBe("/connect/x");
    for (const s of ["coming", "failed", "missed"] as const) expect(html(s)).not.toContain("week-reconnect");
  });
  it("a paused row whose time and grace have passed says so: 'Paused, would now be missed' (A3, test 46)", () => {
    const old = buildWeek([input({ variantId: "z", postId: "p-old", platform: "linkedin", status: "paused", at: new Date("2026-12-16T10:00:00Z"), scheduledAt: new Date("2026-12-16T10:00:00Z") })], OPTS);
    const out = renderToStaticMarkup(h(WeekSectionView, { section: "paused", rows: old.paused, tense: "current", graceMinutes: 15 }));
    expect(out).toContain(">Paused, would now be missed</span>");
    expect(out).toContain("Paused: your LinkedIn login ended.");
    expect(out).toContain("it becomes Missed");
    expect(out).toContain("never posted late");
  });
  it("the row state is a data attribute (so the colours come from CSS), and the status chip is text, not colour alone", () => {
    expect(html("failed")).toContain('data-state="failed"');
    expect(html("paused")).toContain('data-state="paused"');
    expect(html("live")).toMatch(/<span class="tchip" data-state="live">Live<\/span>/);
  });
  it("an empty section says what it is and what would fill it, with a count of 0", () => {
    const out = renderToStaticMarkup(h(WeekSectionView, { section: "live", rows: [], tense: "current", graceMinutes: 15 }));
    expect(out).toContain("Live");
    expect(out).toContain("(0)");
    expect(out).toContain('data-testid="week-live-empty"');
    expect(out).toContain("moves here");
    expect(out).not.toContain("week-row");
  });
  it("it is a plain list of links: no drag-and-drop, no buttons, no client code", () => {
    const all = (["coming", "live", "failed", "missed", "paused"] as const).map((s) => html(s)).join("");
    expect(all).not.toMatch(/draggable|onDrag|data-drag|<button|<form|<input/i);
    expect(all).toContain("<ul");
  });
  it("S-157: a post more than 15 minutes late is rendered under 'Late' with the plain sentence, and not under 'Coming up'", () => {
    const old = new Date(NOW.getTime() - 48 * 60_000);
    const l = buildWeek([input({ variantId: "z", postId: "p-late", at: old, scheduledAt: old })], OPTS);
    const late = renderToStaticMarkup(h(WeekSectionView, { section: "late", rows: l.late, tense: "current", graceMinutes: 15 }));
    expect(late).toContain('data-testid="week-late"');
    expect(late).toContain("This will not be posted (it is more than 15 minutes late) and will show as Missed. Is Spectravo running?");
    expect(late).toContain(">Overdue</span>");
    expect(late).not.toMatch(/worker/i);
    const coming = renderToStaticMarkup(h(WeekSectionView, { section: "coming", rows: l.coming, tense: "current", graceMinutes: 15 }));
    expect(coming).not.toContain("p-late");
    expect(coming).toContain('data-testid="week-coming-empty"');
  });
  it("hostile text from a post is escaped, never turned into markup", () => {
    const bad = buildWeek([input({ variantId: "z", body: '<img src=x onerror="alert(1)">' })], OPTS);
    const out = renderToStaticMarkup(h(WeekSectionView, { section: "coming", rows: bad.coming, tense: "current", graceMinutes: 15 }));
    expect(out).not.toContain("<img src=x");
    expect(out).toContain("&lt;img src=x");
  });
});
