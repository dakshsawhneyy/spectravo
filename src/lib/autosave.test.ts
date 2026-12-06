import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Autosave, key, type AutosaveSnapshot, type SavePayload, type SendRequest, type SendResult, type WireDraft } from "./autosave";

// The browser rules of autosave (design 1d and S3 plan notes N1-N4), against a tiny fake of the server's revision rule:
//   first save (baseRevision null) = revision 1, or "already this" if the text matches; a later save needs the current
//   revision, otherwise {conflict}; the same content as stored is success without a new revision.
class FakeServer {
  revision = 0;
  stored: SavePayload | null = null;
  requests: SendRequest[] = [];
  /** Per request number (1-based): "drop" = the server APPLIES it but the answer is lost; "down" = nothing applied, no answer. */
  fail = new Map<number, "drop" | "down">();
  slowMs = 0;
  discarded = false;

  draft(): WireDraft {
    return { postId: "p1", clientRequestId: "c1", revision: this.revision, updatedAt: "2026-12-06T10:00:00Z", main: this.stored!.main, tabs: [] };
  }
  async handle(req: SendRequest): Promise<SendResult> {
    this.requests.push(req);
    const n = this.requests.length;
    if (this.slowMs) await new Promise((r) => setTimeout(r, this.slowMs));
    const f = this.fail.get(n);
    if (f === "down") return { ok: false, code: "unavailable", message: "down" };
    const out = this.apply(req);
    if (f === "drop") return { ok: false, code: "unavailable", message: "answer lost" };
    return out;
  }
  private apply(req: SendRequest): SendResult {
    if (this.discarded) return { ok: false, code: "not_found", message: "gone" };
    if (!this.stored) {
      if (req.baseRevision !== null) return { ok: false, code: "not_found", message: "gone" };
      if (!req.payload.main.trim()) return { ok: true, saved: false, reason: "empty" };
      this.stored = req.payload;
      this.revision = 1;
      return { ok: true, saved: true, unchanged: false, draft: this.draft() };
    }
    if (key(this.stored) === key(req.payload)) return { ok: true, saved: true, unchanged: true, draft: this.draft() };
    const expected = req.baseRevision ?? 1;
    if (expected !== this.revision) return { ok: false, code: "conflict", message: "changed elsewhere", server: this.draft() };
    this.stored = req.payload;
    this.revision += 1;
    return { ok: true, saved: true, unchanged: false, draft: this.draft() };
  }
}

const text = (main: string): SavePayload => ({ main, tabs: [] });

