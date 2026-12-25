import { afterEach, describe, expect, it, vi } from "vitest";
import * as rules from "@/platforms/rules";
import { xCost, xCostLines } from "@/platforms/rules";
import { MCP_RULES_BUDGET_MS, MCP_X_TEXT_MAX } from "@/lib/mcp/limits";
import { THREADS_REFUSAL, TOO_HEAVY, clientNameOf, includedFor, mergeUpdate, prepareCreate, prepareUpdateFrom, readNote, readSuggestedTime, type PreparedCreateItem } from "@/lib/mcp/prepare";
import type { DraftSnapshot } from "@/lib/drafts";
import type { PlatformId } from "@/platforms/rules";

// S-297 A4 / design 8.1 T8, T9 and test 10 (the pure half): what may be saved, which rules run on which tab, the time budget. A spy on the real rules module
// counts every call, so "the X rules did not run for a LinkedIn-only item" is a count of zero, not a belief.
const ALL = new Set<PlatformId>(["bluesky", "x", "linkedin"]);
const ONLY_BSKY = new Set<PlatformId>(["bluesky"]);
const NONE = new Set<PlatformId>();
const spies = () => ({ check: vi.spyOn(rules, "checkText"), cost: vi.spyOn(rules, "xCost") });
const checked = (s: ReturnType<typeof spies>, p: string) => s.check.mock.calls.filter((c) => c[0] === p).length;
afterEach(() => vi.restoreAllMocks());
const ok = (x: PreparedCreateItem) => {
  if (!x.ok) throw new Error(`expected a prepared item, got: ${x.message}`);
  return x;
};
const prep = (items: Parameters<typeof prepareCreate>[0], connected: ReadonlySet<PlatformId> = ALL, now?: () => number) => {
  const r = prepareCreate(items, connected, null, now);
  if (r.kind === "refuse") throw new Error(`refused: ${r.message}`);
  return r.items;
};
const WORST = "😀a.".repeat(750); // the slow shape of design 2.5 ("😀a." is 4 UTF-16 units): 3,000 units

describe("includedFor (design 1.2: which platforms an item includes)", () => {
  it("named platforms are exactly the included ones, in the app's order, without duplicates", () => {
    expect(includedFor({ platforms: ["linkedin", "bluesky", "linkedin"] }, ALL)).toEqual({ ok: true, included: ["bluesky", "linkedin"] });
  });
  it("omitted = every connected v1 platform; nothing connected = all three as copy-only tabs", () => {
    expect(includedFor({}, ONLY_BSKY)).toEqual({ ok: true, included: ["bluesky"] });
    expect(includedFor({}, NONE)).toEqual({ ok: true, included: ["bluesky", "x", "linkedin"] });
  });
  it("T9: threads is refused in platforms and in per_platform, with the same sentence; an empty list is refused", () => {
    expect(includedFor({ platforms: ["threads"] }, ALL)).toEqual({ ok: false, message: THREADS_REFUSAL });
    expect(includedFor({ platforms: ["x", "threads"] }, ALL)).toEqual({ ok: false, message: THREADS_REFUSAL });
    expect(includedFor({ per_platform: { threads: "hi" } }, ALL)).toEqual({ ok: false, message: THREADS_REFUSAL });
    expect(includedFor({ platforms: [] }, ALL)).toMatchObject({ ok: false });
  });
  it("per_platform may only name an included platform", () => {
    const r = includedFor({ platforms: ["x"], per_platform: { linkedin: "hi" } }, ALL);
    expect(r).toMatchObject({ ok: false });
    expect(!r.ok && r.message).toMatch(/linkedin/);
    expect(includedFor({ per_platform: { linkedin: "hi" } }, ONLY_BSKY)).toMatchObject({ ok: false });
  });
});

