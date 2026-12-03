// TID = "timestamp identifier", the record key format Bluesky uses for posts
// (https://atproto.com/specs/tid). 13 characters, sortable by time.
//
// Why we need one: for Bluesky we choose the post's key OURSELVES, before calling
// the platform, and save it on the attempt row. If the call then times out, we can
// ask Bluesky "does a post with this exact key exist?" and get a yes/no answer,
// instead of guessing from the text and the time (review finding A7).
//
// Layout (64 bits, written as 13 base32-sortable characters, 5 bits each):
//   1 bit  : always 0
//   53 bits: microseconds since 1970
//   10 bits: "clock id" (random per process, tells two writers apart)

const ALPHABET = "234567abcdefghijklmnopqrstuvwxyz";
// (BigInt(...) calls instead of 123n literals: tsconfig targets ES2017.)
const ZERO = BigInt(0);
const ONE = BigInt(1);
const FIVE = BigInt(5);
const TEN = BigInt(10);
const THOUSAND = BigInt(1000);
const MASK_5 = BigInt(31);
const MASK_10 = BigInt(1023);

const CLOCK_ID = BigInt(Math.floor(Math.random() * 1024));

let lastMicros = ZERO;

/** A new TID. Strictly increasing within this process, even in the same microsecond. */
export function newTid(nowMs: number = Date.now()): string {
  let micros = BigInt(nowMs) * THOUSAND;
  if (micros <= lastMicros) micros = lastMicros + ONE;
  lastMicros = micros;
  return encodeTid(micros, CLOCK_ID);
}

export function encodeTid(micros: bigint, clockId: bigint): string {
  let n = (micros << TEN) | (clockId & MASK_10);
  let out = "";
  for (let i = 0; i < 13; i++) {
    out = ALPHABET[Number(n & MASK_5)] + out;
    n >>= FIVE;
  }
  return out;
}

/** Is this a syntactically valid TID? (13 chars, first one in 234567abcdefghij.) */
export function isTid(s: string): boolean {
  return /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/.test(s);
}
