// Bluesky's error answers -> one plain sentence: what happened, and what to do next.
// (shared/phase-plan.md rule A2.3: "every error says what happened, why, and what to do next".)
//
// This file only chooses WORDS. Whether an answer is `failed` (proven not posted) or `unknown`
// (could be live) is decided in bluesky.ts by the N2 contract; changing a sentence here can never
// change what the worker does. Every `failed` sentence ends with "Nothing was posted." and every
// `unknown` sentence says "may or may not have gone out".

/** A server-provided reason, shortened by the caller (bluesky.ts serverSays). Quotes are stripped so it nests cleanly. */
const quote = (why: string) => (why ? ` Bluesky says: "${why.replace(/"/g, "'")}".` : "");

/** What a refusal (a complete 4xx answer that proves nothing was written) means. */
export function explainRefusal(status: number, name: string, why: string): string {
  switch (name) {
    case "InvalidRequest":
    case "InvalidRecord":
      return `Bluesky does not accept this post's content.${quote(why)} Nothing was posted. Edit the text and try again.`;
    case "InvalidToken":
    case "AuthMissing":
    case "AuthenticationRequired":
    case "BadJwt":
      return "Bluesky rejected the saved login. Nothing was posted. Reconnect Bluesky with a new app password and try again.";
    case "AccountTakedown":
    case "AccountSuspended":
      return "Bluesky says this account has been suspended, so it cannot post. Nothing was posted. Check your email from Bluesky; Spectravo can post again once the account is restored.";
    case "AccountDeactivated":
      return "This Bluesky account is deactivated. Nothing was posted. Reactivate it in the Bluesky app, then try again.";
    case "RateLimitExceeded":
      return explainRateLimited();
    case "PayloadTooLarge":
      return "This post is too large for Bluesky. Nothing was posted. Shorten it and try again.";
  }
  if (status === 429) return explainRateLimited();
  if (status === 413) return "This post is too large for Bluesky. Nothing was posted. Shorten it and try again.";
  if (status === 401) {
    return "Bluesky rejected the saved login. Nothing was posted. Reconnect Bluesky with a new app password and try again.";
  }
  if (status === 403) {
    return `Bluesky refused to let this login post (HTTP 403).${quote(why)} Nothing was posted. Check that the app password is still valid, then reconnect Bluesky.`;
  }
  return `Bluesky refused this post (HTTP ${status}).${quote(why)} Nothing was posted. Check the text and try again.`;
}

export function explainRateLimited(): string {
  return "Bluesky is limiting how fast we can post right now. Nothing was posted.";
}

/** What an answer we cannot be sure about means (everything that is not proof of "not posted"). */
export function explainUnsure(status: number): string {
  const maybe = "The post may or may not have gone out. We are checking.";
  if (status >= 300 && status < 400) {
    return `Bluesky answered with a redirect (HTTP ${status}), which Spectravo never follows. ${maybe}`;
  }
  if (status === 502 || status === 503 || status === 504) {
    return `Bluesky is temporarily unavailable or overloaded (HTTP ${status}). ${maybe}`;
  }
  if (status >= 500) return `Bluesky had a problem on its side (HTTP ${status}). ${maybe}`;
  return `Bluesky answered with something unexpected (HTTP ${status}). ${maybe}`;
}
