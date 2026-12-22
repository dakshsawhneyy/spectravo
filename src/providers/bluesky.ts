// Bluesky provider: everything specific to Bluesky (the AT Protocol) lives here.
//
// The Bluesky calls we use (all XRPC over HTTPS, https://atproto.com/specs/xrpc):
//   com.atproto.server.createSession   connect time: check handle + app password
//   com.atproto.server.refreshSession  renew the 2-hour access token
//   com.atproto.repo.createRecord      publish (we choose the record key = TID)
//   com.atproto.repo.getRecord         "does the post with this key exist?"
// Docs: https://docs.bsky.app/docs/api/com-atproto-server-create-session
//       https://docs.bsky.app/docs/api/com-atproto-server-refresh-session
//       https://docs.bsky.app/docs/api/com-atproto-repo-create-record
//       https://docs.bsky.app/docs/api/com-atproto-repo-get-record
//       https://docs.bsky.app/docs/tutorials/creating-a-post
//
// RULES (enforced by eslint.config.mjs): no bare `fetch` in this folder. Every call
// goes through `providerFetch` (12 s timeout). Never log tokens or the app password.
import { PROVIDER_HTTP_TIMEOUT_MS, ProviderTimeoutError, providerFetch } from "@/lib/provider-http";
import { scrub } from "@/lib/alerts";
import { newTid } from "@/lib/tid";
// ONE grapheme counter for the whole app (M4 S1): the same function the composer and the server rules use.
import { check as checkBluesky, LIMIT as BLUESKY_LIMIT } from "@/platforms/rules/bluesky";
import { buildFacets, findSpans, mentionHandles, type Facet } from "@/platforms/rules/bluesky-facets";
import { countGraphemes, prepareText } from "@/platforms/rules/common";
import { explainRefusal, explainUnsure } from "./bluesky-errors";
import type {
  Credentials,
  Provider,
  PublishOutcome,
  RefreshResult,
  StatusResult,
  ValidateResult,
} from "./types";

const COLLECTION = "app.bsky.feed.post";
export const BLUESKY_MAX_GRAPHEMES = BLUESKY_LIMIT;
export { countGraphemes };

/** Where the XRPC calls go. Default is Bluesky's own entryway; tests/local PDS override it. */
export function blueskyServiceUrl(): string {
  return (process.env.BLUESKY_SERVICE_URL || "https://bsky.social").replace(/\/+$/, "");
}

// ---- small helpers ------------------------------------------------------------------

type XrpcError = { error?: string; message?: string };

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

function asObject(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}

/**
 * A server-provided sentence, shortened so a weird response cannot flood the UI or the DB. S-136: it is also scrubbed of anything shaped
 * like a login token, a Bearer value or a webhook address BEFORE it is shortened (a cut token would no longer look like one), because
 * this text is stored (publish_attempts.error_message), shown on the post page and put in alerts, and a platform answer can echo what
 * we sent. The same scrub the alerts use (src/lib/alerts.ts).
 */
function serverSays(body: unknown): string {
  const b = asObject(body) as XrpcError;
  const text = scrub(typeof b.message === "string" ? b.message : typeof b.error === "string" ? b.error : "");
  return text.length > 200 ? `${text.slice(0, 200)}...` : text;
}

function errorName(body: unknown): string {
  const b = asObject(body) as XrpcError;
  return typeof b.error === "string" ? b.error : "";
}

/** The "scope" claim inside a Bluesky access token (the token is NOT verified here, only read). */
export function jwtScope(jwt: string): string | null {
  try {
    const payload = JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString("utf8"));
    return typeof payload.scope === "string" ? payload.scope : null;
  } catch {
    return null;
  }
}

function postUrl(handleOrDid: string, rkey: string): string {
  return `https://bsky.app/profile/${handleOrDid}/post/${rkey}`;
}

function sessionToCredentials(body: unknown): Credentials | null {
  const b = asObject(body);
  if (
    typeof b.accessJwt === "string" &&
    typeof b.refreshJwt === "string" &&
    typeof b.did === "string" &&
    typeof b.handle === "string"
  ) {
    return {
      accessToken: b.accessJwt,
      refreshToken: b.refreshJwt,
      accountId: b.did,
      accountLabel: b.handle,
    };
  }
  return null;
}

function json(body: unknown, headers: Record<string, string> = {}): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", ...headers },
    body: JSON.stringify(body),
  };
}

// ---- connect-time messages (the page shows these, looked up by code) -----------------

