import { describe, expect, it } from "vitest";
import * as limits from "@/lib/mcp/limits";

const { MCP_ITEMS_PER_CALL, MCP_TEXT_MAX, MCP_X_TEXT_MAX, MCP_CALL_TEXT_MAX, MCP_WRITE_IN_FLIGHT_MAX, enterWrite, writesInFlight, sizeProblem, isWriteTool } = limits;

// S-270 B6 (pure parts): the size rules and the busy check. The database counts are in run-call.int.test.ts.
describe("S-270 B6 size rules (pure)", () => {
  const ok = (t: string) => ({ texts: [t], xText: null });
  it("a text of exactly MCP_TEXT_MAX passes, one unit more is refused with a sentence that names the limit", () => {
    expect(sizeProblem([ok("a".repeat(MCP_TEXT_MAX))])).toBeNull();
    expect(sizeProblem([ok("a".repeat(MCP_TEXT_MAX + 1))])).toMatch(/3000 characters \(MCP_TEXT_MAX\)/);
  });
  it("an X text of exactly MCP_X_TEXT_MAX passes, one unit more is refused naming MCP_X_TEXT_MAX; a long text that does NOT go to X is not refused by the X limit", () => {
    expect(sizeProblem([{ texts: ["a".repeat(MCP_X_TEXT_MAX)], xText: "a".repeat(MCP_X_TEXT_MAX) }])).toBeNull();
    expect(sizeProblem([{ texts: ["a"], xText: "a".repeat(MCP_X_TEXT_MAX + 1) }])).toMatch(/MCP_X_TEXT_MAX/);
    expect(sizeProblem([{ texts: ["a".repeat(MCP_TEXT_MAX)], xText: null }])).toBeNull(); // a LinkedIn-only item may be 3,000 long
  });
  it("more than MCP_ITEMS_PER_CALL items is refused; exactly that many passes", () => {
    expect(sizeProblem(Array.from({ length: MCP_ITEMS_PER_CALL }, () => ok("a")))).toBeNull();
    expect(sizeProblem(Array.from({ length: MCP_ITEMS_PER_CALL + 1 }, () => ok("a")))).toMatch(/MCP_ITEMS_PER_CALL/);
  });
  it("all texts of one call together are bounded by MCP_CALL_TEXT_MAX: 10 texts of 3,000 pass, the 11th item does not", () => {
    expect(sizeProblem(Array.from({ length: 10 }, () => ok("a".repeat(3000))))).toBeNull();
    expect(sizeProblem(Array.from({ length: 11 }, () => ok("a".repeat(3000))))).toMatch(/MCP_CALL_TEXT_MAX/);
    expect(MCP_CALL_TEXT_MAX).toBe(30000);
  });
  it("the numbers relate the way the design needs: X text < text < call; the write tools are the three of the design", () => {
    expect(MCP_X_TEXT_MAX).toBeLessThan(MCP_TEXT_MAX);
    expect(MCP_TEXT_MAX).toBeLessThanOrEqual(MCP_CALL_TEXT_MAX);
    expect(limits.MCP_WRITE_TOOLS).toEqual(["create_drafts", "update_draft", "discard_draft"]);
    expect(isWriteTool("create_drafts")).toBe(true);
    expect(isWriteTool("list_posts")).toBe(false);
  });
});

describe("S-270 B6 the busy check (write calls of one token running at once)", () => {
  it("lets MCP_WRITE_IN_FLIGHT_MAX calls in, refuses the next, and lets one in again after a call leaves", () => {
    const id = `t-${Math.random()}`;
    const left: (() => void)[] = [];
    for (let i = 0; i < MCP_WRITE_IN_FLIGHT_MAX; i++) {
      const l = enterWrite(id);
      expect(l).not.toBeNull();
      left.push(l!);
    }
    expect(MCP_WRITE_IN_FLIGHT_MAX).toBe(2);
    expect(enterWrite(id)).toBeNull();
    expect(writesInFlight(id)).toBe(2);
    left[0]();
    expect(writesInFlight(id)).toBe(1);
    const again = enterWrite(id);
    expect(again).not.toBeNull();
    again!();
    left[1]();
    expect(writesInFlight(id)).toBe(0);
  });
  it("leaving twice frees one slot, not two (a double finally cannot open a third lane)", () => {
    const id = `t-${Math.random()}`;
    const a = enterWrite(id)!;
    const b = enterWrite(id)!;
    a();
    a();
    expect(writesInFlight(id)).toBe(1);
    expect(enterWrite(id)).not.toBeNull();
    expect(enterWrite(id)).toBeNull();
    b();
  });
  it("another token has its own lanes", () => {
    const a = `t-${Math.random()}`;
    const b = `t-${Math.random()}`;
    enterWrite(a);
    enterWrite(a);
    expect(enterWrite(a)).toBeNull();
    expect(enterWrite(b)).not.toBeNull();
  });
});
