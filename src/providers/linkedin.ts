// LinkedIn provider: everything specific to LinkedIn lives here (design 4b, 6b, 6c, 6d; what is verified is in linkedin-facts.ts).
//
// The calls we make (all through providerFetch, whose address is ALWAYS built from platformUrl(), never from user input):
//   POST /oauth/v2/accessToken   connect: trade the one-time code for a token (client id + secret in the BODY)
//   GET  /v2/userinfo            connect: who signed in (`sub` = the member id; the author is urn:li:person:<sub>)
//   POST /rest/posts             publish (HTTP 201, empty body, the post id in the x-restli-id header)
// That is all. We never read a post back (LinkedIn refuses it: A0 F21) and never delete one.
//
// THE SAFETY RULE OF THIS FILE: LinkedIn has no idempotency key, and a lost answer may hide a live post. So the answer is classified by
// classifyCreatePost() and ONLY proof that nothing was written is `failed`. Everything else is `unknown`, and an `unknown` is never sent
// again by this code: there is no retry loop here, `getStatus` makes no request and can never answer "absent" (which would let the worker
// re-send), and the capabilities say autoResendAfterAbsent: false. A person looks on LinkedIn (slice A5).
//
// RULES (eslint + src/repo-safety): no bare `fetch`; no console.* in this file; no response body, header or token ever goes into a message.
import { PROVIDER_HTTP_TIMEOUT_MS, ProviderTimeoutError, providerFetch } from "@/lib/provider-http";
import { platformUrl } from "@/lib/oauth/hosts";
import {
  DEFAULT_VISIBILITY,
  LINKEDIN_HUMAN_CHECK_AFTER_MS,
  isVisibility,
  linkedinApiVersion,
} from "./linkedin-config";
import { NETWORK_BROKE, REFUSED_BEFORE_SENDING, UNREADABLE_SUCCESS, explainRefusal, explainTimeout, explainUnsure, knownCode } from "./linkedin-errors";
import { LINKEDIN_LIMIT, prepareLinkedInText } from "./linkedin-text";
import type { ExchangeFailure, OAuthHooks, Provider, PublishOutcome, RefreshResult, StatusResult, ValidateResult } from "./types";

// ---- what the person confirms by hand (slice A5 reads these; nothing here is UI) ----------------------------------------------------

/** The address of a post on LinkedIn, from the id LinkedIn gave. VERIFIED A0 for urn:li:share (LA-01). The urn is checked by POST_URN before it gets here. */
export const linkedinPostUrl = (urn: string) => `https://www.linkedin.com/feed/update/${urn}/`;

/** The facts the "check by hand" screen needs (design 6b), so slice A5 imports them instead of repeating numbers. */
export const LINKEDIN_HUMAN_CHECK = {
  /** Minutes after the attempt when the person is asked to look, and when "Send again" unlocks. */
  afterMs: LINKEDIN_HUMAN_CHECK_AFTER_MS,
  /** Where to look, in plain words (we have no verified address for "my posts"). */
  whereToLook: "Open LinkedIn, go to your profile, and look at Posts.",
} as const;

// ---- small helpers ------------------------------------------------------------------------------------------------------------------

/** urn:li:share:<id> (verified) or urn:li:ugcPost:<id> (documented). Anything else is not trusted as a post id (it goes into an address). */
const POST_URN = /^urn:li:(?:share|ugcPost):[A-Za-z0-9_-]{1,64}$/;
/** What may stand in a person URN. `sub` is verified to exist (LA-02), its alphabet is not recorded: this is deliberately plain. */
const MEMBER_ID = /^[A-Za-z0-9_-]{1,64}$/;

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

const asObject = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

/** A short plain word out of an OAuth error body (`invalid_grant`), or "". Nothing else of the body is ever kept. */
const oauthWord = (body: unknown): string => {
  const e = asObject(body).error;
  return typeof e === "string" && /^[a-z_]{3,40}$/.test(e) ? e : "";
};

// ---- the classification (THE contract; one function, a test row per status) -------------------------------------------------------

/**
 *   succeeded : 201 and an x-restli-id that is a post urn (share / ugcPost).
 *   failed    : a COMPLETE answer that says nothing was written: 400, 401, 403, 422, 426, 429 (LA-08). 429 alone is retryable.
 *   unknown   : EVERYTHING else: 201 without a usable id, 2xx other than 201, 3xx (never followed), 404 and every other 4xx not listed,
 *               409, 5xx, a timeout, a broken connection. LinkedIn's docs say retry 409/500/503; we do not (LA-07, LA-09).
 * The body is never needed for the verdict (its shape is unrecorded, LA-10); at most its documented `code` word picks a sentence.
 */