export const CONNECT_ERRORS: Record<string, string> = {
  empty: "Enter your Bluesky handle and an app password.",
  bad_credentials:
    "Bluesky did not accept that handle and app password. Check both (the handle looks like name.bsky.social) and try again.",
  main_password:
    "That looks like your main Bluesky password, which Spectravo will not accept. Create an app password in Bluesky (Settings > Privacy and security > App passwords) and paste that instead.",
  needs_code:
    "Bluesky asked for an email sign-in code. Use an app password instead: app passwords skip that step.",
  rate_limited: "Bluesky is limiting sign-in attempts right now. Wait a few minutes and try again.",
  unreachable:
    "Could not reach Bluesky (no answer within 12 seconds, or the network is down). Nothing was saved. Try again in a moment.",
  rejected: "Bluesky refused the sign-in. Nothing was saved.",
  bad_response: "Bluesky answered with something we did not understand. Nothing was saved.",
};

function connectFail(code: keyof typeof CONNECT_ERRORS): ValidateResult {
  return { ok: false, code, message: CONNECT_ERRORS[code] };
}

// ---- the provider ----------------------------------------------------------------------

async function createSession(identifier: string, secret: string): Promise<ValidateResult> {
  let res: Response;
  try {
    res = await providerFetch(
      `${blueskyServiceUrl()}/xrpc/com.atproto.server.createSession`,
      json({ identifier, password: secret }),
    );
  } catch {
    return connectFail("unreachable");
  }
  const body = await readJson(res);
  if (res.status === 200) {
    const credentials = sessionToCredentials(body);
    if (!credentials) return connectFail("bad_response");
    // A full-access token means the user typed their MAIN password. Refuse it: we
    // only ever want an app password, which can be revoked on its own.
    if (jwtScope(credentials.accessToken) === "com.atproto.access") return connectFail("main_password");
    return { ok: true, credentials };
  }
  if (res.status === 401) {
    return connectFail(errorName(body) === "AuthFactorTokenRequired" ? "needs_code" : "bad_credentials");
  }
  if (res.status === 429) return connectFail("rate_limited");
  if (res.status === 400) return connectFail(errorName(body) === "InvalidRequest" ? "bad_credentials" : "rejected");
  return connectFail("unreachable");
}

async function refreshSession(credentials: Credentials): Promise<RefreshResult> {
  let res: Response;
  try {
    res = await providerFetch(`${blueskyServiceUrl()}/xrpc/com.atproto.server.refreshSession`, {
      method: "POST",
      headers: { authorization: `Bearer ${credentials.refreshToken}`, accept: "application/json" },
    });
  } catch {
    return {
      ok: false,
      code: "refresh_unreachable",
      message: "Could not reach Bluesky to renew the login. Nothing was posted.",
    };
  }
  const body = await readJson(res);
  if (res.status === 200) {
    const next = sessionToCredentials(body);
    if (next) return { ok: true, credentials: next };
    return { ok: false, code: "refresh_bad_response", message: "Bluesky's answer to the login renewal was not understood. Nothing was posted." };
  }
  if (res.status === 400 || res.status === 401) {
    return {
      ok: false,
      code: "reconnect_needed",
      message:
        "Bluesky no longer accepts the saved login (the app password was probably revoked, or the saved login expired). Reconnect Bluesky and try again. Nothing was posted.",
    };
  }
  return {
    ok: false,
    code: "refresh_unavailable",
    message: "Bluesky could not renew the login right now. Nothing was posted. Try again in a few minutes.",
  };
}

type CreateRecordInput = {
  accessToken: string;
  did: string;
  rkey: string;
  text: string;
  /** links, @mentions and #tags as Bluesky wants them (S4b). Empty = the record is exactly what it was before facets existed. */
  facets?: Facet[];
};

/** How long Spectravo waits for Bluesky to say who an @handle is. Short on purpose: a slow answer must never hold a post back (the mention is then plain text). */
export const MENTION_LOOKUP_MS = 3000;
const DID = /^did:(plc|web):[a-zA-Z0-9._:%-]{1,512}$/;

/** Ask Bluesky which account an @handle is. null = could not tell (unknown handle, no answer, odd answer): the mention stays plain text. */
async function lookUpHandle(handle: string): Promise<string | null> {
  try {
    const res = await providerFetch(
      `${blueskyServiceUrl()}/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(handle)}`,
      { headers: { accept: "application/json" } },
      MENTION_LOOKUP_MS,
    );
    if (res.status !== 200) return null;
    const did = asObject(await readJson(res)).did;
    return typeof did === "string" && DID.test(did) ? did : null;
  } catch {
    return null;
  }
}

/**
 * The facets for the text that is about to be sent (`text` is already prepareText'd: the same string the record carries).
 * Links and #tags need nothing from Bluesky. An @mention needs the account's did, so each different handle is looked up (at most 8, all at
 * once, 3 s each). Anything that goes wrong here costs the mention its link and nothing else: the post is still sent, with the same text.
 */
