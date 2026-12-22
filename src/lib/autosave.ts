// The composer's autosave brain (M4 S3 browser rules; work/builder/m4-design.md 1d and "S3 plan notes" N1-N4).
//
// No React and no server code in here: a plain class that gets a `send` function, so the same rules run in the browser and in
// the tests (with a fake server and fake timers). What it promises:
//
//   * ONE request at a time. Typing during a request is coalesced and goes out in the NEXT request.
//   * 1 s after typing stops, and at the latest 5 s after the first unsaved edit (so a long burst still saves).
//   * N2: when an answer is LOST ("unavailable"), the SAME payload (same baseRevision, same text) is sent again first.
//     Newer typing is coalesced only after an answer. Otherwise a save that really landed would be followed by one that
//     claims an older revision, and the user would be told "changed somewhere else" when nothing was.
//   * N3: cancel() (Discard) stops everything: no retry, no late answer is acted on.
//   * N4: a first save (never saw a revision) that is answered with revision > 1 means "this draft already existed":
//     treated as a conflict, never as "saved".
//   * A conflict is NEVER resolved silently: sending stops until the user picks "Load that version" (adopt) or
//     "Keep mine" (keepMine).
import type { PlatformId } from "@/platforms/rules/common";

export type SaveTab = { platform: PlatformId; linked: boolean; included: boolean; body?: string };
export type SavePayload = { main: string; tabs: SaveTab[] };

export type WireTab = {
  id: string;
  platform: PlatformId;
  status: string;
  linked: boolean;
  included: boolean;
  body: string;
  connected: boolean;
  threadPosition: number;
  /** M5a A5: see DraftTab.unsure. Present only when true. */
  unsure?: boolean;
};
export type WireDraft = { postId: string; clientRequestId: string; revision: number; updatedAt: string; main: string; tabs: WireTab[] };

export type SendRequest = { clientRequestId: string; baseRevision: number | null; payload: SavePayload };
export type SendResult =
  | { ok: true; saved: true; unchanged: boolean; draft: WireDraft }
  | { ok: true; saved: false; reason: "empty" }
  | { ok: false; code: "conflict"; message: string; server: WireDraft }
  | { ok: false; code: "invalid" | "too_long" | "not_found" | "unavailable" | "signed_out"; message: string };

export type AutosaveStatus =
  | "idle" // nothing typed yet, nothing to save
  | "dirty" // unsaved edits, waiting for the pause
  | "saving" // a request is on its way
  | "saved"
  | "offline" // the last request got no answer: same payload goes again soon
  | "conflict" // the server has a newer copy made somewhere else
  | "gone" // the draft was discarded somewhere else
  | "blocked" // the server refused this text (too long ...) or the session ended; typing again tries again
  | "cancelled";

export type AutosaveSnapshot = {
  status: AutosaveStatus;
  /** Words for the badge / banner when the status needs them. */
  message: string | null;
  /** Newest copy the server confirmed (null until the first save). */
  saved: WireDraft | null;
  /** The server's copy when status is "conflict". */
  server: WireDraft | null;
  /** When the last save was confirmed (ms since epoch). */
  savedAt: number | null;
};

export type FlushResult =
  | { ok: true; draft: WireDraft | null } // null = there is no text, so nothing exists on the server
  | { ok: false; reason: "offline" | "conflict" | "gone" | "blocked" | "cancelled"; message: string };

export type AutosaveOptions = {
  clientRequestId: string;
  /** Revision of a draft that already exists on the server (opened by id); null for a brand new one. */
  baseRevision: number | null;
  send: (req: SendRequest) => Promise<SendResult>;
  onChange: (s: AutosaveSnapshot) => void;
  quietMs?: number;
  maxWaitMs?: number;
  /** Delays between re-sends of a payload whose answer was lost. The last one repeats. */
  retryMs?: number[];
  /** Counted so a test (or the badge) can see how many requests were really made. */
  now?: () => number;
  /** A draft opened by id: what the server already holds. Pressing Schedule on it, without typing, must schedule THAT draft. */
  initial?: { draft: WireDraft; payload: SavePayload };
};

export const key = (p: SavePayload) => JSON.stringify(p);

export class Autosave {
  private readonly send: AutosaveOptions["send"];
  private readonly onChange: AutosaveOptions["onChange"];
  private readonly quietMs: number;
  private readonly maxWaitMs: number;
  private readonly retryMs: number[];
  private readonly now: () => number;