export function classifyCreatePost(status: number, restliId: string | null, body: unknown): PublishOutcome {
  if (status === 201) {
    if (restliId && POST_URN.test(restliId)) {
      return { outcome: "succeeded", externalPostId: restliId, externalUrl: linkedinPostUrl(restliId) };
    }
    return { outcome: "unknown", code: "unreadable_success", message: UNREADABLE_SUCCESS };
  }
  const code = knownCode(body);
  switch (status) {
    case 401:
      return { outcome: "failed", code: "connection_expired", retryable: false, message: explainRefusal(401, code) };
    case 403:
      return { outcome: "failed", code: "access_denied", retryable: false, message: explainRefusal(403, code) };
    case 426:
      return { outcome: "failed", code: "version_retired", retryable: false, message: explainRefusal(426, code) };
    case 429:
      return { outcome: "failed", code: "rate_limited", retryable: true, message: explainRefusal(429, code) };
    case 422:
      return { outcome: "failed", code: "unprocessable", retryable: false, message: explainRefusal(422, code) };
    case 400:
      return { outcome: "failed", code: "bad_request", retryable: false, message: explainRefusal(400, code) };
  }
  return { outcome: "unknown", code: `http_${status}`, message: explainUnsure(status) };
}

/** The request itself threw: a timeout or a broken connection. The post may have been created, so it is `unknown`, never `failed`. */
export function classifyThrown(err: unknown): PublishOutcome {
  if (err instanceof ProviderTimeoutError) {
    return { outcome: "unknown", code: "timeout", message: explainTimeout(PROVIDER_HTTP_TIMEOUT_MS / 1000) };
  }
  return { outcome: "unknown", code: "network_error", message: NETWORK_BROKE };
}

const refuse = (code: string, message: string): PublishOutcome => ({ outcome: "failed", code, retryable: false, message });

// ---- publish ----------------------------------------------------------------------------------------------------------------------

async function publish(input: Parameters<Provider["publish"]>[0]): Promise<PublishOutcome> {
  // 1. Everything below is refused BEFORE a single byte leaves this machine, so each is a definite "not posted".
  const checked = prepareLinkedInText(input.text);
  if (!checked.ok) {
    return checked.code === "empty"
      ? refuse("empty", REFUSED_BEFORE_SENDING.empty)
      : refuse("too_long", REFUSED_BEFORE_SENDING.tooLong(checked.used, LINKEDIN_LIMIT));
  }
  const version = linkedinApiVersion();
  if (!version.ok) return refuse("bad_api_version", REFUSED_BEFORE_SENDING.badVersion);
  const visibility = input.visibility ?? DEFAULT_VISIBILITY;
  if (!isVisibility(visibility)) return refuse("bad_visibility", REFUSED_BEFORE_SENDING.badVisibility);
  const token = input.credentials.accessToken;
  if (typeof token !== "string" || token === "") return refuse("connection_expired", REFUSED_BEFORE_SENDING.noToken);
  const sub = input.credentials.accountId;
  if (!MEMBER_ID.test(sub)) return refuse("no_account", REFUSED_BEFORE_SENDING.noAccount);

  // 2. ONE request. No loop, no retry, no second attempt on any answer (and providerFetch never replays a POST on a 421 either: S-159 F3): the body is exactly what A0 sent (a0 script, 18 Dec), with the
  //    visibility as a typed field and the commentary fully escaped.
  let res: Response;
  try {
    res = await providerFetch(platformUrl("linkedin", "api", "/rest/posts"), {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "linkedin-version": version.version,
        "x-restli-protocol-version": "2.0.0",
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({
        author: `urn:li:person:${sub}`,
        commentary: checked.sent,
        visibility,
        distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
        lifecycleState: "PUBLISHED",
        isReshareDisabledByAuthor: false,
      }),
    });
  } catch (err) {
    return classifyThrown(err);
  }
  // The verdict comes from the status line and the header, which are already here. A body that cannot be read (cut off, slow) changes nothing.
  const restliId = res.headers.get("x-restli-id");
  const body = res.status === 201 ? null : await readJson(res);
  if (res.status === 201) await res.arrayBuffer().catch(() => undefined);
  return classifyCreatePost(res.status, restliId, body);
}

/**
 * LinkedIn cannot be asked "is my post there?" (A0 F21: reading posts is refused). So this makes NO request and never answers `exists` or
 * `absent`: an `absent` would let the worker call the post "not posted" and send it again, which is exactly the double post we refuse.
 * The person settles it by looking on LinkedIn (slice A5).
 */
async function getStatus(): Promise<StatusResult> {
  return { state: "indeterminate", message: "LinkedIn cannot be asked about a post; a person has to look." };
}

/** LinkedIn gives no refresh token (design 4b, 5a): the only way back is to connect again. */
async function refresh(): Promise<RefreshResult> {
  return {
    ok: false,
    code: "reconnect_needed",
    message: "LinkedIn logins cannot be renewed. Reconnect LinkedIn (it lasts about 60 days). Nothing was posted.",
  };
}

// ---- connect (the engine in src/lib/oauth drives these) -----------------------------------------------------------------------------