export async function facetsFor(text: string): Promise<Facet[]> {
  try {
    const handles = mentionHandles(findSpans(text));
    const found = await Promise.all(handles.map(async (h) => [h, await lookUpHandle(h)] as const));
    const dids = new Map<string, string>();
    for (const [h, did] of found) if (did) dids.set(h, did);
    return buildFacets(text, dids);
  } catch {
    return [];
  }
}

/** One createRecord call. Returns the HTTP response, or throws on timeout/network error. */
function createRecordCall({ accessToken, did, rkey, text, facets }: CreateRecordInput): Promise<Response> {
  return providerFetch(
    `${blueskyServiceUrl()}/xrpc/com.atproto.repo.createRecord`,
    json(
      {
        repo: did,
        collection: COLLECTION,
        rkey,
        record: { $type: COLLECTION, text, ...(facets && facets.length > 0 ? { facets } : {}), createdAt: new Date().toISOString() },
      },
      { authorization: `Bearer ${accessToken}` },
    ),
  );
}

/**
 * THE error-classification contract for createRecord (see types.ts for the idea):
 *
 *   succeeded : HTTP 200 and the answer names our record.
 *   failed    : we got a COMPLETE HTTP answer that says the request was refused before
 *               anything was written: 400, 401, 403, 413, 429.
 *               (Also anything we refuse before sending a single byte, see publish().)
 *   renew     : the answer names the error "ExpiredToken" (matched BY NAME, whatever the
 *               4xx status it arrives as: the reference PDS sends 400, others 401). publish()
 *               then renews the token ONCE and re-sends with the SAME key. A second
 *               "ExpiredToken" -> failed (auth_rejected). A plain 401/403 that is NOT named
 *               "ExpiredToken" -> failed at once, with NO renewal attempt.
 *   unknown   : EVERYTHING else: timeouts, connection errors/resets, 5xx, redirects
 *               (providerFetch never follows them, so a 3xx reaches us as-is), unexpected
 *               statuses, a 200 we cannot read, "record already exists".
 *
 * Which failures mark the CONNECTION as needing reconnect (publish.ts): only
 * "reconnect_needed" (the token renewal itself was rejected). "auth_rejected" (a refused
 * login on createRecord, including a second ExpiredToken) fails the post but leaves the
 * connection "active", so the user sees the same plain-language failure on every post
 * until they reconnect by hand. That is a known v1 gap, not a bug.
 */
export function classifyCreateRecord(
  status: number,
  body: unknown,
  expect: { did: string; rkey: string; handle: string },
): PublishOutcome | { outcome: "auth_expired" } {
  const name = errorName(body);
  if (status === 200) {
    const uri = asObject(body).uri;
    const prefix = `at://${expect.did}/${COLLECTION}/`;
    if (typeof uri === "string" && uri.startsWith(prefix) && uri.length > prefix.length) {
      return {
        outcome: "succeeded",
        externalPostId: uri,
        externalUrl: postUrl(expect.handle, uri.slice(prefix.length)),
      };
    }
    return {
      outcome: "unknown",
      code: "unreadable_success",
      message: "Bluesky said OK but its answer was not what we expected, so we are checking whether the post went out.",
    };
  }
  // A duplicate record key can only mean an earlier try with the SAME key landed.
  if (/already exist|duplicate/i.test(serverSays(body))) {
    return {
      outcome: "unknown",
      code: "record_exists",
      message: "Bluesky says this post already exists, so we are checking and will link it.",
    };
  }
  // Real Bluesky answers an expired access token with HTTP 400 + "ExpiredToken"
  // (verified against the reference PDS; other servers use 401), so check by NAME, on
  // any complete 4xx auth answer. (A 5xx is never proof of "refused", so it stays unknown.)
  if (name === "ExpiredToken" && (status === 400 || status === 401 || status === 403)) {
    return { outcome: "auth_expired" };
  }
  if (status === 401 || status === 400) {
    if (status === 401 || name === "InvalidToken" || name === "AuthMissing" || name === "AuthenticationRequired") {
      return {
        outcome: "failed",
        code: "auth_rejected",
        retryable: false,
        message: explainRefusal(401, name, ""),
      };
    }
  }
  if (status === 429) {
    return {
      outcome: "failed",
      code: "rate_limited",
      retryable: true,
      message: explainRefusal(429, name, ""),
    };
  }
  if (status === 400 || status === 403 || status === 413) {
    return {
      outcome: "failed",
      code: name ? `bluesky_${name}` : `http_${status}`,
      retryable: false,
      message: explainRefusal(status, name, serverSays(body)),
    };
  }
  return {
    outcome: "unknown",
    code: `http_${status}`,
    message: explainUnsure(status),
  };
}

