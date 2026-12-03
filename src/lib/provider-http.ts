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
    return await fetch(url, { ...init, signal, redirect: "manual" });
  } catch (err) {
    // Only OUR timer counts as a timeout; a caller-initiated abort is rethrown as is.
    if (timeout.aborted) throw new ProviderTimeoutError(url, timeoutMs);
    throw err;
  }
}
