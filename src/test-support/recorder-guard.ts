// The recorder guard (test 62d). A recorded fixture is only written after it has been checked against the LOCAL identity file.
//
// The identity file lives OUTSIDE the repository (default ~/.spectravo-m5/identity.json). It holds the real values of the
// developer's own test accounts (numeric ids, handle, name, email ...). The repo cannot hold a "deny list" of real ids,
// because that list would itself be the leak; so the check happens on the developer's machine, against a file only they have.
//
// Fail closed: no file, an empty file, an unreadable file or a file with nothing to compare = NO fixture is written.
// Error messages name the problem and the JSON path in the identity file, never a value.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { assertScrubbed } from "./scrub";

export class RecorderGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RecorderGuardError";
  }
}

export function defaultIdentityPath(): string {
  return path.join(homedir(), ".spectravo-m5", "identity.json");
}

/** Every scalar in the identity file that is long enough to be meaningful, with where it came from. */
function collectIdentityValues(value: unknown, trail: string[] = []): { at: string; value: string }[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => collectIdentityValues(v, [...trail, String(i)]));
  if (value !== null && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => collectIdentityValues(v, [...trail, k]));
  }
  if (typeof value === "string" || typeof value === "number") {
    const text = String(value).trim();
    // Values shorter than 4 characters ("1", "en") would match everything and protect nothing.
    if (text.length >= 4) return [{ at: trail.join(".") || "(root)", value: text }];
  }
  return [];
}

/** Load the values to guard against. Throws RecorderGuardError when the file is missing, empty or unusable. */
export function loadIdentityValues(identityPath: string = defaultIdentityPath()): { at: string; value: string }[] {
  let raw: string;
  try {
    raw = readFileSync(identityPath, "utf8");
  } catch {
    throw new RecorderGuardError(`identity file not found or unreadable (${path.basename(identityPath)}): refusing to write a fixture (fail closed)`);
  }
  if (raw.trim() === "") throw new RecorderGuardError("identity file is empty: refusing to write a fixture (fail closed)");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new RecorderGuardError("identity file is not valid JSON: refusing to write a fixture (fail closed)");
  }
  const values = collectIdentityValues(parsed);
  if (values.length === 0) throw new RecorderGuardError("identity file holds no value of 4+ characters to guard against: refusing to write a fixture (fail closed)");
  return values;
}

/**
 * Check fixture text before it is written. Throws if:
 *   - the identity file is missing/empty/unusable (fail closed), or
 *   - the fixture contains any value from the identity file (compared case-insensitively), or
 *   - the fixture is JSON that does not pass assertScrubbed.
 */
export function guardFixture(fixtureText: string, identityPath: string = defaultIdentityPath(), label = "fixture"): void {
  const identity = loadIdentityValues(identityPath);
  const haystack = fixtureText.toLowerCase();
  const hits = identity.filter((v) => haystack.includes(v.value.toLowerCase())).map((v) => v.at);
  if (hits.length > 0) {
    throw new RecorderGuardError(`${label} contains a value from your identity file (${[...new Set(hits)].join(", ")}): refusing to write it`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fixtureText);
  } catch {
    throw new RecorderGuardError(`${label} is not valid JSON: refusing to write it`);
  }
  assertScrubbed(parsed, label);
}

/** The only way the recorder writes a fixture: guard first, write second. */
export function writeFixture(filePath: string, fixtureText: string, identityPath: string = defaultIdentityPath()): void {
  guardFixture(fixtureText, identityPath, path.basename(filePath));
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, fixtureText.endsWith("\n") ? fixtureText : `${fixtureText}\n`);
}
