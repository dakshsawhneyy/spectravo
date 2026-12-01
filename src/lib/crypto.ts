// Encrypts secrets (social-account tokens) before they are written to the database.
//
// What it does, in plain words:
//   * AES-256-GCM is a standard, well-reviewed way to lock data with a 32-byte key.
//     "GCM" also adds a tamper check: if even one bit of the stored value changes,
//     or the wrong key is used, decryption FAILS loudly instead of returning garbage.
//   * Every encryption uses a fresh random 12-byte "IV" (a one-time number), so
//     encrypting the same token twice gives different stored values.
//   * The stored text is base64( IV + tamper-check tag + scrambled data ).
//   * `keyVersion` is saved next to it (connections.key_version). It says WHICH
//     key was used, so we can rotate keys later without losing old data:
//       - the current key lives in  ENCRYPTION_KEY  (version = ENCRYPTION_KEY_VERSION)
//       - retired keys stay available as  ENCRYPTION_KEY_V1, ENCRYPTION_KEY_V2, ...
//   * Optional `context` (e.g. the connection id) is mixed into the tamper check, so a
//     token copied from one row into another row will not decrypt.
//
// Rules: this file never logs, prints or returns keys or plaintext in errors.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const KEY_BYTES = 32;
const IV_BYTES = 12; // the size GCM is designed for
const TAG_BYTES = 16;

export type Encrypted = {
  /** Safe to store in a text column. */
  ciphertext: string;
  /** Store this in the key_version column next to the ciphertext. */
  keyVersion: number;
};

// ---- finding the key --------------------------------------------------------

function currentKeyVersion(): number {
  const raw = process.env.ENCRYPTION_KEY_VERSION ?? "1";
  const version = Number(raw);
  if (!Number.isInteger(version) || version < 1) {
    throw new Error(
      `ENCRYPTION_KEY_VERSION must be a whole number of 1 or more (got "${raw}"). Set it in your .env file.`,
    );
  }
  return version;
}

function keyForVersion(version: number): Buffer {
  const isCurrent = version === currentKeyVersion();
  const envName = isCurrent ? "ENCRYPTION_KEY" : `ENCRYPTION_KEY_V${version}`;
  const value = process.env[envName];

  if (!value) {
    throw new Error(
      isCurrent
        ? "ENCRYPTION_KEY is not set, so secrets cannot be encrypted or decrypted. Run `npm run gen-key` and put the result in your .env file."
        : `This data was encrypted with key version ${version}, but ${envName} is not set. Add the old key as ${envName} in your .env file (keep old keys until everything is re-encrypted).`,
    );
  }

  const key = Buffer.from(value, "base64");
  if (key.length !== KEY_BYTES) {
    throw new Error(
      `${envName} must be a base64 string that decodes to exactly ${KEY_BYTES} bytes (got ${key.length}). Run \`npm run gen-key\` to make a valid one.`,
    );
  }
  return key;
}

// ---- encrypt / decrypt ------------------------------------------------------

export function encrypt(plaintext: string, context?: string): Encrypted {
  const keyVersion = currentKeyVersion();
  const key = keyForVersion(keyVersion);
  const iv = randomBytes(IV_BYTES);

  const cipher = createCipheriv(ALGORITHM, key, iv);
  if (context) cipher.setAAD(Buffer.from(context, "utf8"));
  const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();

  return {
    ciphertext: Buffer.concat([iv, tag, data]).toString("base64"),
    keyVersion,
  };
}

export function decrypt(
  ciphertext: string,
  keyVersion: number,
  context?: string,
): string {
  const key = keyForVersion(keyVersion);
  const raw = Buffer.from(ciphertext, "base64");
  if (raw.length < IV_BYTES + TAG_BYTES) {
    throw new Error(
      "The stored secret is too short to be valid. It was probably cut off or was never encrypted by Spectravo.",
    );
  }

  const iv = raw.subarray(0, IV_BYTES);
  const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const data = raw.subarray(IV_BYTES + TAG_BYTES);

  try {
    const decipher = createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(tag);
    if (context) decipher.setAAD(Buffer.from(context, "utf8"));
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch {
    // Node's own message here is vague on purpose ("Unsupported state or unable
    // to authenticate data"). We do not know which of the three causes it was,
    // so we say all three, and the user knows what to check.
    throw new Error(
      `Could not decrypt the stored secret with key version ${keyVersion}. Either the key is not the one used to encrypt it, the data was changed, or it belongs to a different record. If you lost the key, reconnect the account.`,
    );
  }
}