describe("the small readers", () => {
  it("note: one plain line, at most 280 characters; an empty string clears; not mentioned = keep", () => {
    expect(readNote(undefined)).toEqual({ ok: true, note: undefined });
    expect(readNote("  ")).toEqual({ ok: true, note: null });
    expect(readNote(" why ")).toEqual({ ok: true, note: "why" });
    expect(readNote("x".repeat(280))).toMatchObject({ ok: true });
    expect(readNote("x".repeat(281))).toMatchObject({ ok: false });
    for (const bad of ["two\nlines", "tab\there", "rtl\u202Eoverride", "zero\u200Bwidth"]) expect(readNote(bad), JSON.stringify(bad)).toMatchObject({ ok: false });
  });
  it("suggested time: an instant with an offset, or local time + a real zone; never a bare local time, never nonsense", () => {
    expect(readSuggestedTime("2026-12-25T09:00:00+05:30", undefined)).toEqual({ ok: true, value: { at: new Date("2026-12-25T03:30:00Z"), timezone: null } });
    expect(readSuggestedTime("2026-12-25T03:30:00Z", "Asia/Kolkata")).toEqual({ ok: true, value: { at: new Date("2026-12-25T03:30:00Z"), timezone: "Asia/Kolkata" } });
    expect(readSuggestedTime("2026-12-25T09:00", "Asia/Kolkata")).toEqual({ ok: true, value: { at: new Date("2026-12-25T03:30:00Z"), timezone: "Asia/Kolkata" } });
    expect(readSuggestedTime(undefined, undefined)).toEqual({ ok: true, value: undefined });
    for (const [at, zone] of [["2026-12-25T09:00", undefined], ["tomorrow", undefined], ["2026-13-45T09:00:00Z", undefined], ["2026-12-25T09:00", "Mars/Base"], ["2026-12-25T09:00:00Z", "IST"], [undefined, "Asia/Kolkata"]] as const) {
      expect(readSuggestedTime(at, zone), `${at} ${zone}`).toMatchObject({ ok: false });
    }
  });
  it("client name: only from the request's own _meta, one plain line of at most 80 characters", () => {
    const meta = (name: unknown) => ({ _meta: { "io.modelcontextprotocol/clientInfo": { name, version: "1" } } });
    expect(clientNameOf(meta("Claude Code"))).toBe("Claude Code");
    expect(clientNameOf({})).toBeNull();
    expect(clientNameOf(null)).toBeNull();
    for (const bad of ["a\nb", "x".repeat(81), "", 7, "\u202Eevil"]) expect(clientNameOf(meta(bad)), JSON.stringify(bad)).toBeNull();
  });
});

describe("prepareCreate: rejection, tabs, the card's counts", () => {
  it("an item is prepared with all four tabs: the included ones linked or own, every other tab (threads always) included:false", () => {
    const [a] = prep([{ text: "hello", platforms: ["bluesky", "x"], per_platform: { x: "short x" } }]).map(ok);
    expect(a.normalised.tabs.map((t) => [t.platform, t.included, t.linked, t.body])).toEqual([
      ["bluesky", true, true, "hello"],
      ["x", true, false, "short x"],
      ["linkedin", false, true, "hello"],
      ["threads", false, true, "hello"],
    ]);
    expect(a.cardTabs.map((t) => [t.platform, t.included])).toEqual([["bluesky", true], ["x", true], ["linkedin", false], ["threads", false]]);
    expect(a.cardTabs[0]).toMatchObject({ used: 5, limit: 300, ok: true });
  });
  it("an over-limit or empty item is rejected with a sentence that names the platform and its limit, nothing is saved for it, the next item is still prepared", () => {
    const items = prep([{ text: "x".repeat(350), platforms: ["bluesky"] }, { text: "   " }, { text: "fine", platforms: ["bluesky"] }]);
    expect(items[0]).toMatchObject({ ok: false });
    expect(!items[0].ok && items[0].message).toMatch(/Bluesky \(350 of 300\)/);
    expect(!items[0].ok && items[0].message).toMatch(/Nothing was saved for this item/);
    expect(items[1]).toMatchObject({ ok: false, message: "text is empty. Write the post first." });
    expect(items[2].ok).toBe(true);
  });
  it("the X tab carries the app's own estimate sentence, verbatim", () => {
    const [a] = prep([{ text: "see https://example.com/x", platforms: ["x"] }]).map(ok);
    expect(a.cardTabs.find((t) => t.platform === "x")!.estimated_cost).toBe(xCostLines(xCost("see https://example.com/x")).short);
    expect(a.cardTabs.find((t) => t.platform === "bluesky")!).not.toHaveProperty("estimated_cost");
  });
  it("a NUL character, a request_id that is no UUID, a bad note and a bad time reject the item (each with its own sentence)", () => {
    const items = prep([{ text: "a\u0000b", platforms: ["bluesky"] }, { text: "ok", platforms: ["bluesky"], request_id: "nope" }, { text: "ok", platforms: ["bluesky"], note: "a\nb" }, { text: "ok", platforms: ["bluesky"], suggested_at: "soon" }]);
    expect(items.every((i) => !i.ok)).toBe(true);
    expect(items.map((i) => !i.ok && i.message)).toEqual([expect.stringMatching(/cannot be saved/), expect.stringMatching(/request_id must be a UUID/), expect.stringMatching(/one line/), expect.stringMatching(/suggested_at/)]);
  });
  it("the request id is kept lower-case; Windows line endings are stored as \\n", () => {
    const [a] = prep([{ text: "one\r\ntwo", platforms: ["bluesky"], request_id: "123E4567-E89B-42D3-A456-426614174000" }]).map(ok);
    expect(a.requestId).toBe("123e4567-e89b-42d3-a456-426614174000");
    expect(a.normalised.main).toBe("one\ntwo");
  });
});

