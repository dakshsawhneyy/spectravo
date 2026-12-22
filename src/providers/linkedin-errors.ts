// LinkedIn's answers -> one plain sentence: what happened, why, what to do next (design 8d, M4 7c-c rule).
//
// This file only chooses WORDS. Whether an answer is `failed` (proven not posted) or `unknown` (could be live) is decided in linkedin.ts
// (classifyCreatePost) by the status code; changing a sentence here can never change what the worker does.
//
// What these sentences never contain: a response body, a header, a token, a Client Secret, the text of the post. LinkedIn's own `code` word
// is used only to pick one of OUR sentences, and only if it is on KNOWN_CODES (its shape is not recorded: LA-10). Every `failed` sentence
// ends with "Nothing was posted." Every `unknown` sentence says the post may or may not be live, that Spectravo cannot look it up and will
// NOT send it again by itself. None of them says who can see the post: nothing here promises restricted visibility.

/** Codes from LinkedIn's documented error table (design 6b, read in S-074). Used only to choose a sentence. */
const KNOWN_CODES = new Set(["ACCESS_DENIED", "EMPTY_ACCESS_TOKEN", "REVOKED_ACCESS_TOKEN", "FIELD_LENGTH_TOO_LONG", "MISSING_FIELD", "INVALID_VALUE_BLANK_FIELD", "UNPROCESSABLE_ENTITY", "NONEXISTENT_VERSION", "TOO_MANY_REQUESTS"]);

/** A code word from an error body, or null. Only the documented words survive; anything else (including text that echoes input) is dropped. */
export function knownCode(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const c = (body as Record<string, unknown>).code;
  return typeof c === "string" && KNOWN_CODES.has(c) ? c : null;
}

const NOTHING = "Nothing was posted.";

/** A complete answer that proves nothing was written. `status` is 400, 401, 403, 422, 426 or 429 (linkedin.ts decides which are refusals). */
export function explainRefusal(status: number, code: string | null): string {
  if (status === 401) {
    return `LinkedIn no longer accepts the saved login (it expires after about 60 days, or it was revoked). ${NOTHING} Reconnect LinkedIn, and this post can go out.`;
  }
  if (status === 403) {
    return `LinkedIn refused to let this login post${code === "ACCESS_DENIED" ? " (access denied)" : ""}. ${NOTHING} Check that your LinkedIn app has the "Share on LinkedIn" product (the connect steps, step 4), then reconnect LinkedIn.`;
  }
  if (status === 426) {
    return `LinkedIn says the API version Spectravo uses has been retired. ${NOTHING} Update Spectravo, or set LINKEDIN_API_VERSION in your .env file to a current version.`;
  }
  if (status === 429) {
    return `LinkedIn is limiting how much can be posted right now (its daily limit resets at midnight UTC). ${NOTHING} Spectravo tries again shortly, and tells you if it still cannot.`;
  }
  if (status === 422) {
    // 422 is also LinkedIn's documented answer to an identical recent post (DOCS for the legacy UGC API, REPORTED for /rest/posts, UNKNOWN for /rest/posts itself: LA-07).
    // In that case the EARLIER post is live, so "edit and try again" alone would invite a second one.
    return `LinkedIn could not process this post. Nothing was posted by this attempt. If the same text was posted in the last few minutes, it may already be live: check LinkedIn (your profile, Posts) before trying again.`;
  }
  // 400
  if (code === "FIELD_LENGTH_TOO_LONG") return `LinkedIn says this post is too long. ${NOTHING} Shorten it and try again.`;
  if (code === "MISSING_FIELD" || code === "INVALID_VALUE_BLANK_FIELD") return `LinkedIn says part of the post was missing or blank. ${NOTHING} Check the text and try again.`;
  return `LinkedIn does not accept this post (HTTP ${status}). ${NOTHING} Check the text and try again.`;
}

const CHECK =
  "Spectravo cannot look up your LinkedIn posts (LinkedIn only allows that for approved partners), so please open LinkedIn, go to your profile and look at Posts. " +
  "Spectravo will not send it again by itself.";

/** An answer we cannot be sure about (everything that is not proof of "not posted"): the post may be live. */
export function explainUnsure(status: number): string {
  const maybe = `LinkedIn did not confirm this post. It may or may not be live. ${CHECK}`;
  if (status >= 300 && status < 400) return `LinkedIn answered with a redirect (HTTP ${status}), which Spectravo never follows. ${maybe}`;
  if (status === 409) return `LinkedIn answered with a conflict (HTTP 409). ${maybe}`;
  if (status === 502 || status === 503 || status === 504) return `LinkedIn is temporarily unavailable or overloaded (HTTP ${status}). ${maybe}`;
  if (status >= 500) return `LinkedIn had a problem on its side (HTTP ${status}). ${maybe}`;
  return `LinkedIn answered with something unexpected (HTTP ${status}). ${maybe}`;
}

/** 201 but no usable post id: the post is probably live, and we cannot link it. */
export const UNREADABLE_SUCCESS =
  `LinkedIn said the post was created but did not give us its id, so we cannot link it. It is probably live. ${CHECK}`;

export const explainTimeout = (seconds: number) => `LinkedIn did not answer within ${seconds} seconds. It may or may not be live. ${CHECK}`;

export const NETWORK_BROKE = `The connection to LinkedIn broke while sending. It may or may not be live. ${CHECK}`;

/** Refused before a single byte was sent (nothing leaves this machine): each is a definite "not posted". */
export const REFUSED_BEFORE_SENDING = {
  empty: `The post is empty. ${NOTHING}`,
  tooLong: (used: number, limit: number) => `This post is ${used} characters and LinkedIn allows ${limit}. ${NOTHING} Shorten it and try again.`,
  noToken: `There is no saved LinkedIn login. ${NOTHING} Reconnect LinkedIn.`,
  noAccount: `The connected LinkedIn account has no member id saved. ${NOTHING} Reconnect LinkedIn.`,
  badVersion: `LINKEDIN_API_VERSION in your .env file is not a version (it should look like 202611, year and month). ${NOTHING} Fix it and restart Spectravo, or remove it to use the built-in version.`,
  badVisibility: `Spectravo was asked to post with a visibility it does not know. ${NOTHING}`,
} as const;
