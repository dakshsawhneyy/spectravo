// The analytics job (S-299, design 5.1): one thin file that wires the REAL readers into the tick and holds the worker's stop flag.
// The tick itself is src/lib/analytics/run.ts (it takes the readers as arguments and imports no provider); this is where a reader meets it.
//
// Bluesky only in this build: its numbers are public, so there is no login and no token anywhere in this file (a token cannot leak from here).
// X has no reader yet (Part 2, after the X provider B1): a connection of a platform that is not in READERS is never touched. LinkedIn never is (design 2.3).
import { ANALYTICS_EVERY_MS } from "@/lib/analytics/config";
import { runAnalyticsTick, type PlatformReader, type Readers, type TickSummary } from "@/lib/analytics/run";
import { getPool } from "@/lib/db";
import { readBlueskyFollowers, readBlueskyPosts, strictPostUri } from "@/providers/atproto-metrics";

export { ANALYTICS_EVERY_MS };

/** The connection's `external_account_id` is the DID for Bluesky (bluesky.ts sessionToCredentials); the reader checks it itself. */
export const blueskyReader: PlatformReader = {
  mode: "bluesky",
  source: "bluesky_getposts",
  isReadable: (address, did) => strictPostUri(address, did),
  followers: ({ accountId, now }) => readBlueskyFollowers({ did: accountId, now }),
  posts: ({ accountId, addresses, maxCalls, now, shouldStop }) => readBlueskyPosts({ did: accountId, addresses, maxCalls, now, shouldStop }),
};

export const READERS: Readers = { bluesky: blueskyReader };

// The stop flag. `shutdown()` in src/worker/index.ts raises it BEFORE it waits for the loop: the call in flight finishes (the provider timeout is 12 s, the
// drain 20 s) and no new call starts, however many are queued.
let stopRequested = false;
export function stopAnalytics(): void {
  stopRequested = true;
}
export function analyticsStopRequested(): boolean {
  return stopRequested;
}
/** For tests of the worker only: put the flag down again. */
export function resetAnalyticsStop(): void {
  stopRequested = false;
}

/** One round of the loop (every ANALYTICS_EVERY_MS, one at a time: `every()` in src/worker/index.ts). */
export function runAnalytics(): Promise<TickSummary> {
  return runAnalyticsTick({ pool: getPool(), readers: READERS, shouldStop: analyticsStopRequested });
}