describe("size limits come first and refuse the CALL before any rule runs (design 2.3 step 4)", () => {
  it("21 items, a 3,001-character text and 30,001 characters in all are refused with checkText called ZERO times", () => {
    const s = spies();
    for (const items of [Array.from({ length: 21 }, () => ({ text: "a", platforms: ["bluesky" as const] })), [{ text: "a".repeat(3001), platforms: ["linkedin" as const] }], Array.from({ length: 11 }, () => ({ text: "a".repeat(3000), platforms: ["linkedin" as const] }))]) {
      const r = prepareCreate(items, ALL, null);
      expect(r.kind).toBe("refuse");
    }
    expect(s.check).not.toHaveBeenCalled();
    expect(s.cost).not.toHaveBeenCalled();
  });
});

describe("T8 (b), (f), (g): which texts reach which rules", () => {
  it("(b) an X text of 1,001 units is refused, naming MCP_X_TEXT_MAX, and the X rules ran zero times", () => {
    const s = spies();
    const r = prepareCreate([{ text: "a".repeat(MCP_X_TEXT_MAX + 1), platforms: ["x"] }], ALL, null);
    expect(r.kind).toBe("refuse");
    expect(r.kind === "refuse" && r.message).toMatch(/MCP_X_TEXT_MAX/);
    expect(checked(s, "x")).toBe(0);
    expect(s.cost).not.toHaveBeenCalled();
  });
  it("(f) a LinkedIn-only item of 3,000 units of the worst shape is ACCEPTED; only checkText('linkedin') ran (once); x, bluesky, threads and xCost ran zero times; the other three tabs are excluded and carry no counts", () => {
    const s = spies();
    const [a] = prep([{ text: WORST, platforms: ["linkedin"] }]).map(ok);
    expect(WORST.length).toBe(3000);
    expect(checked(s, "linkedin")).toBe(1);
    for (const p of ["bluesky", "x", "threads"]) expect(checked(s, p), p).toBe(0);
    expect(s.cost).not.toHaveBeenCalled();
    expect(a.normalised.tabs.filter((t) => !t.included).map((t) => t.platform)).toEqual(["bluesky", "x", "threads"]);
    expect(a.cardTabs.filter((t) => !t.included).every((t) => t.used === undefined && t.problems === undefined)).toBe(true);
  });
  it("(g) X included with a 3,000-unit main text and no own X text is refused (X rules zero); with an own X text of 280 units it is accepted and the X rules and xCost saw THAT text, LinkedIn the 3,000-unit main text", () => {
    const s = spies();
    const refused = prepareCreate([{ text: WORST, platforms: ["x", "linkedin"] }], ALL, null);
    expect(refused.kind === "refuse" && refused.message).toMatch(/MCP_X_TEXT_MAX/);
    expect(checked(s, "x")).toBe(0);
    expect(s.cost).not.toHaveBeenCalled();
    const own = "short x text ".repeat(20).slice(0, 240);
    const [a] = prep([{ text: WORST, platforms: ["x", "linkedin"], per_platform: { x: own } }]).map(ok);
    expect(s.check.mock.calls.filter((c) => c[0] === "x").map((c) => c[1])).toEqual([own]);
    expect(s.cost.mock.calls.map((c) => c[0])).toEqual([own]);
    expect(s.check.mock.calls.filter((c) => c[0] === "linkedin").map((c) => (c[1] as string).length)).toEqual([3000]);
    expect(a.included).toEqual(["x", "linkedin"]);
  });
  it("in every case above the Threads rules ran zero times (design: never for threads)", () => {
    const s = spies();
    prep([{ text: "one" }, { text: "two", platforms: ["bluesky", "x", "linkedin"] }, { text: "three", platforms: ["linkedin"] }]);
    prepareCreate([{ text: "t", platforms: ["threads"] }], ALL, null);
    expect(checked(s, "threads")).toBe(0);
  });
});

