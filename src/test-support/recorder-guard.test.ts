import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RecorderGuardError, defaultIdentityPath, guardFixture, loadIdentityValues, writeFixture } from "./recorder-guard";
import { FAKE } from "./scrub";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "recorder-guard-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const digits = (n: number) => Array.from(randomBytes(n), (b) => b % 10).join("").replace(/^0/, "7");
const cleanFixture = JSON.stringify({ data: { id: FAKE.numericIds[0], text: FAKE.text }, status: 200 });

describe("62d recorder guard", () => {
  it("the default identity file is outside the repository (in the home folder)", () => {
    const repo = path.resolve(__dirname, "..", "..");
    expect(path.relative(repo, defaultIdentityPath()).startsWith("..")).toBe(true);
  });

  it("FAIL CLOSED: a missing identity file refuses to write anything", () => {
    const target = path.join(dir, "fixture.json");
    expect(() => writeFixture(target, cleanFixture, path.join(dir, "no-such-identity.json"))).toThrow(RecorderGuardError);
    expect(existsSync(target)).toBe(false);
  });

  it("FAIL CLOSED: an empty file, invalid JSON, `{}` and a file of only tiny values all refuse", () => {
    const target = path.join(dir, "fixture.json");
    for (const [name, content] of [
      ["empty", ""],
      ["blank", "  \n"],
      ["not json", "{oops"],
      ["empty object", "{}"],
      ["only short values", JSON.stringify({ lang: "en", n: 1 })],
    ] as const) {
      const id = path.join(dir, `id-${name.replace(/\W/g, "")}.json`);
      writeFileSync(id, content);
      expect(() => writeFixture(target, cleanFixture, id), name).toThrow(RecorderGuardError);
    }
    expect(existsSync(target)).toBe(false);
  });

  it("refuses a fixture that contains any value from the identity file, and never says which value", () => {
    const realId = digits(19);
    const realHandle = `real${digits(4)}person`;
    const id = path.join(dir, "identity.json");
    writeFileSync(id, JSON.stringify({ x: { id: realId, handle: realHandle }, linkedin: { sub: "AbCdEf123456" } }));
    const target = path.join(dir, "fixture.json");

    for (const leaked of [realId, realHandle, realHandle.toUpperCase(), "AbCdEf123456"]) {
      const text = JSON.stringify({ data: { note: `contains ${leaked} somewhere` } });
      let message = "";
      try {
        writeFixture(target, text, id);
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message, leaked).toMatch(/identity file/);
      expect(message.includes(leaked)).toBe(false);
    }
    expect(existsSync(target)).toBe(false);
  });

  it("refuses a fixture that is not scrubbed even if no identity value is in it", () => {
    const id = path.join(dir, "identity.json");
    writeFileSync(id, JSON.stringify({ handle: "somebody_else_entirely" }));
    const unscrubbed = JSON.stringify({ data: { id: digits(19) } });
    expect(() => guardFixture(unscrubbed, id)).toThrow(/not scrubbed/);
    expect(() => guardFixture("not json at all", id)).toThrow(/not valid JSON/);
  });

  it("writes a clean fixture when the identity file is present and nothing matches", () => {
    const id = path.join(dir, "identity.json");
    writeFileSync(id, JSON.stringify({ handle: "somebody_else_entirely", id: digits(19) }));
    const target = path.join(dir, "out", "fixture.json");
    writeFixture(target, cleanFixture, id);
    expect(JSON.parse(readFileSync(target, "utf8"))).toEqual(JSON.parse(cleanFixture));
  });

  it("loadIdentityValues reports where a value came from, never the value", () => {
    const id = path.join(dir, "identity.json");
    writeFileSync(id, JSON.stringify({ x: { handle: "somebody_else_entirely" } }));
    const values = loadIdentityValues(id);
    expect(values[0].at).toBe("x.handle");
  });
});
