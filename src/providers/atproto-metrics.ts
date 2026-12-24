// Bluesky analytics reader (S-283, analytics design 2.1 / 2.1a): the public numbers of a post (likes, replies, reposts, quotes) and a profile's
// follower count, read from Bluesky's PUBLIC AppView. No login, no token: nothing here can leak a credential, and nothing here touches the
// Bluesky publishing provider (bluesky*.ts keeps zero changed lines).
//
//   * The host is fixed (src/lib/oauth/hosts.ts READ_HOSTS, test override BLUESKY_APPVIEW_URL). Every value (the DID, the post addresses) goes in
//     the QUERY string only, so no stored value can ever steer a request to another host (rule 66, test 25).
//   * An address is read only if it passes the strict rule below, BEFORE batching, so one bad address cannot hold up the others.
//   * Every answer ends in ONE word of a closed list (READ_OUTCOMES) plus the status number. A platform's own text is never kept (R11).
//   * A number that cannot be read is NEVER a 0 (R1): the post is `unreadable`, and the others of the same answer are still stored (F4).
//   * This file only reads and classifies. What the answer MEANS for the schedule (ladder, streak, stop) is src/lib/analytics/read-state.ts.
import { GETPOSTS_MAX_CALLS_PER_TICK, GETPOSTS_MAX_URIS, MAX_ANSWER_BYTES } from "@/lib/analytics/config";
import type { ReadKind, ReadOutcome } from "@/lib/analytics/types";
import { readUrl } from "@/lib/oauth/hosts";
import { providerFetch } from "@/lib/provider-http";

// ---- the strict address rule (design 2.1a) -----------------------------------------------------------------------------------------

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

// ---- what a read returns -----------------------------------------------------------------------------------------------------------

export type PostRow =
  | { uri: string; status: "read"; likes: number; replies: number; reposts: number; quotes: number; bookmarks: number | null; views: null }
  | { uri: string; status: "not_returned" }
  | { uri: string; status: "unreadable" };

/** One platform call, as the ledger keeps it (R11: closed word + status number, no text). */
export type CallRecord = {
  kind: ReadKind;
  outcome: ReadOutcome;
  httpStatus: number | null;
  /** posts: addresses sent; followers: 1 */
  asked: number;
  /** posts: how many of the ASKED addresses the answer held; followers: 1 when the count was read */
  returned: number;
  /** posts: how many of those had all four counts readable */
  read: number;
  /** a 429's reset time when the answer gave one (header `ratelimit-reset` or `x-rate-limit-reset`, epoch seconds) */
  resetAt: Date | null;
  /** false for a 400 that only made the reader halve a batch (the call log keeps it, the schedule does not move) */
  countsForState: boolean;
};

export type PostsRead = {
  calls: CallRecord[];
  rows: PostRow[];
  /** addresses that failed the strict rule: "no link to read" */
  noLink: string[];
  /** addresses not sent in this tick (a failure ended the tick, or the 12-call bound was reached): still due next tick */
  notReached: string[];
  /** the outcome that ended the tick early, if any */
  stoppedBy: ReadOutcome | null;
};

export type FollowersRead = { call: CallRecord; followers: number | null };

// ---- one HTTP answer ---------------------------------------------------------------------------------------------------------------

type Answer =
  | { kind: "answer"; status: number; json: unknown; isJson: boolean; resetAt: Date | null }
  | { kind: "unreachable" };

/** a count the platform gives: a whole number, not negative, small enough to be exact. Anything else is not a number (R1: never 0). */
function count(v: unknown): number | null {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v + 0 : null; // `+ 0` turns -0 into 0
}

function resetFrom(headers: Headers, now: number): Date | null {
  for (const name of ["ratelimit-reset", "x-rate-limit-reset"]) {
    const raw = headers.get(name);
    if (raw === null || !/^\d{1,12}$/.test(raw.trim())) continue;
    const ms = Number(raw.trim()) * 1000;
    if (ms > now && ms < now + 7 * 86_400_000) return new Date(ms);
  }
  return null;
}