export function classifyThrown(err: unknown): PublishOutcome {
  if (err instanceof ProviderTimeoutError) {
    return {
      outcome: "unknown",
      code: "timeout",
      message: `Bluesky did not answer within ${PROVIDER_HTTP_TIMEOUT_MS / 1000} seconds. The post may or may not have gone out. We are checking.`,
    };
  }
  return {
    outcome: "unknown",
    code: "network_error",
    message: "The connection to Bluesky broke while sending. The post may or may not have gone out. We are checking.",
  };
}

async function publish(input: Parameters<Provider["publish"]>[0]): Promise<PublishOutcome> {
  const { platformKey: rkey, onCredentialsRefreshed } = input;
  let credentials = input.credentials;

  // ONE normalisation (S-051, review R2): what we check AND what we send is prepareText(body), the exact
  // string the composer counted. The stored body may end in a newline (autosave keeps it); the post must not.
  // The check is the SAME function the composer uses (graphemes AND the 3,000-byte limit, review R1).
  // Refused before a single byte leaves this machine => definitely not posted.
  const text = prepareText(input.text);
  const verdict0 = checkBluesky(text);
  if (!verdict0.ok) {
    if (verdict0.problems.some((p) => p.code === "empty")) {
      return { outcome: "failed", code: "empty", retryable: false, message: "The post is empty. Nothing was posted." };
    }
    return {
      outcome: "failed",
      code: "too_long",
      retryable: false,
      message: `${verdict0.problems.map((p) => p.message).join(" ")} Nothing was posted. Shorten it and try again.`,
    };
  }

  let renewed = false;
  // Links, #tags and @mentions become clickable (S4b). Worked out ONCE, before the first send, from the exact text that is sent; a re-send
  // after a token renewal carries the same facets. It cannot fail the post (see facetsFor).
  const facets = await facetsFor(text);
  for (;;) {
    let res: Response;
    try {
      res = await createRecordCall({
        accessToken: credentials.accessToken,
        did: credentials.accountId,
        rkey,
        text,
        facets,
      });
    } catch (err) {
      return classifyThrown(err);
    }
    const verdict = classifyCreateRecord(res.status, await readJson(res), {
      did: credentials.accountId,
      rkey,
      handle: credentials.accountLabel,
    });
    if (verdict.outcome !== "auth_expired") return verdict;

    // Access tokens last about 2 hours. An "ExpiredToken" answer (by name) means the request was
    // refused before anything was written, so renewing and re-sending the SAME key is safe.
    if (renewed) {
      return {
        outcome: "failed",
        code: "auth_rejected",
        retryable: false,
        message: "Bluesky rejected the renewed login. Reconnect Bluesky and try again. Nothing was posted.",
      };
    }
    renewed = true;
    const next = await refreshSession(credentials);
    if (!next.ok) return { outcome: "failed", code: next.code, retryable: next.code !== "reconnect_needed", message: next.message };
    credentials = next.credentials;
    try {
      // Save the new tokens BEFORE using them: Bluesky invalidates the old refresh token.
      await onCredentialsRefreshed(credentials);
    } catch {
      return {
        outcome: "failed",
        code: "credentials_not_saved",
        retryable: false,
        message: "Spectravo could not save the renewed Bluesky login. Nothing was posted. Reconnect Bluesky and try again.",
      };
    }
  }
}

async function getStatus(input: Parameters<Provider["getStatus"]>[0]): Promise<StatusResult> {
  const { accountId: did, accountLabel: handle, platformKey: rkey } = input;
  const url =
    `${blueskyServiceUrl()}/xrpc/com.atproto.repo.getRecord` +
    `?repo=${encodeURIComponent(did)}&collection=${encodeURIComponent(COLLECTION)}&rkey=${encodeURIComponent(rkey)}`;
  let res: Response;
  try {
    res = await providerFetch(url, { headers: { accept: "application/json" } });
  } catch {
    return { state: "indeterminate", message: "Bluesky did not answer." };
  }
  const body = await readJson(res);
  if (res.status === 200) {
    const uri = asObject(body).uri;
    if (typeof uri === "string" && uri.startsWith(`at://${did}/${COLLECTION}/`)) {
      return { state: "exists", externalPostId: uri, externalUrl: postUrl(handle, rkey) };
    }
    return { state: "indeterminate", message: "Unreadable answer from Bluesky." };
  }
  // The only answer we accept as "it is not there": Bluesky says RecordNotFound.
  if (res.status === 400 && errorName(body) === "RecordNotFound") return { state: "absent" };
  return { state: "indeterminate", message: `Bluesky answered HTTP ${res.status}.` };
}

export const blueskyProvider: Provider = {
  platform: "bluesky",
  validate: ({ identifier, secret }) => createSession(identifier, secret),
  publish,
  getStatus,
  refresh: refreshSession,
  newPlatformKey: newTid,
};

/** "@Name.bsky.social " -> "name.bsky.social" */
export function normalizeHandle(raw: string): string {
  return raw.trim().replace(/^@/, "").toLowerCase();
}
