import { describe, expect, it } from "vitest";
import { assertNoSecrets, captureOutput } from "./no-secrets";

describe("64 harness: captureOutput + assertNoSecrets", () => {
  it("catches a secret written with console.log, console.error and process.stdout.write", () => {
    const secret = `harness-${Math.random().toString(36).slice(2)}-value`;
    const cap = captureOutput();
    try {
      console.log("hello");
      console.error(new Error(`failed with ${secret}`));
      process.stdout.write(`raw ${secret}\n`);
    } finally {
      cap.restore();
    }
    expect(cap.text()).toContain("hello");
    let message = "";
    try {
      assertNoSecrets(cap.text(), { "client secret": secret }, "the flow output");
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toBe("the flow output contains the secret value(s): client secret");
    expect(message.includes(secret)).toBe(false);
  });

  it("passes when nothing leaked, and restores console afterwards", () => {
    const before = console.log;
    const cap = captureOutput();
    try {
      console.log("all fine");
    } finally {
      cap.restore();
    }
    expect(console.log).toBe(before);
    expect(() => assertNoSecrets(cap.text(), { a: "not-in-there-at-all" })).not.toThrow();
  });
});