/** Read at most MAX_ANSWER_BYTES. null = too big. A network error while reading throws (the caller says `unreachable`). */
async function boundedText(res: Response): Promise<string | null> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_ANSWER_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function get(path: string, params: URLSearchParams, wantBody: (status: number) => boolean, now: Date): Promise<Answer> {
  try {
    // no `authorization` header on purpose: these are public reads
    const res = await providerFetch(readUrl("bluesky", path, params), { method: "GET", headers: { accept: "application/json" } });
    const resetAt = resetFrom(res.headers, now.getTime());
    if (!wantBody(res.status)) {
      await res.body?.cancel().catch(() => undefined);
      return { kind: "answer", status: res.status, json: undefined, isJson: false, resetAt };
    }
    const text = await boundedText(res);
    if (text === null) return { kind: "answer", status: res.status, json: undefined, isJson: false, resetAt };
    try {
      return { kind: "answer", status: res.status, json: JSON.parse(text) as unknown, isJson: true, resetAt };
    } catch {
      return { kind: "answer", status: res.status, json: undefined, isJson: false, resetAt };
    }
  } catch {
    // a timeout, a reset, a refused connection, a body that broke in the middle: nothing is known, Spectravo tries again later
    return { kind: "unreachable" };
  }
}

/** The outcome of a status that is not a usable 200 (the HTTP part of the closed list; the 400s are handled by the caller). */
function failureOutcome(status: number): ReadOutcome {
  if (status >= 300 && status < 400) return "unreachable"; // a redirect is never followed
  if (status === 429) return "rate_limited";
  if (status >= 500) return "server_error";
  if (status >= 400) return "rejected";
  return "unreadable"; // a 2xx that is not the documented 200, or a 1xx
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function call(kind: ReadKind, outcome: ReadOutcome, httpStatus: number | null, asked: number, returned: number, read: number, resetAt: Date | null, countsForState = true): CallRecord {
  return { kind, outcome, httpStatus, asked, returned, read, resetAt, countsForState };
}

// ---- followers: getProfile ---------------------------------------------------------------------------------------------------------

/**
 * `getProfile` for the connection's DID. HTTP 400 is told apart by the answer's `error` NAME (compared when it arrives, never stored):
 * AccountDeactivated -> account_deactivated, AccountTakedown -> account_suspended, InvalidRequest + "Profile not found" -> account_not_found,
 * any other 400 -> rejected. The answer's `labels` are ignored (S-254 G4).
 */
export async function readBlueskyFollowers(input: { did: string; now?: Date }): Promise<FollowersRead> {
  if (!isDid(input.did)) return { call: call("followers", "rejected", null, 1, 0, 0, null), followers: null };
  const a = await get("/xrpc/app.bsky.actor.getProfile", new URLSearchParams({ actor: input.did }), (s) => s === 200 || s === 400, input.now ?? new Date());
  if (a.kind === "unreachable") return { call: call("followers", "unreachable", null, 1, 0, 0, null), followers: null };
  if (a.status === 200) {
    // the answer must be about the account asked for: a profile of another DID is not this account's count (R1: never a number that is not ours)
    const n = isObject(a.json) && a.json.did === input.did ? count(a.json.followersCount) : null;
    if (n === null) return { call: call("followers", "unreadable", 200, 1, 0, 0, null), followers: null };
    return { call: call("followers", "ok", 200, 1, 1, 1, null), followers: n };
  }
  if (a.status === 400) {
    const j = a.isJson && isObject(a.json) ? a.json : {};
    let outcome: ReadOutcome = "rejected";
    if (j.error === "AccountDeactivated") outcome = "account_deactivated";
    else if (j.error === "AccountTakedown") outcome = "account_suspended";
    else if (j.error === "InvalidRequest" && j.message === "Profile not found") outcome = "account_not_found";
    return { call: call("followers", outcome, 400, 1, 0, 0, null), followers: null };
  }
  return { call: call("followers", failureOutcome(a.status), a.status, 1, 0, 0, a.status === 429 ? a.resetAt : null), followers: null };
}

// ---- posts: getPosts ---------------------------------------------------------------------------------------------------------------

/**
 * Parse one `getPosts` answer against the addresses asked (design 2.1, 5.3a step 2). Pure.
 *   - not an object with a `posts` array: the whole call is `unreadable`, nothing is stored;
 *   - an answer that holds posts but NONE of the asked ones (a renamed `uri` field, for example): the whole call is `unreadable` and nothing is
 *     stored. This is stricter than the design text (K25): such an answer must not turn every post into "deleted, or not shown yet";
 *   - an asked address that is absent is `not_returned`; present with all four counts a whole number >= 0 is `read`; present otherwise, or
 *     present twice with different numbers, is `unreadable` (for that post only);
 *   - at least one asked post returned and none readable: the whole call is `unreadable`, and it writes its per-post rows (H6);
 *   - an answer that leaves EVERY asked post out is `ok` (rows `not_returned`): it moves neither the streak nor the stop (H2).
 * `viewCount` is ignored even when present (it is author-only, 2.1). `bookmarkCount` is kept when it is a valid number, else null.
 */
export function parsePostsAnswer(json: unknown, asked: readonly string[]): { outcome: "ok" | "unreadable"; rows: PostRow[]; returned: number; read: number } {
  const none = { outcome: "unreadable" as const, rows: [] as PostRow[], returned: 0, read: 0 };
  if (!isObject(json) || !Array.isArray(json.posts)) return none;
  const askedSet = new Set(asked);
  const byUri = new Map<string, Record<string, unknown>[]>();
  for (const p of json.posts as unknown[]) {
    if (!isObject(p) || typeof p.uri !== "string" || !askedSet.has(p.uri)) continue;
    const list = byUri.get(p.uri) ?? [];
    list.push(p);
    byUri.set(p.uri, list);
  }
  if (json.posts.length > 0 && byUri.size === 0) return none;

  const rows: PostRow[] = [];
  let returned = 0;
  let read = 0;
  for (const uri of asked) {
    const entries = byUri.get(uri);
    if (!entries) {
      rows.push({ uri, status: "not_returned" });
      continue;
    }
    returned += 1;
    const parsed = entries.map((e) => ({
      likes: count(e.likeCount),
      replies: count(e.replyCount),
      reposts: count(e.repostCount),
      quotes: count(e.quoteCount),
      bookmarks: count(e.bookmarkCount),
    }));
    const first = parsed[0];
    const same = parsed.every((p) => JSON.stringify(p) === JSON.stringify(first));
    if (!same || first.likes === null || first.replies === null || first.reposts === null || first.quotes === null) {
      rows.push({ uri, status: "unreadable" });
      continue;
    }
    rows.push({ uri, status: "read", likes: first.likes, replies: first.replies, reposts: first.reposts, quotes: first.quotes, bookmarks: first.bookmarks, views: null });
    read += 1;
  }
  if (returned > 0 && read === 0) return { outcome: "unreadable", rows, returned, read };
  return { outcome: "ok", rows, returned, read };
}

/**
 * Read the posts of one connection in one tick. `addresses` are the stored post addresses, NEWEST FIRST (the planner's order).
 * - dedupe, then drop (and report as `noLink`) every address that fails the strict rule, BEFORE batching;
 * - batches of at most 25; a 400 on a batch of more than one address is HALVED (two separate calls, left half first); a 400 on ONE address gives
 *   that post an `unreadable` row (the call log keeps `http_status 400` and the word `unreadable`), never the connection-level `rejected`;
 * - [S-284 L1] EXCEPT when the tick got no 200 at all and isolated two or more addresses as 400: then it is the HOST that says no (a renamed or required
 *   parameter), not two bad posts. No post gets a row (no slot is closed for good), and the tick is ONE whole-call `unreadable` (the last isolating
 *   call is the one that counts for the schedule), which feeds the streak and the stop like any other unreadable answer;
 * - at most `maxCalls` (12) calls per tick in all; what is not reached stays due (`notReached`);
 * - any other failure (unreachable, rate_limited, server_error, rejected) and a whole-call `unreadable` END the tick (stoppedBy), so one bad
 *   answer cannot cost a call per batch: the planner decides when to ask again.
 */
export async function readBlueskyPosts(input: {
  did: string;
  addresses: readonly string[];
  maxCalls?: number;
  now?: Date;
  /** [S-299, design 5.4] the worker's stop flag, asked BEFORE every call after the first: the call in flight finishes and no more are started. The first call is
   *  always made: the worker has already committed its reservation (the spent retry) when it gets here. */
  shouldStop?: () => boolean;
}): Promise<PostsRead> {
  const maxCalls = input.maxCalls ?? GETPOSTS_MAX_CALLS_PER_TICK;
  const out: PostsRead = { calls: [], rows: [], noLink: [], notReached: [], stoppedBy: null };
  const seen = new Set<string>();
  const good: string[] = [];
  for (const a of input.addresses) {
    if (seen.has(a)) continue;
    seen.add(a);
    if (strictPostUri(a, input.did)) good.push(a);
    else out.noLink.push(a);
  }
  const queue: string[][] = [];
  for (let i = 0; i < good.length; i += GETPOSTS_MAX_URIS) queue.push(good.slice(i, i + GETPOSTS_MAX_URIS));

  let saw200 = false;
  const isolated: Array<{ row: PostRow; call: CallRecord }> = []; // single addresses that answered 400, kept until the tick says whether they are the posts' problem
  while (queue.length > 0 && out.calls.length < maxCalls) {
    if (out.calls.length > 0 && input.shouldStop?.()) break; // worker shutdown: what is not asked stays due (`notReached`)
    const batch = queue.shift()!;
    const params = new URLSearchParams();
    for (const u of batch) params.append("uris", u);
    const a = await get("/xrpc/app.bsky.feed.getPosts", params, (s) => s === 200, input.now ?? new Date());

    if (a.kind === "unreachable") {
      out.calls.push(call("posts", "unreachable", null, batch.length, 0, 0, null));
      out.stoppedBy = "unreachable";
      queue.unshift(batch);
      break;
    }
    if (a.status === 400) {
      // a 400 is deterministic: halve until the bad address is alone (the strict rule makes this rare)
      const rec = call("posts", "unreadable", 400, batch.length, 0, 0, null, false);
      out.calls.push(rec);
      if (batch.length > 1) {
        const mid = Math.ceil(batch.length / 2);
        queue.unshift(batch.slice(0, mid), batch.slice(mid));
      } else {
        isolated.push({ row: { uri: batch[0], status: "unreadable" }, call: rec });
        // [S-284 L1] a second isolated 400 with no 200 in this tick: the host, not the posts. Stop here; no row is written.
        if (!saw200 && isolated.length >= 2) {
          rec.countsForState = true;
          out.stoppedBy = "unreadable";
          isolated.length = 0;
          break;
        }
      }
      continue;
    }
    if (a.status !== 200) {
      const outcome = failureOutcome(a.status);
      out.calls.push(call("posts", outcome, a.status, batch.length, 0, 0, outcome === "rate_limited" ? a.resetAt : null));
      out.stoppedBy = outcome;
      queue.unshift(batch);
      break;
    }
    saw200 = true;
    const parsed = a.isJson ? parsePostsAnswer(a.json, batch) : { outcome: "unreadable" as const, rows: [] as PostRow[], returned: 0, read: 0 };
    out.rows.push(...parsed.rows);
    out.calls.push(call("posts", parsed.outcome, 200, batch.length, parsed.returned, parsed.read, null));
    if (parsed.outcome === "unreadable") {
      out.stoppedBy = "unreadable";
      break;
    }
  }
  for (const i of isolated) out.rows.push(i.row);
  out.notReached = queue.flat();
  return out;
}
