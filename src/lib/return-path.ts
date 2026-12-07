// "Connect first, then come back to your draft" (S-093). The composer sends the user to the connect screen with
// ?next=<where to come back to>. That value travels through the URL and a form field, so it is NEVER trusted:
// only the composer's own addresses are accepted, nothing else (no other path, no query, no host, no "//").
// Anything else is dropped and the user lands on the plain Posts page like before.

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const DRAFT_PATH = new RegExp(`^/compose(?:/${UUID})?$`, "i");

/** The path to come back to, or null when `raw` is not exactly "/compose" or "/compose/<draft id>". */
export function safeReturnPath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  return DRAFT_PATH.test(raw) ? raw : null;
}

/** The connect screen (the Bluesky card on the Posts page), told where to return to. */
export function connectHref(returnTo: string | null): string {
  const back = safeReturnPath(returnTo);
  return back ? `/?next=${encodeURIComponent(back)}` : "/#connect";
}

/** Where to go after connecting: back to the draft with a one-word note the composer shows once. */
export function returnUrl(returnTo: string | null, code: "connected"): string | null {
  const back = safeReturnPath(returnTo);
  return back ? `${back}?c=${code}` : null;
}

/** The draft's own address from its post id (null id = a draft with nothing saved yet). */
export function draftPath(postId: string | null): string {
  return safeReturnPath(postId ? `/compose/${postId}` : "/compose") ?? "/compose";
}
