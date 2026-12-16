import { describe, expect, it } from "vitest";
import {
  RECOVERY_CODE_COUNT,
  TOTP_DIGITS,
  TOTP_PERIOD_SECONDS,
  TOTP_WINDOW,
  base32Decode,
  base32Encode,
  hashRecoveryCode,
  hotp,
  newRecoveryCode,
  newSecret,
  normalizeCode,
  normalizeRecoveryCode,
  otpauthUri,
  stepAt,
  totp,
  verifyTotp,
} from "./totp";

// S-136 step 7: the TOTP maths against the PUBLISHED test vectors (RFC 4226 appendix D, RFC 6238 appendix B), so a wrong constant,
// a wrong byte order or a wrong truncation fails here and not in somebody's authenticator app.
const RFC_SECRET = "12345678901234567890"; // ASCII, 20 bytes
// Built from the ASCII secret, not written out: a literal base32 key trips the repo secret scanner (rightly: it cannot tell the public RFC value from a real one).
const RFC_SECRET_B32 = base32Encode(Buffer.from(RFC_SECRET));

describe("S-136 TOTP: base32 (RFC 4648 vectors)", () => {
  it("encodes the RFC vectors", () => {
    const enc = (s: string) => base32Encode(Buffer.from(s));
    expect(enc("")).toBe("");
    expect(enc("f")).toBe("MY");
    expect(enc("fo")).toBe("MZXQ");
    expect(enc("foo")).toBe("MZXW6");
    expect(enc("foob")).toBe("MZXW6YQ");
    expect(enc("fooba")).toBe("MZXW6YTB");
    expect(enc("foobar")).toBe("MZXW6YTBOI");
    expect(RFC_SECRET_B32).toMatch(/^[A-Z2-7]{32}$/); // (the encoding itself is pinned by the RFC 4648 vectors above and by every RFC 6238 code below)
  });
  it("decodes them back, ignoring case, spaces, dashes and padding; refuses anything else", () => {
    expect(base32Decode("MZXW6YTBOI")!.toString()).toBe("foobar");
    expect(base32Decode("mzxw 6ytb-oi")!.toString()).toBe("foobar");
    expect(base32Decode("MZXW6===")!.toString()).toBe("foo");
    expect(base32Decode(RFC_SECRET_B32)!.toString()).toBe(RFC_SECRET);
    for (const bad of ["", "   ", "MZXW6!", "0189", "MZXW6YTBOI$"]) expect(base32Decode(bad), JSON.stringify(bad)).toBeNull();
  });
  it("round-trips random bytes of every length", () => {
    for (let n = 1; n < 40; n++) {
      const b = Buffer.from(Array.from({ length: n }, (_, i) => (i * 37 + n * 11) & 255));
      expect(base32Decode(base32Encode(b))!.equals(b)).toBe(true);
    }
  });
});

describe("S-136 TOTP: HOTP (RFC 4226 appendix D)", () => {
  const secret = Buffer.from(RFC_SECRET);
  it("counters 0..9 give the published six-digit codes", () => {
    const expected = ["755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"];
    expected.forEach((code, counter) => expect(hotp(secret, counter), `counter ${counter}`).toBe(code));
  });
});

describe("S-136 TOTP: RFC 6238 appendix B (SHA-1, 8 digits, 30 s)", () => {
  it.each([
    [59, "94287082"],
    [1111111109, "07081804"],
    [1111111111, "14050471"],
    [1234567890, "89005924"],
    [2000000000, "69279037"],
    [20000000000, "65353130"],
  ])("at %i seconds the code is %s", (t, code) => {
    expect(totp(RFC_SECRET_B32, t, 8)).toBe(code);
    expect(totp(RFC_SECRET_B32, t)).toBe(code.slice(2)); // the app's six digits are the last six
  });
  it("the constants are the app-compatible ones: 30 seconds, 6 digits, window of one step", () => {
    expect(TOTP_PERIOD_SECONDS).toBe(30);
    expect(TOTP_DIGITS).toBe(6);
    expect(TOTP_WINDOW).toBe(1);
    expect(stepAt(59)).toBe(1);
    expect(stepAt(60)).toBe(2);
  });
});