  readonly clientRequestId: string;
  private baseRevision: number | null;
  private desired: SavePayload | null = null;
  private savedKey: string | null = null;
  private inFlight: SendRequest | null = null;
  /** N2: a request whose answer was lost. It is sent again, unchanged, before anything newer. */
  private retryReq: SendRequest | null = null;
  private retries = 0;
  private lastEditAt = 0;
  private firstDirtyAt: number | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private waiters: Array<(r: FlushResult) => void> = [];
  private snap: AutosaveSnapshot = { status: "idle", message: null, saved: null, server: null, savedAt: null };
  private generation = 0; // bumped by cancel() so an answer that arrives later is ignored

  constructor(o: AutosaveOptions) {
    this.send = o.send;
    this.onChange = o.onChange;
    this.quietMs = o.quietMs ?? 1000;
    this.maxWaitMs = o.maxWaitMs ?? 5000;
    this.retryMs = o.retryMs ?? [1500, 3000, 6000, 12_000];
    this.now = o.now ?? (() => Date.now());
    this.clientRequestId = o.clientRequestId;
    this.baseRevision = o.baseRevision;
    if (o.initial) {
      this.desired = o.initial.payload;
      this.savedKey = key(o.initial.payload);
      this.snap = { status: "saved", message: null, saved: o.initial.draft, server: null, savedAt: null };
    }
  }

  // ---- reading ---------------------------------------------------------------------------------------------------
  get snapshot(): AutosaveSnapshot {
    return this.snap;
  }
  get revision(): number | null {
    return this.baseRevision;
  }
  /** Are there edits the server has not confirmed (typed, in flight, or waiting to be re-sent)? */
  get hasUnsaved(): boolean {
    return this.inFlight !== null || this.retryReq !== null || (this.desired !== null && key(this.desired) !== this.savedKey);
  }

  // ---- input -----------------------------------------------------------------------------------------------------
  /** The whole draft as it is on screen now. Call on every change; it is cheap. */
  edit(payload: SavePayload): void {
    if (this.snap.status === "cancelled") return;
    const changed = this.desired === null || key(payload) !== key(this.desired);
    this.desired = payload;
    if (!changed) return;
    const st = this.snap.status;
    if (st === "blocked") this.set({ status: "dirty", message: null }); // typing again tries again
    if (st === "conflict" || st === "gone") return; // nothing is sent until the user decides
    if (key(payload) === this.savedKey && !this.inFlight && !this.retryReq) {
      // typed back to exactly what the server has
      this.clearTimer();
      this.firstDirtyAt = null;
      if (this.snap.saved) this.set({ status: "saved", message: null });
      return;
    }
    this.lastEditAt = this.now();
    if (this.firstDirtyAt === null) this.firstDirtyAt = this.lastEditAt;
    if (!this.inFlight && !this.retryReq && this.snap.status !== "dirty") this.set({ status: "dirty", message: null });
    if (this.retryReq) return; // N2: the lost request goes first; its timer is already running
    this.schedule();
  }

  /** Make the draft match the server's copy (after "Load that version", Same everywhere, ...). Drops pending edits. */
  adopt(draft: WireDraft, payload: SavePayload): void {
    this.clearTimer();
    this.baseRevision = draft.revision;
    this.desired = payload;
    this.savedKey = key(payload);
    this.retryReq = null;
    this.retries = 0;
    this.firstDirtyAt = null;
    this.set({ status: "saved", message: null, saved: draft, server: null, savedAt: this.now() });
  }

  /** "Keep mine" after a conflict: send my text on top of the server's revision. An explicit choice, never automatic. */
  keepMine(): void {
    const server = this.snap.server;
    if (this.snap.status !== "conflict" || !server) return;
    this.baseRevision = server.revision;
    this.retryReq = null;
    this.savedKey = null; // my text is not what the server has
    this.set({ status: "dirty", message: null, server: null, saved: server });
    this.firstDirtyAt = this.now();
    this.schedule(0);
  }

  /** Discard: stop everything. Nothing is retried and no late answer changes anything (N3). */
  cancel(): void {
    this.generation += 1;
    this.clearTimer();
    this.inFlight = null;
    this.retryReq = null;
    this.desired = null;
    this.set({ status: "cancelled", message: null });
    this.settle({ ok: false, reason: "cancelled", message: "The draft was discarded." });
  }

  /**
   * Save everything now and wait. Resolves with the revision the server confirmed (Ctrl+Enter / Schedule schedule exactly
   * this one), or says why it could not. Does not wait for the slow retry timer: it tries once more right away.
   */
  flush(): Promise<FlushResult> {
    const st = this.snap.status;
    if (st === "cancelled") return Promise.resolve({ ok: false, reason: "cancelled", message: "The draft was discarded." });
    if (st === "conflict") return Promise.resolve({ ok: false, reason: "conflict", message: this.snap.message ?? "This draft was changed somewhere else." });
    if (st === "gone") return Promise.resolve({ ok: false, reason: "gone", message: this.snap.message ?? "This draft no longer exists." });
    return new Promise((resolve) => {
      this.waiters.push(resolve);
      this.clearTimer();
      void this.pump(true);
    });
  }

