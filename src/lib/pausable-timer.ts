// A timer that can be paused and resumed (S-128 F9: the Undo message must wait while the person is pointing at it or has the cursor in it).
// `done` runs once, after `ms` of RUNNING time. pause() stops the clock; resume() restarts it with what was left, but never less than
// `minRest` (a message that was about to go must not vanish the moment the mouse leaves).

export type PausableTimer = { pause(): void; resume(): void; cancel(): void; readonly state: "running" | "paused" | "done" | "cancelled" };

export function pausableTimer(ms: number, done: () => void, minRest = 0): PausableTimer {
  let left = ms;
  let started = Date.now();
  let handle: ReturnType<typeof setTimeout> | null = null;
  let state: PausableTimer["state"] = "running";
  const run = () => {
    started = Date.now();
    handle = setTimeout(() => {
      state = "done";
      handle = null;
      done();
    }, left);
  };
  run();
  return {
    pause() {
      if (state !== "running") return;
      if (handle) clearTimeout(handle);
      handle = null;
      left = Math.max(0, left - (Date.now() - started));
      state = "paused";
    },
    resume() {
      if (state !== "paused") return;
      left = Math.max(left, minRest);
      state = "running";
      run();
    },
    cancel() {
      if (handle) clearTimeout(handle);
      handle = null;
      if (state === "running" || state === "paused") state = "cancelled";
    },
    get state() {
      return state;
    },
  };
}

/**
 * The clocks of the messages on screen, one per message, each stopped while ANYTHING holds it (the mouse is on it, or the cursor is in
 * it) and continued when nothing does. Plain code, no React, so a test can hold and release a message and watch its clock.
 */
export type HoldReason = "hover" | "focus";
export class HeldTimers {
  private items = new Map<number, { timer: PausableTimer; holds: Set<HoldReason> }>();
  add(id: number, timer: PausableTimer): void {
    this.items.set(id, { timer, holds: new Set() });
  }
  hold(id: number, why: HoldReason): void {
    const it = this.items.get(id);
    if (!it) return;
    it.holds.add(why);
    it.timer.pause();
  }
  release(id: number, why: HoldReason): void {
    const it = this.items.get(id);
    if (!it) return;
    it.holds.delete(why);
    if (it.holds.size === 0) it.timer.resume();
  }
  /** the message is gone: stop its clock for good */
  drop(id: number): void {
    this.items.get(id)?.timer.cancel();
    this.items.delete(id);
  }
  dropAll(): void {
    for (const id of [...this.items.keys()]) this.drop(id);
  }
}