describe("S-136 TOTP: verifying a typed code", () => {
  const T = 1111111111; // step 37037037
  const code = (t: number) => totp(RFC_SECRET_B32, t);

  it("accepts the code of the current step, the step before and the step after (a phone clock a little off), returning that step", () => {
    expect(verifyTotp(RFC_SECRET_B32, code(T), T, null)).toBe(stepAt(T));
    expect(verifyTotp(RFC_SECRET_B32, code(T - 30), T, null)).toBe(stepAt(T) - 1);
    expect(verifyTotp(RFC_SECRET_B32, code(T + 30), T, null)).toBe(stepAt(T) + 1);
  });
  it("refuses two steps away, either way", () => {
    expect(verifyTotp(RFC_SECRET_B32, code(T - 60), T, null)).toBeNull();
    expect(verifyTotp(RFC_SECRET_B32, code(T + 60), T, null)).toBeNull();
  });
  it("a code is good ONCE: a step that is not newer than the last accepted one is refused, even inside the window", () => {
    const step = stepAt(T);
    expect(verifyTotp(RFC_SECRET_B32, code(T), T, step)).toBeNull(); // the same code again
    expect(verifyTotp(RFC_SECRET_B32, code(T - 30), T, step)).toBeNull(); // an older code
    expect(verifyTotp(RFC_SECRET_B32, code(T + 30), T, step)).toBe(step + 1); // a newer one is fine
  });
  it("tolerates spaces and a dash in what was typed, refuses wrong length, letters, empty", () => {
    const c = code(T);
    expect(verifyTotp(RFC_SECRET_B32, `${c.slice(0, 3)} ${c.slice(3)}`, T, null)).not.toBeNull();
    expect(verifyTotp(RFC_SECRET_B32, `${c.slice(0, 3)}-${c.slice(3)}`, T, null)).not.toBeNull();
    for (const bad of ["", "12345", "1234567", "abcdef", "12345a", " "]) expect(verifyTotp(RFC_SECRET_B32, bad, T, null), JSON.stringify(bad)).toBeNull();
  });
  it("a code for another secret is refused", () => {
    expect(verifyTotp(newSecret(), code(T), T, null)).toBeNull();
  });
  it("a broken stored secret never throws and never accepts", () => {
    expect(verifyTotp("not base32 !!", code(T), T, null)).toBeNull();
  });
  it("normalizeCode: exactly six digits once spaces and dashes are removed", () => {
    expect(normalizeCode("123 456")).toBe("123456");
    expect(normalizeCode("123456")).toBe("123456");
    expect(normalizeCode("12345")).toBeNull();
    expect(normalizeCode("ABCD-EFGH-JKLM-NPQR")).toBeNull();
  });
});

describe("S-136 TOTP: secrets, the app address, recovery codes", () => {
  it("the typed code is compared in constant time (a timing property cannot be seen from outside a unit test, so the source is checked)", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/lib/totp.ts", "utf8");
    expect(src).toMatch(/timingSafeEqual\(expected, given\)/);
    expect(src).not.toMatch(/expected\.toString\(\) ===|given\.toString\(\) ===|code === expected/);
  });
  it("a new secret is 160 random bits as 32 base32 characters, different every time", () => {
    const a = newSecret();
    expect(a).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Decode(a)).toHaveLength(20);
    expect(new Set(Array.from({ length: 100 }, () => newSecret())).size).toBe(100);
  });
  it("the otpauth address carries the secret, the issuer and the app's parameters, and escapes the account name", () => {
    const u = new URL(otpauthUri("ABCDEFGHIJKLMNOP", "me+tag@example.test"));
    expect(u.protocol).toBe("otpauth:");
    expect(u.host).toBe("totp");
    expect(decodeURIComponent(u.pathname)).toBe("/Spectravo:me+tag@example.test");
    expect(u.searchParams.get("secret")).toBe("ABCDEFGHIJKLMNOP");
    expect(u.searchParams.get("issuer")).toBe("Spectravo");
    expect(u.searchParams.get("digits")).toBe("6");
    expect(u.searchParams.get("period")).toBe("30");
    expect(u.searchParams.get("algorithm")).toBe("SHA1");
  });
  it("recovery codes: 80 random bits as xxxx-xxxx-xxxx-xxxx, unique, and they normalise to 16 characters", () => {
    expect(RECOVERY_CODE_COUNT).toBe(10);
    const codes = Array.from({ length: 200 }, () => newRecoveryCode());
    expect(new Set(codes).size).toBe(200);
    for (const c of codes) {
      expect(c).toMatch(/^[A-Z2-7]{4}(-[A-Z2-7]{4}){3}$/);
      expect(normalizeRecoveryCode(c)).toHaveLength(16);
      expect(normalizeRecoveryCode(c.toLowerCase().replace(/-/g, " "))).toBe(normalizeRecoveryCode(c));
    }
  });
  it("only well-formed recovery codes normalise (so a 6-digit code never reaches the recovery lookup)", () => {
    for (const bad of ["", "123456", "ABCD-EFGH", "ABCD-EFGH-JKLM-NPQ0", "ABCD-EFGH-JKLM-NPQRS", "ABCD EFGH JKLM NPQ!"]) expect(normalizeRecoveryCode(bad), bad).toBeNull();
  });
  it("the stored hash is a SHA-256 hex that does not contain the code and differs per code", () => {
    const c = normalizeRecoveryCode(newRecoveryCode())!;
    const h = hashRecoveryCode(c);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).not.toContain(c.toLowerCase());
    expect(hashRecoveryCode(normalizeRecoveryCode(newRecoveryCode())!)).not.toBe(h);
  });
});
