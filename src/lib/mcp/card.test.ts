import { describe, expect, it } from "vitest";
import { appBaseUrl, composeUrl, homeUrl } from "@/lib/mcp/links";
import { MCP_INSTRUCTIONS, MCP_INSTRUCTIONS_HEAD } from "@/lib/mcp/instructions";
import { NEXT_STEP, SNIPPET_CHARS, TITLE_CHARS, firstChars, shapeCard, shapeCreateResult, shapeUpdateResult, type TabCard } from "@/lib/mcp/card";
import { checkText, xCost, xCostLines } from "@/platforms/rules";

// S-297 A5, design 8.1 test 5 and the card rules of section 5: the shaper is pure, so every rule is pinned here with plain values.
const ID = "123e4567-e89b-42d3-a456-426614174000";
const BASE = "http://localhost:3000";
const tab = (platform: TabCard["platform"], over: Partial<TabCard> = {}): TabCard => ({ platform, included: true, connected: true, used: 10, limit: 300, ok: true, problems: [], ...over });
const input = (over: Record<string, unknown> = {}) => ({ postId: ID, main: "Shipped the thing.", tabs: [tab("bluesky"), tab("x", { limit: 280 })], suggestedAt: null, suggestedTimezone: null, note: null, revision: 1, ...over });

describe("links (design 5.3: APP_BASE_URL, else localhost on the port; a UUID and nothing else)", () => {
  it("APP_BASE_URL wins; a trailing slash and anything after the path are dropped; a bad value is ignored", () => {
    expect(appBaseUrl({ APP_BASE_URL: "https://spectravo.example.com/" })).toBe("https://spectravo.example.com");
    expect(appBaseUrl({ APP_BASE_URL: "https://spectravo.example.com/app/?x=1#y" })).toBe("https://spectravo.example.com/app");
    expect(appBaseUrl({ APP_BASE_URL: "ftp://nope" })).toBe("http://localhost:3000");
    expect(appBaseUrl({ APP_BASE_URL: "not a url" })).toBe("http://localhost:3000");
  });
  it("without APP_BASE_URL: localhost on SPECTRAVO_PORT, else PORT, else 3000; a broken port falls through", () => {
    expect(appBaseUrl({})).toBe("http://localhost:3000");
    expect(appBaseUrl({ PORT: "4000" })).toBe("http://localhost:4000");
    expect(appBaseUrl({ PORT: "4000", SPECTRAVO_PORT: "5000" })).toBe("http://localhost:5000");
    expect(appBaseUrl({ SPECTRAVO_PORT: "70000", PORT: "x" })).toBe("http://localhost:3000");
  });
  it("a compose link is the base + /compose/<uuid>, lower-cased, and a value that is not a UUID throws (no free text can reach a link)", () => {
    expect(composeUrl(BASE, ID.toUpperCase())).toBe(`${BASE}/compose/${ID}`);
    expect(homeUrl(BASE)).toBe(`${BASE}/`);
    for (const bad of ["../x", `${ID}?token=1`, `${ID}/../..`, "", "spv_" + "a".repeat(43)]) expect(() => composeUrl(BASE, bad), bad).toThrow();
  });
});

