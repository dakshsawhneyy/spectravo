import { describe, expect, it } from "vitest";
import { MCP_BODY_MAX_BYTES } from "@/lib/mcp/limits";
import { readBodyLimited } from "@/lib/mcp/authenticate";

// S-295 N2 (Skeptic S-290, mutant Y2): the 256 KB counter in readBodyLimited is the ONLY bound on how much of a body the route reads for a caller with a
// valid token (src/proxy.ts no longer buffers /api/mcp, S-289 F1). The old tests saw only the STATUS (a 413), which a counter that reads the whole body
// and checks at the end also gives. These tests count how much is PULLED from the stream and whether it is CANCELLED, so the early stop is pinned.
// (The same rule over a real socket with a valid token is body-stop.int.test.ts.)

const CHUNK = 64 * 1024;

/** An endless body: every pull makes one 64 KB piece. `stats` says how many pieces were asked for and whether the reader cancelled. */
function endless(maxPieces = 1_000) {
  const stats = { pulls: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>({
    pull(ctl) {
      stats.pulls += 1;
      if (stats.pulls > maxPieces) ctl.close();
      else ctl.enqueue(new Uint8Array(CHUNK).fill(120));
    },
    cancel() {
      stats.cancelled = true;
    },
  });
  const request = new Request("http://localhost:3000/api/mcp", { method: "POST", body: stream, duplex: "half" } as RequestInit);
  return { request, stats };
}

describe("S-295 N2: readBodyLimited stops pulling at the limit", () => {
  it("an endless body: answers null after about 256 KB, pulled at most 2 pieces past the crossing, and cancels the stream (it does not read to the end)", async () => {
    const { request, stats } = endless();
    expect(await readBodyLimited(request)).toBeNull();
    const crossing = Math.floor(MCP_BODY_MAX_BYTES / CHUNK) + 1; // the 5th piece is the one that crosses 256 KB
    expect(stats.pulls).toBeGreaterThanOrEqual(crossing);
    expect(stats.pulls).toBeLessThanOrEqual(crossing + 2); // a stream may pull one piece ahead of the reader
    expect(stats.cancelled).toBe(true);
  });

  it("the same for a smaller limit passed in: the stop is at THAT limit", async () => {
    const { request, stats } = endless();
    expect(await readBodyLimited(request, CHUNK)).toBeNull();
    expect(stats.pulls).toBeLessThanOrEqual(4);
    expect(stats.cancelled).toBe(true);
  });

  it("a body of exactly the limit is read whole, to its end, and is not cancelled (the edge passes)", async () => {
    const stats = { pulls: 0, cancelled: false };
    const stream = new ReadableStream<Uint8Array>({
      pull(ctl) {
        stats.pulls += 1;
        if (stats.pulls <= MCP_BODY_MAX_BYTES / CHUNK) ctl.enqueue(new Uint8Array(CHUNK).fill(121));
        else ctl.close();
      },
      cancel() {
        stats.cancelled = true;
      },
    });
    const body = await readBodyLimited(new Request("http://localhost:3000/api/mcp", { method: "POST", body: stream, duplex: "half" } as RequestInit));
    expect(body?.byteLength).toBe(MCP_BODY_MAX_BYTES);
    expect(stats.cancelled).toBe(false);
  });

  it("one byte over the limit is null; a request with no body is an empty array", async () => {
    const over = new Request("http://localhost:3000/api/mcp", { method: "POST", body: new Uint8Array(MCP_BODY_MAX_BYTES + 1) });
    expect(await readBodyLimited(over)).toBeNull();
    expect((await readBodyLimited(new Request("http://localhost:3000/api/mcp", { method: "POST" })))?.byteLength).toBe(0);
  });
});