describe("Autosave", () => {
  let server: FakeServer;
  let snaps: AutosaveSnapshot[];
  const make = (over: Partial<ConstructorParameters<typeof Autosave>[0]> = {}) =>
    new Autosave({ clientRequestId: "c1", baseRevision: null, send: (r) => server.handle(r), onChange: (s) => snaps.push(s), ...over });
  const last = () => snaps[snaps.length - 1];

  beforeEach(() => {
    vi.useFakeTimers();
    server = new FakeServer();
    snaps = [];
  });
  afterEach(() => vi.useRealTimers());

  it("waits for a pause: five keystrokes inside a second make ONE request with the last text", async () => {
    const a = make();
    for (const t of ["h", "he", "hel", "hell", "hello"]) {
      a.edit(text(t));
      await vi.advanceTimersByTimeAsync(200);
    }
    expect(server.requests).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0].payload.main).toBe("hello");
    expect(last().status).toBe("saved");
  });

  it("a long burst still saves: at the latest 5 s after the first unsaved edit", async () => {
    const a = make();
    for (let i = 0; i < 24; i++) {
      a.edit(text("x".repeat(i + 1)));
      await vi.advanceTimersByTimeAsync(500); // never a 1 s pause
    }
    expect(server.requests.length).toBeGreaterThanOrEqual(2);
    expect(server.requests.length).toBeLessThanOrEqual(3);
    expect(server.requests[0].payload.main.length).toBeLessThanOrEqual(11); // the first one left at ~5 s
  });

  it("one request at a time; typing during a request is coalesced into the next one, with the new revision", async () => {
    server.slowMs = 3000;
    const a = make();
    a.edit(text("one"));
    await vi.advanceTimersByTimeAsync(1000); // request 1 goes out, takes 3 s
    a.edit(text("one two"));
    a.edit(text("one two three"));
    await vi.advanceTimersByTimeAsync(1500);
    expect(server.requests).toHaveLength(1); // still the only one in flight
    await vi.advanceTimersByTimeAsync(10_000);
    expect(server.requests).toHaveLength(2);
    expect(server.requests[1]).toMatchObject({ baseRevision: 1, payload: { main: "one two three" } });
    expect(last().saved?.revision).toBe(2);
  });

  it("a draft opened by id is already saved: flush() answers with it and sends nothing (Schedule right after opening)", async () => {
    server.stored = text("opened");
    server.revision = 3;
    const a = make({ baseRevision: 3, initial: { draft: server.draft(), payload: text("opened") } });
    expect(a.snapshot.status).toBe("saved");
    const f = await a.flush();
    expect(f).toMatchObject({ ok: true, draft: { revision: 3 } });
    expect(server.requests).toHaveLength(0);
    // typing something else afterwards is sent on top of revision 3
    a.edit(text("opened and more"));
    await vi.advanceTimersByTimeAsync(1100);
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0].baseRevision).toBe(3);
  });

  it("typing back to exactly what the server holds sends nothing", async () => {
    const a = make();
    a.edit(text("same"));
    await vi.advanceTimersByTimeAsync(1100);
    a.edit(text("same!"));
    a.edit(text("same"));
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.requests).toHaveLength(1);
    expect(last().status).toBe("saved");
  });

  it("N2: after a LOST answer the SAME payload is re-sent first; later typing follows with the new revision; no false conflict", async () => {
    const a = make();
    a.edit(text("v1"));
    await vi.advanceTimersByTimeAsync(1100); // revision 1 saved
    server.fail.set(2, "drop"); // request 2 lands on the server, the answer is lost
    a.edit(text("v2"));
    await vi.advanceTimersByTimeAsync(1100);
    expect(server.revision).toBe(2);
    expect(last().status).toBe("offline");
    a.edit(text("v3")); // more typing while "offline"
    await vi.advanceTimersByTimeAsync(1100);
    // the retry is the SAME request (v2, base 1), not a coalesced v3 with base 1 (which the server would call a conflict)
    await vi.advanceTimersByTimeAsync(2000);
    const r3 = server.requests[2];
    expect(r3).toMatchObject({ baseRevision: 1, payload: { main: "v2" } });
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.requests[3]).toMatchObject({ baseRevision: 2, payload: { main: "v3" } });
    expect(last().status).toBe("saved");
    expect(server.stored?.main).toBe("v3");
    expect(snaps.some((s) => s.status === "conflict")).toBe(false);
  });

  it("N2 (first save): a lost first answer then more typing gives no conflict either", async () => {
    server.fail.set(1, "drop");
    const a = make();
    a.edit(text("first"));
    await vi.advanceTimersByTimeAsync(1100);
    a.edit(text("first, more"));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(server.stored?.main).toBe("first, more");
    expect(snaps.some((s) => s.status === "conflict")).toBe(false);
    expect(last().status).toBe("saved");
  });

  it("offline: keeps retrying with growing pauses and never loses the text, then recovers", async () => {
    for (const n of [1, 2, 3]) server.fail.set(n, "down");
    const a = make();
    a.edit(text("keep me"));
    await vi.advanceTimersByTimeAsync(1100);
    expect(last().status).toBe("offline");
    expect(a.hasUnsaved).toBe(true);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(last().status).toBe("saved");
    expect(server.stored?.main).toBe("keep me");
    expect(a.hasUnsaved).toBe(false);
  });

  it("N3: Discard cancels a queued retry and ignores a late answer: no request after cancel()", async () => {
    server.fail.set(1, "down");
    const a = make();
    a.edit(text("never kept"));
    await vi.advanceTimersByTimeAsync(1100);
    expect(last().status).toBe("offline"); // a first-save retry is queued
    a.cancel();
    const sent = server.requests.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(server.requests).toHaveLength(sent);
    expect(server.stored).toBeNull();
    expect(last().status).toBe("cancelled");
    a.edit(text("typed after discard")); // a cancelled controller stays cancelled
    await vi.advanceTimersByTimeAsync(10_000);
    expect(server.requests).toHaveLength(sent);
  });

  it("N3: an answer that arrives AFTER cancel() changes nothing", async () => {
    server.slowMs = 5000;
    const a = make();
    a.edit(text("in flight"));
    await vi.advanceTimersByTimeAsync(1100);
    expect(last().status).toBe("saving");
    a.cancel();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(last().status).toBe("cancelled");
    expect(last().saved).toBeNull();
  });

  it("N4: a first save answered with revision > 1 is a conflict (another tab used this id), never 'saved'", async () => {
    server.stored = text("other tab's text");
    server.revision = 3;
    const a = make();
    a.edit(text("my text"));
    await vi.advanceTimersByTimeAsync(1100);
    expect(last().status).toBe("conflict");
    expect(last().saved).toBeNull();
    expect(last().server?.revision).toBe(3);
  });

  it("conflict stops sending; 'Keep mine' sends my text on top of the server's revision; nothing is automatic", async () => {
    const a = make();
    a.edit(text("v1"));
    await vi.advanceTimersByTimeAsync(1100);
    server.stored = text("typed in another tab"); // another browser tab saved
    server.revision = 2;
    a.edit(text("v1 plus mine"));
    await vi.advanceTimersByTimeAsync(1100);
    expect(last().status).toBe("conflict");
    expect(last().server?.main).toBe("typed in another tab");
    const n = server.requests.length;
    a.edit(text("v1 plus mine, more"));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(server.requests).toHaveLength(n); // silent while the user has not decided
    a.keepMine();
    await vi.advanceTimersByTimeAsync(100);
    expect(server.requests[n]).toMatchObject({ baseRevision: 2, payload: { main: "v1 plus mine, more" } });
    expect(last().status).toBe("saved");
    expect(server.stored?.main).toBe("v1 plus mine, more");
  });

  it("'Load that version' (adopt) drops my pending text and goes back to saved", async () => {
    const a = make();
    a.edit(text("v1"));
    await vi.advanceTimersByTimeAsync(1100);
    server.stored = text("theirs");
    server.revision = 2;
    a.edit(text("mine"));
    await vi.advanceTimersByTimeAsync(1100);
    expect(last().status).toBe("conflict");
    a.adopt(last().server!, text("theirs"));
    const n = server.requests.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(server.requests).toHaveLength(n);
    expect(last().status).toBe("saved");
    expect(a.revision).toBe(2);
  });

  it("a draft discarded in another tab: the save is answered 'gone' and stops", async () => {
    const a = make();
    a.edit(text("v1"));
    await vi.advanceTimersByTimeAsync(1100);
    server.discarded = true;
    a.edit(text("v2"));
    await vi.advanceTimersByTimeAsync(1100);
    expect(last().status).toBe("gone");
    const n = server.requests.length;
    a.edit(text("v3"));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(server.requests).toHaveLength(n);
  });

  it("the server refusing the text (too long) shows it; typing again tries again", async () => {
    let calls = 0;
    const a = make({
      send: async (r) => {
        calls += 1;
        return r.payload.main.length > 5 ? { ok: false, code: "too_long", message: "too long" } : server.handle(r);
      },
    });
    a.edit(text("toolong"));
    await vi.advanceTimersByTimeAsync(1100);
    expect(last()).toMatchObject({ status: "blocked", message: "too long" });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls).toBe(1); // no retry loop on a refusal
    a.edit(text("ok"));
    await vi.advanceTimersByTimeAsync(1100);
    expect(last().status).toBe("saved");
  });

  it("flush(): waits for the request in flight AND the typing queued behind it, and returns the confirmed revision", async () => {
    server.slowMs = 2000;
    const a = make();
    a.edit(text("alpha"));
    await vi.advanceTimersByTimeAsync(1100); // in flight
    a.edit(text("alpha beta")); // typed while saving
    const p = a.flush();
    await vi.advanceTimersByTimeAsync(10_000);
    const r = await p;
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.draft?.revision).toBe(2);
    expect(server.stored?.main).toBe("alpha beta");
  });

  it("flush(): sends right away without waiting for the pause; offline = a plain failure, not a hang", async () => {
    const a = make();
    a.edit(text("now please"));
    const ok = a.flush();
    await vi.advanceTimersByTimeAsync(50);
    expect(await ok).toMatchObject({ ok: true });
    expect(server.requests).toHaveLength(1);

    server.fail.set(2, "down");
    a.edit(text("now please, again"));
    const bad = a.flush();
    await vi.advanceTimersByTimeAsync(50);
    expect(await bad).toMatchObject({ ok: false, reason: "offline" });
  });

  it("flush() on an empty draft resolves with no draft (nothing exists on the server)", async () => {
    const a = make();
    a.edit(text("   "));
    const p = a.flush();
    await vi.advanceTimersByTimeAsync(50);
    expect(await p).toEqual({ ok: true, draft: null });
  });

  it("opened by id: the first save carries the revision the page was drawn from", async () => {
    server.stored = text("loaded");
    server.revision = 4;
    const a = make({ baseRevision: 4 });
    a.edit(text("loaded and edited"));
    await vi.advanceTimersByTimeAsync(1100);
    expect(server.requests[0].baseRevision).toBe(4);
    expect(last().saved?.revision).toBe(5);
  });

  it("a request that THROWS (network error, server action failure) is treated as offline, not as a crash", async () => {
    let n = 0;
    const a = make({ send: async (r) => { n += 1; if (n === 1) throw new Error("fetch failed"); return server.handle(r); } });
    a.edit(text("survive"));
    await vi.advanceTimersByTimeAsync(1100);
    expect(last().status).toBe("offline");
    await vi.advanceTimersByTimeAsync(5000);
    expect(last().status).toBe("saved");
  });
});
