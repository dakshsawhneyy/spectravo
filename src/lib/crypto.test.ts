import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { decrypt, encrypt } from "./crypto";

// These tests only use throwaway random keys made inside the test.
const newKey = () => randomBytes(32).toString("base64");

const saved = { ...process.env };

beforeEach(() => {
  process.env.ENCRYPTION_KEY = newKey();
  process.env.ENCRYPTION_KEY_VERSION = "1";
});

afterEach(() => {
  // Put the environment back exactly as we found it.
  process.env = { ...saved };
});

describe("encrypt / decrypt", () => {
  it("round-trips a value, including non-ASCII text", () => {
    const secret = "tok_abc123 ✓ ünïcode";
    const { ciphertext, keyVersion } = encrypt(secret);
    expect(keyVersion).toBe(1);
    expect(ciphertext).not.toContain("tok_abc123");
    expect(decrypt(ciphertext, keyVersion)).toBe(secret);
  });

  it("gives a different stored value each time (random IV)", () => {
    const a = encrypt("same input").ciphertext;
    const b = encrypt("same input").ciphertext;
    expect(a).not.toBe(b);
  });

  it("fails with the wrong key", () => {
    const { ciphertext, keyVersion } = encrypt("secret");
    process.env.ENCRYPTION_KEY = newKey(); // a different key, same version number
    expect(() => decrypt(ciphertext, keyVersion)).toThrow(/Could not decrypt/);
  });

  it("fails if the ciphertext was tampered with", () => {
    const { ciphertext, keyVersion } = encrypt("secret");
    const raw = Buffer.from(ciphertext, "base64");
    raw[raw.length - 1] ^= 0x01; // flip one bit of the encrypted data
    expect(() => decrypt(raw.toString("base64"), keyVersion)).toThrow(/Could not decrypt/);
  });

  it("fails if the tamper-check tag was changed", () => {
    const { ciphertext, keyVersion } = encrypt("secret");
    const raw = Buffer.from(ciphertext, "base64");
    raw[12] ^= 0x01; // the tag starts right after the 12-byte IV
    expect(() => decrypt(raw.toString("base64"), keyVersion)).toThrow(/Could not decrypt/);
  });

  it("fails on a value that is too short to be real", () => {
    expect(() => decrypt("AAAA", 1)).toThrow(/too short/);
  });

  it("binds to the context: a value copied to another record does not decrypt", () => {
    const { ciphertext, keyVersion } = encrypt("secret", "connection-1");
    expect(decrypt(ciphertext, keyVersion, "connection-1")).toBe("secret");
    expect(() => decrypt(ciphertext, keyVersion, "connection-2")).toThrow(/Could not decrypt/);
    expect(() => decrypt(ciphertext, keyVersion)).toThrow(/Could not decrypt/);
  });
});

describe("configuration errors are clear", () => {
  it("says how to fix a missing key", () => {
    delete process.env.ENCRYPTION_KEY;
    expect(() => encrypt("x")).toThrow(/ENCRYPTION_KEY is not set.*npm run gen-key/);
    expect(() => decrypt("AAAA", 1)).toThrow(/ENCRYPTION_KEY is not set/);
  });

  it("treats an empty key (docker-compose default) as missing", () => {
    process.env.ENCRYPTION_KEY = "";
    expect(() => encrypt("x")).toThrow(/ENCRYPTION_KEY is not set/);
  });

  it("rejects a key of the wrong length", () => {
    process.env.ENCRYPTION_KEY = randomBytes(16).toString("base64");
    expect(() => encrypt("x")).toThrow(/exactly 32 bytes/);
  });

  it("rejects a bad key version", () => {
    process.env.ENCRYPTION_KEY_VERSION = "banana";
    expect(() => encrypt("x")).toThrow(/ENCRYPTION_KEY_VERSION must be a whole number/);
  });

  it("never puts the key or the secret in an error message", () => {
    const key = process.env.ENCRYPTION_KEY!;
    const { ciphertext } = encrypt("my-super-secret-token");
    process.env.ENCRYPTION_KEY = newKey();
    try {
      decrypt(ciphertext, 1);
      throw new Error("decrypt should have failed");
    } catch (err) {
      const message = (err as Error).message;
      expect(message).not.toContain(key);
      expect(message).not.toContain(process.env.ENCRYPTION_KEY);
      expect(message).not.toContain("my-super-secret-token");
    }
  });
});

describe("key rotation", () => {
  it("old data stays readable after moving to a new key version", () => {
    const oldKey = process.env.ENCRYPTION_KEY!;
    const old = encrypt("old secret"); // written with version 1

    // Rotate: the new key becomes version 2, the old one is kept as V1.
    process.env.ENCRYPTION_KEY = newKey();
    process.env.ENCRYPTION_KEY_VERSION = "2";
    process.env.ENCRYPTION_KEY_V1 = oldKey;

    expect(decrypt(old.ciphertext, old.keyVersion)).toBe("old secret");
    const fresh = encrypt("new secret");
    expect(fresh.keyVersion).toBe(2);
    expect(decrypt(fresh.ciphertext, fresh.keyVersion)).toBe("new secret");
  });

  it("explains what to add when an old key is missing", () => {
    const old = encrypt("old secret");
    process.env.ENCRYPTION_KEY = newKey();
    process.env.ENCRYPTION_KEY_VERSION = "2"; // rotated, but ENCRYPTION_KEY_V1 not provided
    expect(() => decrypt(old.ciphertext, old.keyVersion)).toThrow(
      /key version 1.*ENCRYPTION_KEY_V1 is not set/,
    );
  });
});
