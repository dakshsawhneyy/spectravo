import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// S-184 item 5: the SECURITY.md draft stays a DRAFT with gaps for Daksh until he decides: no real email, no invented promise, not published at the root.
const root = path.resolve(__dirname, "../..");
const draft = readFileSync(path.join(root, "docs/SECURITY.draft.md"), "utf8");
const body = draft.replace(/<!--[\s\S]*?-->/, ""); // the reader's text, without the note to Daksh

describe("S-184 SECURITY.draft.md", () => {
  it("is not published (no SECURITY.md at the root or in .github/) while the gaps are open", () => {
    expect(existsSync(path.join(root, "SECURITY.md"))).toBe(false);
    expect(existsSync(path.join(root, ".github/SECURITY.md"))).toBe(false);
  });

  it("has every part the brief asks for", () => {
    for (const h of ["## Supported versions", "## Reporting a vulnerability", "## What to expect", "## Scope", "**Out of scope**", "## What we do not accept", "## Good-faith research (safe harbour)"]) {
      expect(body, h).toContain(h);
    }
    expect(body).toContain("Report a vulnerability"); // GitHub private vulnerability reporting
  });

  it("leaves the email and the response times as visible gaps for Daksh, and holds no email address and no promised number of days", () => {
    expect(body).toContain("[DAKSH TO SET EMAIL]");
    expect(body.match(/\[DAKSH TO DECIDE/g)!.length).toBeGreaterThanOrEqual(4);
    expect(draft).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/); // no email address anywhere, comment included
    expect(body).not.toMatch(/within\s+\d+\s+(day|hour|week|business)/i);
    expect(body).not.toMatch(/\b\d+\s*[- ]?(day|days|hour|hours)\b[^[]*\b(acknowledge|fix|plan|respond)/i);
  });

  it("recovery.md is a draft too: it says the proposed command is not built, and package.json has no such script", () => {
    expect(readFileSync(path.join(root, "docs/recovery.md"), "utf8")).toContain("Nothing here is built");
    const scripts = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).scripts as Record<string, string>;
    expect(Object.keys(scripts).filter((k) => /reset/i.test(k))).toEqual([]);
    expect(existsSync(path.join(root, "scripts/reset-password.ts"))).toBe(false);
  });
});