  // ---- internals -------------------------------------------------------------------------------------------------
  private set(patch: Partial<AutosaveSnapshot>): void {
    this.snap = { ...this.snap, ...patch };
    this.onChange(this.snap);
  }
  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
  private schedule(forceDelay?: number): void {
    this.clearTimer();
    const now = this.now();
    const quietAt = this.lastEditAt + this.quietMs;
    const capAt = (this.firstDirtyAt ?? now) + this.maxWaitMs;
    const delay = forceDelay ?? Math.max(0, Math.min(quietAt, capAt) - now);
    const gen = this.generation;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (gen === this.generation) void this.pump(false);
    }, delay);
  }
  private settle(r: FlushResult): void {
    const w = this.waiters;
    this.waiters = [];
    for (const f of w) f(r);
  }

  private async pump(fromFlush: boolean): Promise<void> {
    const st = this.snap.status;
    if (this.inFlight || st === "cancelled" || st === "conflict" || st === "gone") return;
    let req: SendRequest;
    if (this.retryReq) {
      req = this.retryReq; // N2: the same payload, the same baseRevision
    } else if (this.desired && key(this.desired) !== this.savedKey) {
      req = { clientRequestId: this.clientRequestId, baseRevision: this.baseRevision, payload: this.desired };
    } else {
      // Nothing to send. A flush on a draft with no text resolves with whatever the server already holds.
      this.firstDirtyAt = null;
      this.settle({ ok: true, draft: this.snap.saved });
      if (this.snap.status === "dirty") this.set({ status: this.snap.saved ? "saved" : "idle", message: null });
      return;
    }
    const gen = this.generation;
    this.inFlight = req;
    this.set({ status: "saving", message: null });
    let result: SendResult;
    try {
      result = await this.send(req);
    } catch {
      result = { ok: false, code: "unavailable", message: "Not saved. Spectravo could not reach the server." };
    }
    if (gen !== this.generation) return; // N3: discarded meanwhile, ignore the answer
    this.inFlight = null;

    if (result.ok && result.saved) {
      const first = req.baseRevision === null;
      this.retryReq = null;
      this.retries = 0;
      if (first && result.draft.revision > 1) {
        // N4: "first save" came back as an older draft: another tab used this id. Never show it as saved.
        this.set({ status: "conflict", message: "This draft already exists from another tab.", server: result.draft, saved: null });
        this.settle({ ok: false, reason: "conflict", message: "This draft already exists from another tab." });
        return;
      }
      this.baseRevision = result.draft.revision;
      this.savedKey = key(req.payload);
      this.set({ status: "saved", message: null, saved: result.draft, savedAt: this.now() });
    } else if (result.ok) {
      // empty: no row exists, nothing to wait for. (Remember it so identical text is not sent again.)
      this.retryReq = null;
      this.savedKey = key(req.payload);
      this.set({ status: "idle", message: null });
    } else if (result.code === "unavailable") {
      this.retryReq = req;
      this.set({ status: "offline", message: result.message });
      this.armRetry();
      this.settle({ ok: false, reason: "offline", message: result.message });
      return;
    } else if (result.code === "conflict") {
      this.retryReq = null;
      this.set({ status: "conflict", message: result.message, server: result.server });
      this.settle({ ok: false, reason: "conflict", message: result.message });
      return;
    } else if (result.code === "not_found") {
      this.retryReq = null;
      this.set({ status: "gone", message: result.message });
      this.settle({ ok: false, reason: "gone", message: result.message });
      return;
    } else {
      // invalid / too_long / signed_out: the server will not take this text as it is
      this.retryReq = null;
      this.set({ status: "blocked", message: result.message });
      this.settle({ ok: false, reason: "blocked", message: result.message });
      return;
    }

    // Saved. Anything typed while the request was out goes in the next one (coalesced).
    if (this.desired && key(this.desired) !== this.savedKey) {
      this.set({ status: "dirty", message: null });
      if (fromFlush || this.waiters.length > 0) await this.pump(true);
      else this.schedule();
      return;
    }
    this.firstDirtyAt = null;
    this.settle({ ok: true, draft: this.snap.saved });
  }

  private armRetry(): void {
    this.clearTimer();
    const delay = this.retryMs[Math.min(this.retries, this.retryMs.length - 1)];
    this.retries += 1;
    const gen = this.generation;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (gen === this.generation) void this.pump(false);
    }, delay);
  }
}
