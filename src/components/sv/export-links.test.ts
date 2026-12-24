import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EXPORT_CARD_ID, EXPORT_CSV, EXPORT_JSON, EXPORT_MORE, ExportCard, ExportFooterLinks } from "@/components/sv/export-links";
import { CSV_TABLES } from "@/lib/export";

// M6 (S-146), integration: the ways in to GET /api/export. Rendered to HTML, no database, no browser.
const hrefs = (markup: string) => [...markup.matchAll(/<a [^>]*href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));
const apiLinks = [EXPORT_JSON, EXPORT_CSV, ...EXPORT_MORE].map((l) => l.href);

describe("the export entry points", () => {
  it("every link names a download the route accepts (format json | csv, and only a known table with csv)", () => {
    for (const href of apiLinks) {
      const u = new URL(href, "http://localhost");
      expect(u.pathname).toBe("/api/export");
      const format = u.searchParams.get("format");
      expect(["json", "csv"]).toContain(format);
      const table = u.searchParams.get("table");
      if (table !== null) {
        expect(format).toBe("csv");
        expect(CSV_TABLES as readonly string[]).toContain(table);
      }
    }
  });
  it("the card offers everything: JSON, the spreadsheet, and one link for each of the other three tables", () => {
    const out = renderToStaticMarkup(h(ExportCard));
    expect(out).toContain(`id="${EXPORT_CARD_ID}"`);
    expect(hrefs(out).sort()).toEqual([...apiLinks].sort());
    expect(new Set(EXPORT_MORE.map((l) => new URL(l.href, "http://x").searchParams.get("table")))).toEqual(new Set(CSV_TABLES.filter((t) => t !== "posts")));
    // plain links: the answer is a file, so there is no script, no form and nothing that changes data
    expect(out).not.toMatch(/<form|<button|onclick|<script/i);
    expect(out).toContain("No logins, passwords or keys");
  });
  it("the footer link set (on every signed-in page) has the two main downloads and a way to the full card", () => {
    const out = renderToStaticMarkup(h(ExportFooterLinks));
    expect(hrefs(out)).toEqual([EXPORT_JSON.href, EXPORT_CSV.href, `/week#${EXPORT_CARD_ID}`]);
  });
  it("the shell puts the footer links on every signed-in page, and Settings itself stays at three blocks with no download", () => {
    expect(readFileSync("src/components/sv/sv-shell.tsx", "utf8")).toContain("<ExportFooterLinks />");
    const settings = readFileSync("src/app/settings/page.tsx", "utf8");
    expect(settings).not.toMatch(/api\/export|ExportCard|ExportFooter|download/i);
    expect((settings.match(/data-testid="settings-/g) ?? []).filter((x) => x).length).toBe(4); // timezone, alerts, accounts, and the notice line
  });
  it("the main navigation reaches Write, Posts, Week, Analytics, Settings and Security, in that order, and the phone layout keeps all six in view", () => {
    const shell = readFileSync("src/components/sv/sv-shell.tsx", "utf8");
    for (const [href, text] of [["/compose", "Write"], ["/", "Posts"], ["/week", "Week"], ["/analytics", "Analytics"], ["/settings", "Settings"], ["/security", "Security"]]) {
      expect(shell).toMatch(new RegExp(`<Link href="${href}"[^>]*>${text}</Link>`));
    }
    const order = ["Write", "Posts", "Week", "Analytics", "Settings", "Security"].map((t) => shell.indexOf(`>${t}</Link>`));
    expect(Math.min(...order)).toBeGreaterThan(0);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(shell).toContain('active: "write" | "posts" | "week" | "analytics" | "settings" | "security" | null');
    expect(shell).toContain('aria-current={active === "analytics" ? "page" : undefined}'); // S-299: the Analytics link says it is the current page
    // S-155 (found in Chrome at 390 px): with five links the last one, Security, was cut off behind a sideways scroll
    expect(readFileSync("src/app/sv/sv-week.css", "utf8")).toMatch(/@media \(max-width: 480px\) \{[\s\S]*?\.sv \.nav a \{ padding: 0 6px; font-size: 13px;/);
    expect(readFileSync("src/app/sv/sv-week.css", "utf8")).toMatch(/@media \(max-width: 380px\) \{[\s\S]*?\.sv \.nav a \{ padding: 0 4px; font-size: 12\.5px;/);
    expect(readFileSync("src/app/sv/sv-week.css", "utf8")).toMatch(/@media \(max-width: 340px\) \{[\s\S]*?\.sv \.nav a \{ padding: 0 2px; font-size: 12px;/); // measured in Chrome at 320, 360, 375, 390, 414 px (s299-evidence/nav-check.mjs)
  });
});
