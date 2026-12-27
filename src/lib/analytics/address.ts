// The address rules of a post, one place (S-299; design 2.1a and 5.2). PURE: no fetch, no provider import, so the Analytics page can say "no link to read" about a
// post without reaching a provider (a page never calls a platform, design test 8 and 17). The Bluesky reader (src/providers/atproto-metrics.ts) re-exports the
// Bluesky half; the rules are exactly the ones it had.

const DID_PLC = /^did:plc:[a-z2-7]{24}$/;
const DID_WEB = /^did:web:[A-Za-z0-9.-]+$/;
const RKEY = /^[A-Za-z0-9._:~-]{1,512}$/;
const POST_PREFIX = "at://";
const POST_COLLECTION = "/app.bsky.feed.post/";

export function isDid(s: string): boolean {
  return DID_PLC.test(s) || DID_WEB.test(s);
}

/**
 * A post address is readable only if it is exactly `at://<DID>/app.bsky.feed.post/<RKEY>`: the DID is well formed AND is the connection's own,
 * the record key follows the atproto record-key rules (1 to 512 characters of A-Z a-z 0-9 . - _ : ~, not "." or ".."), and there is no query, no
 * fragment, no handle form and no other collection. A post that fails it is "no link to read": counted, never sent, never retried.
 */
export function strictPostUri(uri: string, connectionDid: string): boolean {
  if (typeof uri !== "string" || !isDid(connectionDid) || !uri.startsWith(POST_PREFIX)) return false;
  const rest = uri.slice(POST_PREFIX.length);
  const at = rest.indexOf(POST_COLLECTION);
  if (at < 0) return false;
  const did = rest.slice(0, at);
  const rkey = rest.slice(at + POST_COLLECTION.length);
  return did === connectionDid && RKEY.test(rkey) && rkey !== "." && rkey !== "..";
}

/** X: a post id is digits only, at most 19 of them (design 5.2; XA-07 is still an assumption until B0). Used by Part 2; the page already says "no link" with it. */
export function xPostId(id: string): boolean {
  return typeof id === "string" && /^[0-9]{1,19}$/.test(id);
}

/** Can the address stored for a post of `platform` be read? `accountId` is the connection's own account id (the DID for Bluesky). LinkedIn and anything else: never. */
export function isReadableAddress(platform: string, address: string | null, accountId: string): boolean {
  if (address === null) return false;
  if (platform === "bluesky") return strictPostUri(address, accountId);
  if (platform === "x") return xPostId(address);
  return false;
}