const failureOf = (status: number, word: string): ExchangeFailure => {
  if (status === 401 || word === "invalid_client" || word === "unauthorized_client") return "keys";
  if (status === 429 || status >= 500) return "unreachable";
  if (status === 400 && (word === "invalid_grant" || word === "invalid_request")) return "code_expired";
  return "rejected";
};

/** Strict reader of the token answer: a renamed or missing field fails with its NAME in `missing` (test: shape tests, design 9). */
export function readTokenAnswer(body: unknown): { ok: true; accessToken: string; expiresInSec: number; scope: string | null } | { ok: false; missing: string } {
  const b = asObject(body);
  if (typeof b.access_token !== "string" || b.access_token === "") return { ok: false, missing: "access_token" };
  // Without a numeric expires_in the 60-day pause could never fire: posts would silently stop. So it is required (LA-12).
  if (typeof b.expires_in !== "number" || !Number.isFinite(b.expires_in) || b.expires_in <= 0) return { ok: false, missing: "expires_in" };
  return { ok: true, accessToken: b.access_token, expiresInSec: Math.floor(b.expires_in), scope: typeof b.scope === "string" ? b.scope : null };
}

/** A name for the connection card: bounded, no control characters. It is shown escaped by the page; hostile text is still just text. */
export function labelFromName(name: unknown): string {
  const clean = typeof name === "string" ? name.replace(/[\u0000-\u001f\u007f]+/g, " ").trim() : "";
  return clean === "" ? "LinkedIn member" : Array.from(clean).slice(0, 100).join("");
}

/** Strict reader of the userinfo answer. `sub` is the verified field (LA-02); `name` is assumed (LA-13). */
export function readUserinfo(body: unknown): { ok: true; accountId: string; accountLabel: string } | { ok: false; missing: string } {
  const b = asObject(body);
  if (typeof b.sub !== "string" || !MEMBER_ID.test(b.sub)) return { ok: false, missing: "sub" };
  return { ok: true, accountId: b.sub, accountLabel: labelFromName(b.name) };
}

const oauth: OAuthHooks = {
  // EXACTLY these three (design 4b): asking for a scope the app lacks rejects the whole consent. No `email`.
  scopes: ["openid", "profile", "w_member_social"],
  usesPkce: false, // the native PKCE flow is not available to a self-serve app (design 4b)
  get authorizeUrl() {
    return platformUrl("linkedin", "authorize");
  },

  async exchangeCode({ app, code }) {
    let res: Response;
    try {
      res = await providerFetch(platformUrl("linkedin", "token"), {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        // client id and secret go in the BODY, never in the address (a query string is logged by proxies): design 4b, VERIFIED S-074
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: app.redirectUri,
          client_id: app.clientId,
          client_secret: app.clientSecret,
        }).toString(),
      });
    } catch {
      return { ok: false, failure: "unreachable" };
    }
    const body = await readJson(res);
    if (res.status === 200) {
      const t = readTokenAnswer(body);
      if (!t.ok) return { ok: false, failure: "rejected" };
      // No refresh token exists for LinkedIn (decision): one in the answer, if it ever came, is ignored and never stored.
      return { ok: true, tokens: { accessToken: t.accessToken, refreshToken: null, expiresInSec: t.expiresInSec, scope: t.scope } };
    }
    return { ok: false, failure: failureOf(res.status, oauthWord(body)) };
  },

  async fetchIdentity({ accessToken }) {
    let res: Response;
    try {
      res = await providerFetch(platformUrl("linkedin", "api", "/v2/userinfo"), {
        headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
      });
    } catch {
      return { ok: false, failure: "unreachable" };
    }
    if (res.status === 200) {
      const who = readUserinfo(await readJson(res));
      return who.ok ? { ok: true, identity: { accountId: who.accountId, accountLabel: who.accountLabel } } : { ok: false, failure: "rejected" };
    }
    return { ok: false, failure: res.status === 429 || res.status >= 500 ? "unreachable" : "rejected" };
  },
};

export const linkedinProvider: Provider = {
  platform: "linkedin",
  capabilities: {
    idempotency: "none", // no key exists (design finding 1), and a post cannot be found again (A0 F21)
    refresh: "none", // no refresh token: a login lasts about 60 days
    pausesOnExpiry: true,
    humanCheckAfterMs: LINKEDIN_HUMAN_CHECK_AFTER_MS,
    autoResendAfterAbsent: false, // never, and not switchable (design 1b)
    lookupPolicy: "human-only",
  },
  oauth,
  // The only thing a person types is a Client ID and Secret, which cannot be checked without a login: connecting is the Connect button.
  async validate(): Promise<ValidateResult> {
    return { ok: false, code: "needs_login", message: "Connect LinkedIn with the Connect button." };
  },
  publish,
  getStatus,
  refresh,
  /** Only for our own logs and the attempt row. NEVER sent to LinkedIn and never put in the text (design 1b). */
  newPlatformKey: () => `li-${crypto.randomUUID()}`,
};
