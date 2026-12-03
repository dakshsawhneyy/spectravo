import { describe, expect, it } from "vitest";
import { isTransientDbError, withDbRetry } from "./db-retry";

const instant = async () => {};

describe("isTransientDbError", () => {
  it("Postgres restarting / connection problems are transient", () => {
    for (const e of [
      Object.assign(new Error("terminating connection due to administrator command"), { code: "57P01" }),
      Object.assign(new Error("the database system is starting up"), { code: "57P03" }),
      Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5432"), { code: "ECONNREFUSED" }),
      new Error("Connection terminated unexpectedly"),
      new Error("timeout exceeded when trying to connect"),
      Object.assign(new Error("x"), { code: "08006" }),
    ]) {
      expect(isTransientDbError(e)).toBe(true);
    }
  });
  it("a constraint violation or a bug is NOT transient (retrying cannot fix it)", () => {
    expect(isTransientDbError(Object.assign(new Error("duplicate key"), { code: "23505" }))).toBe(false);
    expect(isTransientDbError(new TypeError("x is undefined"))).toBe(false);
    expect(isTransientDbError(null)).toBe(false);
  });
});

describe("withDbRetry", () => {
  it("returns the value, and retries a transient failure until it works", async () => {
    let calls = 0;
    const r = await withDbRetry(
      async () => {
        calls += 1;
        if (calls < 3) throw new Error("Connection terminated unexpectedly");
        return "ok";
      },
      { sleep: instant },
    );
    expect(r).toBe("ok");
    expect(calls).toBe(3);
  });
  it("gives up after `tries` and rethrows the last error", async () => {
    let calls = 0;
    await expect(
      withDbRetry(
        async () => {
          calls += 1;
          throw new Error("Connection terminated unexpectedly");
        },
        { tries: 4, sleep: instant },
      ),
    ).rejects.toThrow("Connection terminated");
    expect(calls).toBe(4);
  });
  it("does not retry a non-transient error", async () => {
    let calls = 0;
    await expect(
      withDbRetry(async () => {
        calls += 1;
        throw Object.assign(new Error("duplicate key"), { code: "23505" });
      }, { sleep: instant }),
    ).rejects.toThrow("duplicate key");
    expect(calls).toBe(1);
  });
  it("waits longer each time (0.5 s, 1 s, 2 s...)", async () => {
    const waits: number[] = [];
    await withDbRetry(
      async () => {
        if (waits.length < 3) throw new Error("Connection terminated unexpectedly");
      },
      { sleep: async (ms) => void waits.push(ms) },
    );
    expect(waits).toEqual([500, 1000, 2000]);
  });
});
