import { describe, expect, it } from "vitest";
import { encodeTid, isTid, newTid } from "./tid";

// Reference decoding written independently of tid.ts, following https://atproto.com/specs/tid
const ALPHABET = "234567abcdefghijklmnopqrstuvwxyz";
function decode(tid: string): { micros: bigint; clockId: number } {
  let n = BigInt(0);
  for (const ch of tid) n = n * BigInt(32) + BigInt(ALPHABET.indexOf(ch));
  return { micros: n >> BigInt(10), clockId: Number(n & BigInt(1023)) };
}

describe("TID", () => {
  it("is 13 characters and valid", () => {
    for (let i = 0; i < 50; i++) expect(isTid(newTid())).toBe(true);
  });

  it("round-trips the timestamp and clock id", () => {
    const micros = BigInt(1_796_222_000_123) * BigInt(1000) + BigInt(456);
    const tid = encodeTid(micros, BigInt(777));
    expect(decode(tid)).toEqual({ micros, clockId: 777 });
  });

  it("is strictly increasing, even when called many times in the same millisecond", () => {
    const now = Date.now();
    const tids = Array.from({ length: 2000 }, () => newTid(now));
    expect(new Set(tids).size).toBe(2000);
    expect([...tids].sort()).toEqual(tids); // text order == time order
  });

  it("matches the example in the spec (3jzfcijpj2z2a)", () => {
    expect(isTid("3jzfcijpj2z2a")).toBe(true);
    // This TID is from the atproto spec; decoding then encoding must give it back.
    const { micros, clockId } = decode("3jzfcijpj2z2a");
    expect(encodeTid(micros, BigInt(clockId))).toBe("3jzfcijpj2z2a");
  });

  it("rejects things that are not TIDs", () => {
    for (const bad of ["", "abc", "3jzfcijpj2z2", "3jzfcijpj2z2aa", "zjzfcijpj2z2a", "3JZFCIJPJ2Z2A", "3jzfcijpj2z21"]) {
      expect(isTid(bad)).toBe(false);
    }
  });
});