describe("T8 (a): the time budget, between items", () => {
  it(`when the call has used ${MCP_RULES_BUDGET_MS} ms the remaining items are refused as too heavy, nothing is prepared for them and their rules never ran`, () => {
    const s = spies();
    let t = 0;
    const clock = () => t;
    // each item "takes" 200 ms: the clock moves after every item's rules
    s.check.mockImplementation(((p: PlatformId, text: string) => {
      t += 200;
      return { ok: true, used: text.length, limit: 300, problems: [] };
    }) as never);
    const items = prep(Array.from({ length: 5 }, (_, i) => ({ text: `item ${i}`, platforms: ["bluesky" as const] })), ALL, clock);
    expect(items.map((i) => i.ok)).toEqual([true, true, true, false, false]);
    expect(items.slice(3).map((i) => !i.ok && i.message)).toEqual([TOO_HEAVY, TOO_HEAVY]);
    expect(s.check).toHaveBeenCalledTimes(3);
  });
});

// ---- update_draft ---------------------------------------------------------------------------------------------------------------------------------
const snapshot = (over: Partial<DraftSnapshot> = {}, tabs?: Partial<DraftSnapshot["tabs"][number]>[]): DraftSnapshot => ({
  postId: "123e4567-e89b-42d3-a456-426614174000",
  clientRequestId: "223e4567-e89b-42d3-a456-426614174000",
  revision: 2,
  updatedAt: new Date(),
  main: "main text",
  tabs: (["bluesky", "x", "linkedin", "threads"] as const).map((platform, i) => ({ id: `t${i}`, platform, status: "draft", linked: true, included: platform !== "threads", body: "main text", connected: platform === "bluesky", threadPosition: 0, ...(tabs?.[i] ?? {}) })),
  ...over,
});

describe("update_draft: the draft as it would be after the change", () => {
  it("text moves every linked tab with it; a tab that had its own words keeps them", () => {
    const cur = snapshot({}, [{}, { linked: false, body: "own x" }, {}, {}]);
    const m = mergeUpdate(cur, { text: "new main" });
    expect(m).toMatchObject({ ok: true, included: ["bluesky", "x", "linkedin"] });
    expect(m.ok && m.tabs.map((t) => [t.platform, t.linked, t.body])).toEqual([["bluesky", true, undefined], ["x", false, "own x"], ["linkedin", true, undefined], ["threads", true, undefined]]);
  });
  it("per_platform changes only the platforms it names; platforms replaces the included set; threads is refused", () => {
    const cur = snapshot({}, [{}, { linked: false, body: "own x" }, {}, {}]);
    const m = mergeUpdate(cur, { per_platform: { linkedin: "li words" }, platforms: ["x", "linkedin"] });
    expect(m.ok && m.tabs.map((t) => [t.platform, t.included, t.linked, t.body])).toEqual([["bluesky", false, true, undefined], ["x", true, false, "own x"], ["linkedin", true, false, "li words"], ["threads", false, true, undefined]]);
    expect(mergeUpdate(cur, { platforms: ["threads"] })).toEqual({ ok: false, message: THREADS_REFUSAL });
    expect(mergeUpdate(cur, { per_platform: { bluesky: "x" }, platforms: ["x"] })).toMatchObject({ ok: false });
  });
  it("nothing to change, an empty text and a 3,001-character text are refused before any rule", () => {
    const s = spies();
    const base = { post_id: "123e4567-e89b-42d3-a456-426614174000", base_revision: 2 };
    expect(prepareUpdateFrom(snapshot(), base, { postId: "p" }, ALL, null)).toMatchObject({ kind: "refuse", message: expect.stringMatching(/Nothing to change/) });
    expect(prepareUpdateFrom(snapshot(), { ...base, text: " " }, { postId: "p" }, ALL, null)).toMatchObject({ kind: "refuse" });
    expect(prepareUpdateFrom(snapshot(), { ...base, text: "a".repeat(3001) }, { postId: "p" }, ALL, null)).toMatchObject({ kind: "refuse", message: expect.stringMatching(/MCP_TEXT_MAX/) });
    expect(s.check).not.toHaveBeenCalled();
  });
  it("a text that breaks a platform's rule is prepared WITH a problem sentence (nothing will be written); a good one runs the rules for the included tabs only", () => {
    const s = spies();
    const base = { post_id: "123e4567-e89b-42d3-a456-426614174000", base_revision: 2, platforms: ["bluesky" as const] };
    const bad = prepareUpdateFrom(snapshot(), { ...base, text: "x".repeat(400) }, { postId: "p" }, ALL, null);
    expect(bad).toMatchObject({ kind: "update", skip: false, problem: expect.stringMatching(/Bluesky \(400 of 300\)/) });
    s.check.mockClear();
    const good = prepareUpdateFrom(snapshot(), { ...base, text: "fine now" }, { postId: "p" }, ALL, null);
    expect(good).toMatchObject({ kind: "update", skip: false, problem: null, baseRevision: 2 });
    expect(s.check.mock.calls.map((c) => c[0])).toEqual(["bluesky"]);
  });
});
