import { describe, expect, it } from "vitest";
import { X_PRICE, xCost, xCostLines } from "./cost";
import { previewPieces, PREVIEW_MAX_CHARS } from "./preview";

// S5a: the X cost line. S4a: preview pieces (text stays text).
describe("X cost line (S5a)", () => {
  const day = (iso: string) => new Date(`${iso}T12:00:00Z`);

  it("no link = $0.015 and says there is no link", () => {
    const c = xCost("Shipped the installer today.", day("2026-12-06"));
    expect(c).toMatchObject({ amount: 0.015, display: "$0.015", trigger: null });
    expect(xCostLines(c).price).toBe("Estimated cost: about $0.015 to post (no link in the text).");
    expect(xCostLines(c).short).toBe("About $0.015 to post (estimated).");
  });

  it("a BARE domain triggers the link rate and the line names the triggering text", () => {
    const c = xCost("Still free, built in public. spectravo.dev #buildinpublic", day("2026-12-06"));
    expect(c).toMatchObject({ amount: 0.2, display: "$0.20", trigger: "spectravo.dev", withoutDisplay: "$0.015" });
    expect(xCostLines(c).price).toBe("Estimated cost: about $0.20 because X may count spectravo.dev as a link (not confirmed yet) (without it: $0.015).");
    expect(xCostLines(c).short).toBe("About $0.20 to post (estimated), because X may count spectravo.dev as a link (not confirmed yet).");
  });

  it("S-151 F6: a bare domain is XA-01 (UNKNOWN), so no sentence states it as a fact; a full https address may say 'counts as a link' (X's pricing page says so)", () => {
    const bare = xCostLines(xCost("Shipping today, details at spectravo.dev", day("2026-12-06")));
    for (const line of [bare.price, bare.short]) {
      expect(line).toContain("X may count spectravo.dev as a link (not confirmed yet)");
      expect(line).not.toMatch(/spectravo\.dev counts as a link/);
    }
    const full = xCostLines(xCost("details at https://spectravo.dev/start", day("2026-12-06")));
    expect(full.price).toBe("Estimated cost: about $0.20 because https://spectravo.dev/start counts as a link (without it: $0.015).");
    expect(full.short).toBe("About $0.20 to post (estimated), because https://spectravo.dev/start counts as a link.");
    // www.… has no scheme: it is the same unknown as a bare domain
    expect(xCostLines(xCost("see www.other.org", day("2026-12-06"))).price).toContain("X may count www.other.org as a link (not confirmed yet)");
  });

  it("a full https link names that link; the FIRST link is named when there are several", () => {
    expect(xCost("read https://example.com/a?b=1 and www.other.org", day("2026-12-06")).trigger).toBe("https://example.com/a?b=1");
  });

  it("things that merely look dotted are not links: v1.2, e.g., an email", () => {
    for (const t of ["v1.2 is out", "e.g. this", "mail me@foo.com", "end."]) expect(xCost(t, day("2026-12-06")).trigger, t).toBeNull();
  });

  it("empty text does not crash and costs the plain rate", () => {
    expect(xCost("", day("2026-12-06"))).toMatchObject({ amount: 0.015, trigger: null });
    expect(xCost("   \n ", day("2026-12-06")).trigger).toBeNull();
  });

  it("fresh price: dated line, no warning", () => {
    const c = xCost("hi", day("2026-12-08"));
    expect(c).toMatchObject({ stale: false, ageDays: 1, checkedOnLabel: "7 Dec 2026" });
    expect(xCostLines(c).source).toBe("Price from X's page, checked 7 Dec 2026.");
  });

  it("stale price (injected clock): exactly 90 days is still fresh, 91 warns, and the warning says how old", () => {
    expect(xCost("hi", day("2027-03-07")).stale).toBe(false); // 7 Dec + 90 days
    const old = xCost("hi", day("2027-03-08"));
    expect(old).toMatchObject({ stale: true, ageDays: 91 });
    expect(xCostLines(old).source).toBe("Price from X's page, checked 7 Dec 2026. That was 91 days ago, so it may be out of date.");
    expect(xCostLines(xCost("hi", day("2028-01-01"))).source).toMatch(/may be out of date/);
  });

  it("the prices in code are the two prices from X's page and carry their source", () => {
    expect(X_PRICE.plain).toBe(0.015);
    expect(X_PRICE.withUrl).toBe(0.2);
    expect(X_PRICE.source).toBe("https://docs.x.com/x-api/getting-started/pricing");
  });
});

describe("preview pieces (S4a): text stays text", () => {
  const join = (p: ReturnType<typeof previewPieces>) => p.map((x) => x.text).join("");

  it("HTML in a post comes back as plain strings, unchanged (the screen renders them as text children)", () => {
    const evil = `<script>alert(1)</script> <img src=x onerror=alert(2)> & "quotes" https://a.example/<b>x</b>`;
    for (const id of ["bluesky", "x", "linkedin", "threads"] as const) {
      const pieces = previewPieces(id, evil);
      expect(join(pieces), id).toBe(evil); // nothing escaped, nothing dropped, nothing turned into markup
      expect(pieces.every((p) => typeof p.text === "string" && ["text", "link", "tag"].includes(p.kind))).toBe(true);
    }
  });

  it("previewPieces (tests only, no screen uses it yet): X and Threads link and #tag pieces; LinkedIn links only; Bluesky links and #tags (S4b: the ones it sends as facets)", () => {
    const t = "ship it spectravo.dev #buildinpublic done";
    const kinds = (id: "bluesky" | "x" | "linkedin" | "threads") => previewPieces(id, t).filter((p) => p.kind !== "text").map((p) => `${p.kind}:${p.text}`);
    expect(kinds("x")).toEqual(["link:spectravo.dev", "tag:#buildinpublic"]);
    expect(kinds("threads")).toEqual(["link:spectravo.dev", "tag:#buildinpublic"]);
    expect(kinds("linkedin")).toEqual(["link:spectravo.dev"]);
    expect(kinds("bluesky")).toEqual(["link:spectravo.dev", "tag:#buildinpublic"]);
  });

  it("indices stay right after emoji and CJK (UTF-16 offsets)", () => {
    const t = "🎉🎉 日本語 spectravo.dev ✨ #tag";
    const p = previewPieces("x", t);
    expect(join(p)).toBe(t);
    expect(p.filter((x) => x.kind !== "text").map((x) => x.text)).toEqual(["spectravo.dev", "#tag"]);
  });

  it("shows the text the way it will be posted (CRLF -> LF, trimmed); empty gives no pieces", () => {
    expect(join(previewPieces("x", "  a\r\nb  "))).toBe("a\nb");
    expect(previewPieces("x", " \n ")).toEqual([]);
  });

  it("a 500-char unbroken string stays one piece and never throws", () => {
    const s = "a".repeat(500);
    expect(previewPieces("threads", s)).toEqual([{ text: s, kind: "text" }]);
  });

  it("huge text (past the save limit) is not scanned for links: one plain piece, fast", () => {
    const big = "a.".repeat(PREVIEW_MAX_CHARS);
    const t0 = Date.now();
    expect(previewPieces("x", big)).toHaveLength(1);
    expect(Date.now() - t0).toBeLessThan(200);
  });

  it("RTL text is passed through untouched", () => {
    const rtl = "مرحبا بالعالم spectravo.dev";
    expect(join(previewPieces("x", rtl))).toBe(rtl);
  });
});
