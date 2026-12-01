// Prints a fresh random encryption key (32 random bytes, base64).
//   npm run gen-key
// Paste the ENCRYPTION_KEY= line into your .env file. See src/lib/crypto.ts.
import { randomBytes } from "node:crypto";

const key = randomBytes(32).toString("base64");

// The key goes to stdout (so `npm run gen-key --silent >> .env` works);
// the human advice goes to stderr so it never ends up in a file.
console.log(`ENCRYPTION_KEY=${key}`);
console.error(
  "\nAdd the line above to your .env file. Back it up somewhere safe:\n" +
    "if you lose it, saved account tokens cannot be decrypted (you would reconnect the accounts).\n" +
    "Never commit it or paste it into chat, issues or logs.",
);
