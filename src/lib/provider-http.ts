// HTTP calls to social platforms (LinkedIn, X, Bluesky) go through here, so that
// EVERY call has a hard time limit.
//
// Why this matters (review finding A9): when `docker stop` arrives, the worker
// finishes its current job (20 s drain, src/worker/index.ts) and Docker waits
// 30 s (stop_grace_period in docker-compose.yml). None of that helps if a
// platform call can hang for minutes: the job would be cut mid-call and the
// attempt row left in "started". Order of the three clocks, shortest first:
//
//   PROVIDER_HTTP_TIMEOUT_MS (12 s)  <  worker drain (20 s)  <  Docker grace (30 s)
//
// A timeout is NOT proof that the platform did nothing: the post may have gone
// out and only the answer was lost. So the caller must treat ProviderTimeoutError
// as an AMBIGUOUS outcome (publish_attempts.status = 'unknown'), never as
// 'failed'. Misclassifying it as 'failed' is how a retry double-posts.

import { Agent, type buildConnector } from "undici";

// IPv4 only, for every provider call.
//
// Why: on Docker Desktop / WSL2 networks, fetch()'s own "try IPv4 and IPv6 and
// take whichever connects first" logic (Happy Eyeballs) failed every time against
// bsky.social: all IPv4 attempts ended in ETIMEDOUT and the synthesized IPv6
// (NAT64) ones in ENETUNREACH. A plain IPv4 TCP connection to the very same host
// from the very same container worked instantly. Forcing `family: 4` skips that
// algorithm entirely. The social platforms we call all answer on IPv4.
//
// Package note: `undici` is the library Node's own fetch is built on. Node 22
// bundles undici 6.x, so package.json pins ^6 to keep the dispatcher interface
// identical to the one the global fetch() expects (a 7.x Agent is not guaranteed
// to work with it).
//
// One shared Agent, created once at module load: it holds the connection pool.
const ipv4Agent = new Agent({
  // (cast: undici's typings wrongly demand a `port` here; it is filled in per request)
  connect: { family: 4 } as buildConnector.BuildOptions,
});

export const PROVIDER_HTTP_TIMEOUT_MS = 12_000;

// Nobody may configure a limit above this; it must stay under the worker drain.
export const PROVIDER_HTTP_TIMEOUT_MAX_MS = 15_000;

export class ProviderTimeoutError extends Error {
  readonly timeoutMs: number;
  constructor(url: string, timeoutMs: number) {
    // Only the origin + path: query strings can carry tokens.
    super(`Platform did not answer within ${timeoutMs} ms (${safeUrl(url)})`);
    this.name = "ProviderTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

function safeUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return "<invalid url>";
  }
}

/**
 * fetch() with a hard timeout. Throws ProviderTimeoutError on timeout.
 * Other network errors are rethrown unchanged (the caller decides whether they
 * are ambiguous; connection reset after sending the body is).
 *
 * Redirects are NEVER followed (review finding M-1). A 307/308 makes fetch re-send
 * the request body to a different URL, and a redirect answer proves nothing about
 * what happened to the post. With `redirect: "manual"` the 3xx comes back to the
 * caller as an ordinary response, which every provider classifies as `unknown`
 * ("could this post be live?" -> we cannot tell), never as `failed`.
 * The option is set AFTER `...init` so no caller can switch following back on.
 */
export async function providerFetch(
  url: string,
  init: RequestInit = {},
  timeoutMs: number = PROVIDER_HTTP_TIMEOUT_MS,
): Promise<Response> {
  if (!(timeoutMs > 0) || timeoutMs > PROVIDER_HTTP_TIMEOUT_MAX_MS) {
    throw new RangeError(
      `provider HTTP timeout must be between 1 and ${PROVIDER_HTTP_TIMEOUT_MAX_MS} ms, got ${timeoutMs}`,
    );
  }
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  try {
    // `dispatcher` is an undici option the standard RequestInit type does not list.
    // Like `redirect`, it comes AFTER `...init` so a caller cannot swap the agent out.
    return await fetch(url, { ...init, signal, redirect: "manual", dispatcher: ipv4Agent } as RequestInit);
  } catch (err) {
    // Only OUR timer counts as a timeout; a caller-initiated abort is rethrown as is.
    if (timeout.aborted) throw new ProviderTimeoutError(url, timeoutMs);
    throw err;
  }
}