describe("instructions (design 1.2: first 512 characters self-contained)", () => {
  it("the first 512 characters already say: drafts only, cannot schedule or publish, tell the user to open the link and press Schedule", () => {
    const head = MCP_INSTRUCTIONS.slice(0, 512);
    expect(MCP_INSTRUCTIONS_HEAD.length).toBeLessThanOrEqual(512);
    expect(MCP_INSTRUCTIONS.startsWith(MCP_INSTRUCTIONS_HEAD)).toBe(true);
    expect(head).toMatch(/cannot schedule, post/i);
    expect(head).toMatch(/open the link/i);
    expect(head).toMatch(/press Schedule in Spectravo themselves/i);
    expect(head).toMatch(/nothing goes out until they do/i);
  });
  it("never promises that anything is, or will be, posted or scheduled by the AI; names every tool the server has", () => {
    expect(MCP_INSTRUCTIONS).not.toMatch(/will be (?:posted|published|scheduled)|is scheduled for|I'll post|schedule_post/i);
    for (const tool of ["list_accounts", "create_drafts", "update_draft", "discard_draft", "list_posts", "get_post_status"]) expect(MCP_INSTRUCTIONS, tool).toContain(tool);
  });
});

describe("firstChars", () => {
  it("folds whitespace, cuts at whole code points (an emoji is never split) and adds nothing", () => {
    expect(firstChars("a\n\n  b\tc", 10)).toBe("a b c");
    const cut = firstChars("😀".repeat(100), 80);
    expect(Array.from(cut)).toHaveLength(80);
    expect(cut).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
  });
});

describe("shapeCard", () => {
  it("status is the word draft, the tile is TITLE_CHARS / SNIPPET_CHARS of the text, badges are the included platforms, the link is /compose/<uuid>", () => {
    const main = "w".repeat(500);
    const c = shapeCard(input({ main, tabs: [tab("bluesky"), tab("x", { included: false, used: undefined, limit: undefined, ok: undefined, problems: undefined }), tab("linkedin")] }), BASE);
    expect(c.status).toBe("draft");
    expect(TITLE_CHARS).toBe(80); // the number itself is the contract: a tile title is 80 characters
    expect(c.tile.title).toHaveLength(80);
    expect(c.tile.snippet).toHaveLength(SNIPPET_CHARS);
    expect(c.tile.badges).toEqual(["bluesky", "linkedin"]);
    expect(c.open_url).toBe(`${BASE}/compose/${ID}`);
    expect(c.revision).toBe(1);
  });
  it("an excluded tab keeps included:false and carries no counts (no rule ran for it)", () => {
    const bare = tab("threads", { included: false, connected: false, used: undefined, limit: undefined, ok: undefined, problems: undefined });
    const c = shapeCard(input({ tabs: [tab("bluesky"), bare] }), BASE);
    const t = c.tabs.find((x) => x.platform === "threads")!;
    expect(t).toEqual({ platform: "threads", included: false, connected: false });
    // even when the caller hands over counts for an excluded tab, the shaper drops them
    const sloppy = shapeCard(input({ tabs: [tab("bluesky"), tab("linkedin", { included: false, used: 5, limit: 3000, ok: true, problems: [], estimated_cost: "x" })] }), BASE);
    expect(sloppy.tabs[1]).toEqual({ platform: "linkedin", included: false, connected: true });
  });
  it("the suggestion is an ISO time and nothing else: it never turns into a schedule word", () => {
    const c = shapeCard(input({ suggestedAt: new Date("2026-12-25T03:30:00Z"), suggestedTimezone: "Asia/Kolkata", note: "friday morning" }), BASE);
    expect(c.suggested_at).toBe("2026-12-25T03:30:00.000Z");
    expect(JSON.stringify(c)).not.toMatch(/scheduled/i);
  });
  it("the X estimate is the app's own sentence, verbatim, stale note included (the card never builds money text)", () => {
    const text = "Read this https://example.com/post today";
    const own = xCostLines(xCost(text)).short;
    const c = shapeCard(input({ tabs: [tab("x", { limit: 280, estimated_cost: own })] }), BASE);
    expect(c.tabs[0].estimated_cost).toBe(own);
    expect(own).toMatch(/^About \$/);
    const stale = xCostLines(xCost(text, new Date("2027-12-01T00:00:00Z"))).short;
    expect(stale).toMatch(/Price may be out of date\.$/);
    expect(shapeCard(input({ tabs: [tab("x", { estimated_cost: stale })] }), BASE).tabs[0].estimated_cost).toBe(stale);
  });
  it("a card built from the real rules for a real text carries the counts of checkText", () => {
    const r = checkText("bluesky", "hello");
    const c = shapeCard(input({ main: "hello", tabs: [tab("bluesky", { used: r.used, limit: r.limit, ok: r.ok, problems: r.problems })] }), BASE);
    expect(c.tabs[0]).toMatchObject({ used: 5, limit: 300, ok: true, problems: [] });
  });
});

describe("shapeCreateResult: the count, the link to the app, the honest words", () => {
  const cards = [shapeCard(input({ index: 0 }), BASE), shapeCard(input({ index: 1, postId: "223e4567-e89b-42d3-a456-426614174000", replayed: true }), BASE)];
  it("summary.scheduled is the number 0 whatever goes in, status of every card is draft, and the counts add up", () => {
    const r = shapeCreateResult(cards, [{ index: 2, message: "too long" }], BASE);
    expect(r.structured.summary).toEqual({ count: 2, created: 1, rejected: 1, replayed: 1, platforms: ["bluesky", "x"], scheduled: 0 });
    expect(r.structured.cards.every((c) => c.status === "draft")).toBe(true);
    expect(r.structured.open_all_url).toBe(`${BASE}/`);
    expect(r.structured.next_step).toBe(NEXT_STEP);
  });
  it("the terminal text says Nothing is scheduled, links to the Posts list and every draft, lists what was rejected and why, and says what the owner does next", () => {
    const t = shapeCreateResult(cards, [{ index: 2, message: "Bluesky: too long" }], BASE).text;
    expect(t).toContain("Created 1 draft for Bluesky, X (1 already saved earlier, nothing written for them). Nothing is scheduled.");
    expect(t).toContain(`Open them: ${BASE}/`);
    expect(t).toContain(`${BASE}/compose/${ID}`);
    expect(t).toContain("Not saved: item 3: Bluesky: too long");
    expect(t.trim().endsWith(NEXT_STEP)).toBe(true);
  });
  it("nothing saved at all: says so, still says nothing is scheduled, and never says Created", () => {
    const t = shapeCreateResult([], [{ index: 0, message: "empty" }], BASE);
    expect(t.text).toMatch(/^No draft was saved\. Nothing is scheduled\./);
    expect(t.text).not.toMatch(/Created/);
    expect(t.structured.summary).toMatchObject({ count: 0, created: 0, rejected: 1, scheduled: 0 });
  });
  it("plain text only: no HTML, and no markdown link is built from the AI's words (a hostile title stays as the text it is)", () => {
    const hostile = "<img src=x onerror=1> [click](https://evil.example)";
    const t = shapeCreateResult([shapeCard(input({ main: hostile }), BASE)], [], BASE);
    const own = t.text.replace(hostile, "");
    expect(own).not.toMatch(/<[a-z]|\]\(/i); // everything the shaper itself wrote is free of markup
    expect(JSON.stringify(shapeCard(input(), BASE))).not.toMatch(/<[a-z]|\]\(/i);
  });
  it("no word of a card says Scheduled / posted / will go out about a draft", () => {
    const r = shapeCreateResult(cards, [], BASE);
    const own = (JSON.stringify(r.structured) + r.text).replace(/Nothing is scheduled( or published)?/g, "").replace(/"scheduled":0/g, "");
    expect(own).not.toMatch(/\bscheduled\b|will go out|has been posted|is live|\bpublished\b/i);
  });
});

describe("shapeUpdateResult", () => {
  it("one card; a replay says nothing was written", () => {
    const c = shapeCard(input(), BASE);
    expect(shapeUpdateResult(c, false).text).toMatch(/^Draft updated\. Nothing is scheduled\./);
    const again = shapeUpdateResult(c, true);
    expect(again.text).toMatch(/^That change was already saved; nothing was written\./);
    expect(again.structured).toMatchObject({ updated: false, replayed: true });
  });
});
