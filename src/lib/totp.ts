// Time-based one-time passwords (RFC 6238 on top of RFC 4226), with node:crypto only: no dependency.
//
// What an authenticator app does, in plain words: both sides share a secret. Every 30 seconds both compute
//   HMAC-SHA1(secret, number of 30-second steps since 1970)  ->  cut 4 bytes out of it  ->  keep the last 6 digits.
// If the two numbers are equal, the person holds the secret. We accept the code of the step before and the step after as well (a phone
// clock that is up to 30 seconds off), and a code is accepted ONCE (the caller stores the step it used; see two-factor.ts).
//
// Secrets and codes are never logged, never returned in an error message; this file has no I/O.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;
/** Steps either side of "now" that are still accepted (1 = the previous and the next 30 seconds). */
export const TOTP_WINDOW = 1;
const SECRET_BYTES = 20; // 160 bits, what RFC 4226 recommends

// ---- base32 (RFC 4648), the form authenticator apps take ------------------------------------------------------------------

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

/** Returns null for anything that is not base32 (spaces, dashes and lower case are tolerated: people copy these by hand). */
export function base32Decode(text: string): Buffer | null {
  const clean = text.replace(/[\s-]/g, "").toUpperCase().replace(/=+$/, "");
  if (clean.length === 0) return null;
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) return null;
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

// ---- the codes --------------------------------------------------------------------------------------------------------------

export function newSecret(): string {
  return base32Encode(randomBytes(SECRET_BYTES));
}

/** HOTP (RFC 4226): the code for one counter value. `digits` is 6 for the app, 8 in some RFC test vectors. */
export function hotp(secret: Buffer, counter: number, digits = TOTP_DIGITS): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac("sha1", secret).update(msg).digest();
  const offset = h[h.length - 1] & 0x0f;
  const bin = ((h[offset] & 0x7f) << 24) | (h[offset + 1] << 16) | (h[offset + 2] << 8) | h[offset + 3];
  return String(bin % 10 ** digits).padStart(digits, "0");
}

export const stepAt = (epochSeconds: number) => Math.floor(epochSeconds / TOTP_PERIOD_SECONDS);

export function totp(secretBase32: string, epochSeconds: number, digits = TOTP_DIGITS): string {
  const secret = base32Decode(secretBase32);
  if (!secret) throw new Error("not a base32 secret");
  return hotp(secret, stepAt(epochSeconds), digits);
}

/** The code the person typed, cleaned up: "123 456" and "123-456" are fine. null when it is not 6 digits. */
export function normalizeCode(typed: string): string | null {
  const c = typed.replace(/[\s-]/g, "");
  return /^\d{6}$/.test(c) ? c : null;
}

/**
 * Checks a typed code. Returns the step it matched, or null. `lastUsedStep` is the step of the last code accepted for this person: a
 * code whose step is not newer than that is refused (a code, once used, is dead, even if it is still inside the time window).
 * All candidates are compared in constant time, and the loop does the same work whether or not something matches.
 */
export function verifyTotp(secretBase32: string, typed: string, epochSeconds: number, lastUsedStep: number | null): number | null {
  const code = normalizeCode(typed);
  const secret = base32Decode(secretBase32);
  if (!code || !secret) return null;
  const now = stepAt(epochSeconds);
  let matched: number | null = null;
  for (let s = now - TOTP_WINDOW; s <= now + TOTP_WINDOW; s++) {
    const expected = Buffer.from(hotp(secret, s));
    const given = Buffer.from(code);
    const equal = expected.length === given.length && timingSafeEqual(expected, given);
    if (equal && (lastUsedStep === null || s > lastUsedStep)) matched = s; // later steps win: the newest match is the one remembered
  }
  return matched;
}

/** The address an authenticator app reads (from a QR code or typed in). The issuer shows in the app next to the account name. */
export function otpauthUri(secretBase32: string, accountName: string, issuer = "Spectravo"): string {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(accountName)}`;
  const q = new URLSearchParams({ secret: secretBase32, issuer, algorithm: "SHA1", digits: String(TOTP_DIGITS), period: String(TOTP_PERIOD_SECONDS) });
  return `otpauth://totp/${label}?${q.toString()}`;
}

// ---- recovery codes ---------------------------------------------------------------------------------------------------------

export const RECOVERY_CODE_COUNT = 10;

/** 80 random bits as xxxx-xxxx-xxxx-xxxx in base32 (no 0/1/8/9, so nothing looks like something else when read aloud or copied by hand). */
export function newRecoveryCode(): string {
  const text = base32Encode(randomBytes(10)); // 10 bytes = 80 bits = 16 characters
  return text.match(/.{4}/g)!.join("-");
}

/** Canonical form for hashing: letters and digits only, upper case. null if it cannot be a recovery code. */
export function normalizeRecoveryCode(typed: string): string | null {
  const c = typed.replace(/[\s-]/g, "").toUpperCase();
  return /^[A-Z2-7]{16}$/.test(c) ? c : null;
}

/** Only this is stored. The code has 80 random bits, so a stolen table cannot be searched. */
export const hashRecoveryCode = (normalized: string) => createHash("sha256").update(`spectravo-recovery\n${normalized}`).digest("hex");
